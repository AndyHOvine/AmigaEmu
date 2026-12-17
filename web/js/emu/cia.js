// The MOS 8520 CIA for AmigaEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// Two of them: CIA-A (odd addresses from $BFE001, its interrupt on level 2 through INTREQ's
// PORTS) and CIA-B (even addresses from $BFD000, level 6 through EXTER). Both count the E clock,
// 709,379 Hz on a PAL machine (the 68000's clock / 10; the A1200's / 20).
//
// The timers count down once an E clock while started; a timer holding N underflows N + 1 E
// clocks later (as the 6526 does), sets its ICR bit, and is loaded again from its latch: and
// stops there in one-shot mode. Writing a timer's high byte loads the latch into it if it is
// stopped, and in one-shot mode starts it as well (the 8520's way, the HRM says). CRA/CRB bit 4
// loads it at once. Timer B can count timer A's underflows (CRB bits 6-5 = 10 or 11). Counting
// CNT's pulses (CRA bit 5, CRB 01) counts nothing here. (Unchecked: the start's delay of a
// couple of E clocks the real chips have is left out.)
//
// The ICR: reading it gives the flags (bit 7 if one is set and enabled) and clears them;
// writing with bit 7 set enables those bits, without it disables them.
//
// TOD: a 24-bit counter of the TICK input (CIA-A: each frame's vertical sync, 50 a second;
// CIA-B: each line's horizontal sync). Reading the high byte latches the count until the low
// byte is read; writing the high byte stops it until the low byte is written; with CRB bit 7
// set the writes go to the alarm, whose match sets ICR bit 2.
//
// The serial port: in input mode (CRA bit 6 clear) a byte shifted in (the keyboard's) lands in
// SDR and sets ICR bit 3. In output mode a byte written to SDR goes out at timer A's rate and
// sets bit 3 after 16 of its underflows (near enough: unchecked). CRA bit 6 is also the
// keyboard's handshake line (onSpMode).

export class Cia {
  // name: 'A' or 'B'; ePeriod: CPU clocks an E clock; onIrq(level): the interrupt line;
  // portA / portB: () => the inputs of the port's pins (bits that aren't outputs)
  constructor(name, ePeriod, onIrq) {
    this.name = name;
    this.ePeriod = ePeriod;
    this.onIrq = onIrq;
    this.portA = () => 0xff;
    this.portB = () => 0xff;
    this.onPortA = null; // (pra, ddra): the outputs changed
    this.onPortB = null; // (pins): port B's outputs changed (the inputs' bits high)
    this.onSpMode = null; // (output, now): CRA bit 6 changed
    this.reset();
  }

  reset() {
    this.pra = 0; this.prb = 0; this.ddra = 0; this.ddrb = 0;
    this.ta = { latch: 0xffff, counter: 0xffff, run: false, onE: false, uf: 0 };
    this.tb = { latch: 0xffff, counter: 0xffff, run: false, onE: false, uf: 0 };
    this.cra = 0; this.crb = 0;
    this.icr = 0; this.mask = 0;
    this.tod = 0; this.alarm = 0; this.todLatch = -1; this.todHalt = false;
    this.sdr = 0;
    this.spAt = Infinity; // an output byte's end (E clock)
    this.next = Infinity; // the CPU cycle of the next event
    this.irqLine = false;
  }

  get irq() { return (this.icr & this.mask & 0x1f) !== 0; }

  tick(now) { return Math.floor(now / this.ePeriod); }

  // ---------------------------------------------------------------- the timers
  value(t, e) { return t.run && t.onE ? (t.uf - e - 1) & 0xffff : t.counter; }

  // timer B counts E clocks (not timer A's underflows)
  tbOnE() { return !(this.crb & 0x40) && !(this.crb & 0x20); }
  taOnE() { return !(this.cra & 0x20); }

  start(t, e, counter) {
    t.counter = counter;
    t.run = true;
    t.onE = true;
    t.uf = e + counter + 1;
  }

  stop(t, e) {
    if (t.run) t.counter = this.value(t, e);
    t.run = false;
    t.onE = false;
  }

