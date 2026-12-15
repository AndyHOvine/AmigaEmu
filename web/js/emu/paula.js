// Paula's sound for AmigaEmu: the four audio channels, their DMA and interrupts, written for it
// in 2026. GPL v2 or later, see LICENSE.
//
// Each channel is the Hardware Reference Manual's audio state machine (its figure 5-8, as
// Tom Harte's Clock Signal transcribes it), run from event to event in colour clocks (the
// period counter counts one a colour clock, so a period of p plays 3,546,895 / p samples a
// second on a PAL machine):
//
//   000 idle. DMA switched on (DMACON's DMAEN and AUDxEN): the length counter loaded from
//       AUDxLEN (0 is 65536 words), a word asked for from Agnus with the pointer reloaded from
//       AUDxLC (the restart), on to 001. With DMA off, AUDxDAT written by the CPU while the
//       channel's interrupt isn't pending: that word into the output buffer, the volume and
//       period latched, the interrupt asked for, on to 010 (manual mode).
//   001 the first word fetched (Agnus's pipeline: it is fetched again, the pointer not moved):
//       the interrupt (AUDxLC and AUDxLEN have been taken: the next block's can be written now),
//       another word asked for, on to 101.
//   101 the first word: into the output buffer, the volume and period latched, the next word
//       asked for, on to 010.
//   010 the buffer's high byte out until the period counter runs out, then 011.
//   011 its low byte; then, if DMA is on or the interrupt isn't pending, the holding latch
//       (the word fetched meanwhile: the same word again if none came, as happens with periods
//       too short for one word a line) into the buffer, the next word asked for, on to 010;
//       with DMA off, the interrupt asked for each word (manual mode). Else back to 000.
//
// Each word fetched counts the length counter down; at its last word the pointer and counter
// are loaded again from AUDxLC and AUDxLEN at once (the restart: so the block the interrupt
// tells of is the one already taken) and the interrupt is asked for at the next 011 -> 010,
// as the next block starts to play. Words come in Agnus's audio slots ($0F, $11, $13, $15 for
// channels 0-3, agnus.js), at most one a line, the line after they are asked for at the latest.
// DMA switched off in 001 or 101 goes back to 000; in 010 or 011 the word playing ends first.
//
// ADKCON's attach bits: a channel attached to the next for volume (USExV) or period (USExP) is
// silent; its words go to the next channel's AUDxVOL (as the buffer is loaded) or AUDxPER (at
// 010 -> 011), and with both they take turns, volume first. Channel 3's attach bits only
// silence it.
//
// Output: each channel's signed byte times its volume (0-64), channels 0 and 3 on the left, 1
// and 2 on the right; resampled to the host's rate by the average over each sample's time;
// the A500's and A600's fixed low-pass filter (about 4.4 kHz) and the LED filter (about 3.3 kHz,
// two poles, while CIA-A's PRA bit 1, the power light, is low) as simple filters (A1200: the LED
// filter only), and a DC filter. take() gives the samples (stereo, interleaved, -1..1).
//
// Unchecked against a real Amiga: the exact cck of each transition after a DMA fetch, the
// interrupt's time inside the line, the first-word pipeline beyond what programs can see,
// the filters' shapes, and attach mode's DMA timing (only its effect on volumes and periods is
// done).

const S_IDLE = 0, S_DUMMY = 1, S_PLAYHI = 2, S_PLAYLO = 3, S_WAITDMA = 5;

// the filters' corners (Hz)
const FIXED_HZ = 4420;
const LED_HZ = 3275;
const DC_HZ = 5;

class Channel {
  constructor(n) {
    this.n = n;
    this.reset();
  }

  reset() {
    this.lc = 0; this.len = 0; this.per = 0; this.vol = 0; this.dat = 0;
    this.state = S_IDLE;
    this.pt = 0; // Agnus's pointer
    this.lenCnt = 0;
    this.req = false; // a word asked for
    this.restart = false; // the next fetch reloads the pointer from AUDxLC (on to the first word)
    this.datNew = false; // AUDxDAT written (by the CPU or DMA) since the buffer last took it
    this.buf = 0; // the output buffer (a word)
    this.volLatch = 0;
    this.next = Infinity; // the cck the period counter runs out
    this.intreq2 = false; // an interrupt to ask for at the next 011 -> 010
    this.level = 0; // the output now: the signed byte times the volume
    this.attachTurn = 0; // attach volume and period both: 0 the volume's word next
    // counts for tools and tests
    this.fetches = 0; this.words = 0; this.blocks = 0; this.irqs = 0;
  }
}