  // what happens up to CPU cycle now
  run(now) {
    const e = this.tick(now);
    for (;;) {
      const ta = this.ta.run && this.ta.onE ? this.ta.uf : Infinity;
      const tb = this.tb.run && this.tb.onE ? this.tb.uf : Infinity;
      const at = Math.min(ta, tb, this.spAt);
      if (at > e) break;
      // (a continuous timer far behind: its underflows since counted at once)
      if (at === ta && !(this.cra & 8) && !(this.crb & 0x40) && e - ta > 4 * (this.ta.latch + 1)) {
        const p = this.ta.latch + 1, n = Math.floor((e - ta) / p);
        this.ta.uf += n * p;
        this.flag(1);
        continue;
      }
      if (at === tb && !(this.crb & 8) && e - tb > 4 * (this.tb.latch + 1)) {
        const p = this.tb.latch + 1, n = Math.floor((e - tb) / p);
        this.tb.uf += n * p;
        this.flag(2);
        continue;
      }
      if (at === ta) this.underflowA(ta);
      else if (at === tb) this.underflowB(tb);
      else { this.spAt = Infinity; this.flag(8); }
    }
    this.schedule();
  }

  underflowA(e) {
    const t = this.ta;
    this.flag(1);
    if (this.cra & 8) { t.run = false; t.counter = t.latch; this.cra &= ~1; } else t.uf = e + t.latch + 1;
    // timer B counting timer A's underflows
    if (this.crb & 0x40 && this.tb.run) {
      const b = this.tb;
      if (b.counter === 0) {
        this.flag(2);
        b.counter = b.latch;
        if (this.crb & 8) { b.run = false; this.crb &= ~1; }
      } else b.counter--;
    }
  }

  underflowB(e) {
    const t = this.tb;
    this.flag(2);
    if (this.crb & 8) { t.run = false; t.counter = t.latch; this.crb &= ~1; } else t.uf = e + t.latch + 1;
  }

  schedule() {
    // (an underflow is wanted for its interrupt, a one-shot's stop, or timer B counting timer A's)
    const ta = this.ta.run && this.ta.onE && (this.mask & 1 || this.cra & 8 || (this.crb & 0x40 && this.tb.run)) ? this.ta.uf : Infinity;
    const tb = this.tb.run && this.tb.onE && (this.mask & 2 || this.crb & 8) ? this.tb.uf : Infinity;
    const at = Math.min(ta, tb, this.spAt);
    this.next = at === Infinity ? Infinity : at * this.ePeriod;
  }

  flag(bit) {
    this.icr |= bit;
    this.update();
  }

  update() {
    const on = this.irq;
    if (on !== this.irqLine) { this.irqLine = on; this.onIrq(on); }
  }

  // ---------------------------------------------------------------- registers
  read(r, now) {
    this.run(now);
    const e = this.tick(now);
    switch (r & 15) {
      case 0: return (this.pra & this.ddra) | (this.portA() & ~this.ddra & 0xff);
      case 1: return (this.prb & this.ddrb) | (this.portB() & ~this.ddrb & 0xff);
      case 2: return this.ddra;
      case 3: return this.ddrb;
      case 4: return this.value(this.ta, e) & 0xff;
      case 5: return this.value(this.ta, e) >> 8;
      case 6: return this.value(this.tb, e) & 0xff;
      case 7: return this.value(this.tb, e) >> 8;
      case 8: { const v = this.todLatch >= 0 ? this.todLatch : this.tod; this.todLatch = -1; return v & 0xff; }
      case 9: return ((this.todLatch >= 0 ? this.todLatch : this.tod) >> 8) & 0xff;
      case 10: this.todLatch = this.tod; return (this.tod >> 16) & 0xff;
      case 11: return 0xff;
      case 12: return this.sdr;
      case 13: {
        const v = this.icr | (this.irq ? 0x80 : 0);
        this.icr = 0;
        this.update();
        return v;
      }
      case 14: return this.cra & ~0x10;
      case 15: return this.crb & ~0x10;
    }
    return 0xff;
  }

  // the registers without what reading does (for tools)
  peek(r, now) {
    const icr = this.icr, latch = this.todLatch;
    const v = (r & 15) === 13 ? this.icr | (this.irq ? 0x80 : 0) : this.read(r, now);
    this.icr = icr; this.todLatch = latch; this.update();
    return v;
  }