export class Paula {
  // m: the machine (m.agnus, m.chip, m.chipMask, m.ciaA, m.aga)
  constructor(m, sampleRate = 48000) {
    this.m = m;
    this.ch = [0, 1, 2, 3].map((n) => new Channel(n));
    this.out = new Float32Array(16384);
    this.outLen = 0;
    this.enabled = true; // false: no samples made (the levels still kept)
    this.maxOut = 1 << 21; // the most samples kept untaken (the oldest dropped)
    this.setSampleRate(sampleRate);
    this.reset();
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.cps = (this.m.hz / this.m.k) / rate; // colour clocks a sample
    this.trim = 1;
    const a = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / rate);
    this.aFixed = a(FIXED_HZ);
    this.aLed = a(LED_HZ);
    this.aDc = a(DC_HZ);
  }

  // the host's speed trim (near 1) to keep the sound card's queue steady
  setRateTrim(factor) { this.trim = factor; }

  reset() {
    for (const c of this.ch) c.reset();
    this.t = this.m.agnus ? this.m.agnus.cck : 0;
    this.outAt = this.t + this.cps;
    this.sumL = 0; this.sumR = 0;
    this.f = [0, 0, 0, 0, 0, 0, 0, 0]; // filter states: fixed L R, LED 1 L R, LED 2 L R, DC L R
  }

  // ---------------------------------------------------------------- the registers
  // AUDxLC, LEN, PER, VOL, DAT ($0A0-$0DA) written by the CPU or the copper
  write(reg, v) {
    const n = (reg - 0x0a0) >> 4;
    if (n < 0 || n > 3) return;
    this.sync(this.m.agnus.cck);
    const c = this.ch[n];
    switch (reg & 0x0e) {
      case 0x0: c.lc = ((v & 0x1f) << 16) | (c.lc & 0xffff); break;
      case 0x2: c.lc = (c.lc & 0x1f0000) | (v & 0xfffe); break;
      case 0x4: c.len = v; break;
      case 0x6: c.per = v; break;
      case 0x8: c.vol = v & 0x40 ? 64 : v & 0x3f; break;
      case 0xa:
        c.dat = v;
        c.datNew = true;
        // manual mode: the word starts playing at once if the channel is idle
        if (c.state === S_IDLE && !this.dmaOn(n) && !this.irqPending(n)) this.toPlay(c, true);
        break;
    }
  }

  // DMACON changed (amiga.js)
  dmacon() {
    this.sync(this.m.agnus.cck);
    for (const c of this.ch) this.dmaCheck(c);
  }

  dmaOn(n) { return (this.m.agnus.dmacon & (0x200 | (1 << n))) === (0x200 | (1 << n)); }
  irqPending(n) { return (this.m.agnus.intreq & (0x80 << n)) !== 0; }

  dmaCheck(c) {
    const on = this.dmaOn(c.n);
    if (on && c.state === S_IDLE) {
      // 000 -> 001: lencntrld, AUDxDR with the restart
      c.lenCnt = c.len || 0x10000;
      c.req = true;
      c.restart = true;
      c.state = S_DUMMY;
    } else if (!on && (c.state === S_DUMMY || c.state === S_WAITDMA)) {
      c.state = S_IDLE;
      c.req = false;
    }
  }

  irq(c) {
    c.irqs++;
    this.m.agnus.setIntreq(0x8000 | (0x80 << c.n));
  }

  // ---------------------------------------------------------------- DMA (Agnus's slots)
  // channel n's slot at colour clock cck: true if it took the slot for a word
  dmaSlot(n, cck) {
    const c = this.ch[n];
    // (Paula brought up to the slot first: a word it asks for by now is fetched now)
    if (c.state === S_IDLE) return false;
    this.sync(cck);
    if (!c.req || !this.dmaOn(n)) return false;
    if (c.restart) { c.pt = c.lc; c.restart = false; }
    const m = this.m;
    const a = c.pt & m.chipMask & ~1;
    const w = (m.chip[a] << 8) | m.chip[a + 1];
    c.req = false;
    c.fetches++;
    if (c.state === S_DUMMY) {
      // 001 -> 101: the word fetched again next time; AUDxIR; AUDxDR
      c.dat = w;
      c.state = S_WAITDMA;
      c.req = true;
      c.blocks++;
      this.irq(c);
      return true;
    }
    c.pt = (c.pt + 2) & 0x1ffffe;
    c.dat = w;
    c.datNew = true;
    // the length counter: at the block's last word the pointer and counter start again
    if (c.lenCnt <= 1) {
      c.lenCnt = c.len || 0x10000;
      c.pt = c.lc;
      c.intreq2 = true;
      c.blocks++;
    } else c.lenCnt--;
    if (c.state === S_WAITDMA) {
      // 101 -> 010
      this.toPlay(c, false);
    }
    return true;
  }

  // ---------------------------------------------------------------- the state machine
  attachV(n) { return (this.m.agnus.adkcon >> n) & 1; }
  attachP(n) { return (this.m.agnus.adkcon >> (n + 4)) & 1; }

  // the holding latch into the buffer (pbufld1), the volume and period latched; to 010.
  // manual: 000 -> 010 (the interrupt asked for)
  toPlay(c, manual) {
    const n = c.n;
    c.state = S_PLAYHI;
    c.volLatch = c.vol;
    this.load(c);
    c.next = this.t + (c.per || 0x10000);
    if (manual) this.irq(c);
    else if (this.napnav(n)) c.req = true;
    this.setLevel(c);
  }

  // pbufld1, and attach volume's word to the next channel
  load(c) {
    c.buf = c.dat;
    c.datNew = false;
    c.words++;
    const n = c.n;
    if (n < 3 && this.attachV(n) && (!this.attachP(n) || c.attachTurn === 0)) {
      const v = c.buf;
      this.ch[n + 1].vol = v & 0x40 ? 64 : v & 0x3f;
      if (this.attachP(n)) c.attachTurn = 1;
    }
  }

  // no attach, or attach volume: requests at 011 -> 010
  napnav(n) { return this.attachV(n) || !this.attachP(n); }

  setLevel(c) {
    const n = c.n;
    if (this.attachV(n) || this.attachP(n)) { c.level = 0; return; }
    const b = c.state === S_PLAYHI ? c.buf >> 8 : c.state === S_PLAYLO ? c.buf & 0xff : (c.level = 0, -1);
    if (b < 0) return;
    c.level = ((b << 24) >> 24) * c.volLatch;
  }

  // the period counter has run out
  periodEnd(c) {
    const n = c.n;
    const dma = this.dmaOn(n);
    if (c.state === S_PLAYHI) {
      // 010 -> 011
      c.state = S_PLAYLO;
      if (this.attachP(n)) {
        // pbufld2: the word to the next channel's period
        if (n < 3 && (!this.attachV(n) || c.attachTurn === 1)) {
          this.ch[n + 1].per = c.dat;
          c.attachTurn = 0;
        }
        if (dma) {
          c.req = true;
          if (c.intreq2) { c.intreq2 = false; this.irq(c); }
        } else this.irq(c);
      }
      c.next = this.t + (c.per || 0x10000);
      this.setLevel(c);
      return;
    }
    // 011: on to 010, or back to idle
    if (!(dma || !this.irqPending(n))) {
      c.state = S_IDLE;
      c.next = Infinity;
      c.intreq2 = false;
      c.level = 0;
      // (DMA switched on meanwhile: the idle state's own check)
      this.dmaCheck(c);
      return;
    }
    c.state = S_PLAYHI;
    c.volLatch = c.vol;
    this.load(c);
    c.next = this.t + (c.per || 0x10000);
    if (this.napnav(n)) {
      if (dma) {
        c.req = true;
        if (c.intreq2) { c.intreq2 = false; this.irq(c); }
      } else this.irq(c);
    }
    this.setLevel(c);
  }

  // ---------------------------------------------------------------- running
  // the cck of the next interrupt a channel may ask for (for the machine's events): a block's
  // end coming, or manual mode
  nextIrq() {
    let t = Infinity;
    for (const c of this.ch) {
      if (c.state !== S_PLAYHI && c.state !== S_PLAYLO) continue;
      if (c.intreq2 || !this.dmaOn(c.n) || this.attachP(c.n)) {
        const e = c.state === S_PLAYLO || this.attachP(c.n) ? c.next : c.next + (c.per || 0x10000);
        if (e < t) t = e;
      }
    }
    return t;
  }

  // everything up to colour clock T
  sync(T) {
    const ch = this.ch;
    while (this.t < T) {
      let e = T;
      for (let i = 0; i < 4; i++) if (ch[i].next < e) e = ch[i].next;
      if (this.outAt < e) e = this.outAt;
      const dt = e - this.t;
      if (dt > 0) {
        this.sumL += (ch[0].level + ch[3].level) * dt;
        this.sumR += (ch[1].level + ch[2].level) * dt;
        this.t = e;
      }
      for (let i = 0; i < 4; i++) if (ch[i].next <= this.t) this.periodEnd(ch[i]);
      if (this.t >= this.outAt) {
        const span = this.cps * this.trim;
        this.emit(this.sumL / span, this.sumR / span);
        this.sumL = 0; this.sumR = 0;
        this.outAt += span;
      }
    }
  }

  emit(l, r) {
    // to -1..1: two channels of 127 x 64 a side
    l /= 16384; r /= 16384;
    const f = this.f, m = this.m;
    if (!m.aga) {
      f[0] += (l - f[0]) * this.aFixed; f[1] += (r - f[1]) * this.aFixed;
      l = f[0]; r = f[1];
    }
    const pra = m.ciaA ? (m.ciaA.pra | ~m.ciaA.ddra) : 0xff;
    if (!(pra & 2)) {
      f[2] += (l - f[2]) * this.aLed; f[3] += (r - f[3]) * this.aLed;
      f[4] += (f[2] - f[4]) * this.aLed; f[5] += (f[3] - f[5]) * this.aLed;
      l = f[4]; r = f[5];
    }
    f[6] += (l - f[6]) * this.aDc; f[7] += (r - f[7]) * this.aDc;
    if (!this.enabled) return;
    if (this.outLen + 2 > this.out.length) {
      if (this.out.length >= this.maxOut) {
        // nobody is taking them: the older half dropped
        this.out.copyWithin(0, this.out.length >> 1);
        this.outLen = this.out.length >> 1;
      } else {
        const bigger = new Float32Array(this.out.length * 2);
        bigger.set(this.out);
        this.out = bigger;
      }
    }
    this.out[this.outLen++] = l - f[6];
    this.out[this.outLen++] = r - f[7];
  }

  // the samples made since the last take (stereo, interleaved, at sampleRate)
  take() {
    const s = this.out.slice(0, this.outLen);
    this.outLen = 0;
    return s;
  }

  // the channels now, for tools and tests
  state() {
    return this.ch.map((c) => ({
      state: c.state, lc: c.lc, len: c.len, per: c.per, vol: c.vol, pt: c.pt, lenCnt: c.lenCnt, buf: c.buf, level: c.level,
      dma: this.dmaOn(c.n), fetches: c.fetches, words: c.words, blocks: c.blocks, irqs: c.irqs,
    }));
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    const fix = (v) => (v === Infinity ? 'Inf' : v);
    return {
      t: this.t, outAt: this.outAt, f: this.f.slice(),
      ch: this.ch.map((c) => { const { n, ...rest } = c; const o = { ...rest }; o.next = fix(o.next); return o; }),
    };
  }

  loadState(s) {
    this.t = s.t; this.outAt = s.outAt; this.f = s.f.slice();
    this.sumL = 0; this.sumR = 0;
    s.ch.forEach((o, i) => { Object.assign(this.ch[i], o); if (o.next === 'Inf') this.ch[i].next = Infinity; });
  }
}