  write(r, v, now) {
    this.run(now);
    const e = this.tick(now);
    switch (r & 15) {
      case 0: this.pra = v; if (this.onPortA) this.onPortA(this.pra, this.ddra); break;
      case 1: this.prb = v; if (this.onPortB) this.onPortB(((this.prb & this.ddrb) | (~this.ddrb & 0xff)) & 0xff); break;
      case 2: this.ddra = v; if (this.onPortA) this.onPortA(this.pra, this.ddra); break;
      case 3: this.ddrb = v; if (this.onPortB) this.onPortB(((this.prb & this.ddrb) | (~this.ddrb & 0xff)) & 0xff); break;
      case 4: this.ta.latch = (this.ta.latch & 0xff00) | v; break;
      case 5: this.latchHigh(this.ta, v, e, this.cra, () => { this.cra |= 1; }); break;
      case 6: this.tb.latch = (this.tb.latch & 0xff00) | v; break;
      case 7: this.latchHigh(this.tb, v, e, this.crb, () => { this.crb |= 1; }); break;
      case 8: if (this.crb & 0x80) this.alarm = (this.alarm & 0xffff00) | v; else { this.tod = (this.tod & 0xffff00) | v; this.todHalt = false; } break;
      case 9: if (this.crb & 0x80) this.alarm = (this.alarm & 0xff00ff) | (v << 8); else this.tod = (this.tod & 0xff00ff) | (v << 8); break;
      case 10: if (this.crb & 0x80) this.alarm = (this.alarm & 0x00ffff) | (v << 16); else { this.tod = (this.tod & 0x00ffff) | (v << 16); this.todHalt = true; } break;
      case 12:
        this.sdr = v;
        if (this.cra & 0x40 && this.ta.run) this.spAt = e + 16 * (this.ta.latch + 1);
        break;
      case 13:
        if (v & 0x80) this.mask |= v & 0x1f; else this.mask &= ~v & 0x1f;
        this.update();
        break;
      case 14: this.control(this.ta, v, this.cra, e, true); break;
      case 15: this.control(this.tb, v, this.crb, e, false); break;
    }
    this.schedule();
  }

  latchHigh(t, v, e, cr, started) {
    t.latch = (t.latch & 0xff) | (v << 8);
    if (cr & 8) { this.start(t, e, t.latch); started(); } else if (!t.run) t.counter = t.latch;
  }

  control(t, v, old, e, isA) {
    this.stop(t, e); // (the count so far kept)
    if (isA) this.cra = v & ~0x10; else this.crb = v & ~0x10;
    if (v & 0x10) t.counter = t.latch;
    if (v & 1) {
      if (isA ? this.taOnE() : this.tbOnE()) this.start(t, e, t.counter);
      else { t.run = !isA && (v & 0x40) !== 0; t.onE = false; } // timer B counting timer A's underflows; CNT counts nothing
    }
    if (isA && (old & 0x40) !== (v & 0x40) && this.onSpMode) this.onSpMode((v & 0x40) !== 0);
  }

  // the TOD's TICK input
  todTick() {
    if (this.todHalt) return;
    this.tod = (this.tod + 1) & 0xffffff;
    if (this.tod === this.alarm) this.flag(4);
  }

  // a byte shifted into the serial port (input mode)
  serialIn(v) {
    this.sdr = v & 0xff;
    this.flag(8);
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      pra: this.pra, prb: this.prb, ddra: this.ddra, ddrb: this.ddrb, ta: { ...this.ta }, tb: { ...this.tb }, cra: this.cra, crb: this.crb,
      icr: this.icr, mask: this.mask, tod: this.tod, alarm: this.alarm, todLatch: this.todLatch, todHalt: this.todHalt, sdr: this.sdr,
      spAt: this.spAt === Infinity ? null : this.spAt, irqLine: this.irqLine,
    };
  }

  loadState(s) {
    Object.assign(this, s, { ta: { ...s.ta }, tb: { ...s.tb }, spAt: s.spAt === null ? Infinity : s.spAt });
    this.schedule();
  }
}
