// The Amiga's 8 hardware sprites for AmigaEmu: Agnus's sprite DMA and Denise's sprite display
// and collisions (OCS/ECS), written for it in 2026. GPL v2 or later, see LICENSE.
//
// The registers: SPRxPT ($120 + 4x) the DMA's pointer; SPRxPOS ($140 + 8x: VSTART's bits 7-0 in
// 15-8, HSTART's bits 8-1 in 7-0), SPRxCTL ($142 + 8x: VSTOP's bits 7-0 in 15-8, ATTACH in bit
// 7 (odd sprites), VSTART's bit 8 in bit 2, VSTOP's bit 8 in bit 1, HSTART's bit 0 in bit 0),
// SPRxDATA and SPRxDATB ($144, $146 + 8x: the line's two planes); CLXCON ($098) and CLXDAT
// ($00E, cleared when read).
//
// The DMA (Agnus): sprite x has the colour clocks $17 + 4x and $19 + 4x of each line (odd
// slots, after refresh, disk and audio), unless the bit planes have them (an early DDFSTRT takes
// the last sprites' slots, as on the real machine). From line 25 (the end of PAL's vertical
// blank for sprites: the first line it fetches on) each channel fetches its two control words
// (SPRxPOS, SPRxCTL) from SPRxPT; then it waits for VSTART; from VSTART to the line before VSTOP
// it fetches two data words a line (SPRxDATA, SPRxDATB); on the VSTOP line it fetches the next
// two words as new control words, so another sprite can follow in the same list from the line
// after (one line between them): the chain that shows one hardware sprite many times down the
// screen. Two words of 0 end the list (VSTART 0 is never reached). SPRxPT is reloaded each frame
// by the copper or the CPU before line 25.
//
// The display (Denise): writing SPRxDATA arms a sprite, writing SPRxCTL disarms it (so the CPU can
// drive one with no DMA: manual mode, the same data each line until it is disarmed). While armed,
// when the beam's lores position reaches HSTART the two data words are loaded into the sprite's
// shift registers and shown, 16 lores pixels (in hires too: sprites stay lores), from position
// HSTART + 1: so HSTART $80 is the first pixel of the standard window at DIWSTRT's $81 (the
// HRM's own examples disagree with each other on this: unchecked against a real machine). A
// register written at colour clock c changes the sprite from lores position 2c + 3, as Denise's
// other registers do. Sprites show only inside the display window.
//
// Colours: sprites 2n and 2n+1 share colours 17-19 + 4n (16 + 4n is see-through), DATA's bit
// the colour's bit 0 and DATB's bit 1. An odd sprite with ATTACH set joins its even partner: the
// four bits (odd DATB, odd DATA, even DATB, even DATA) pick colours 17-31. A lower-numbered sprite
// is in front of a higher one. Against the playfields, BPLCON2's PF1P (bits 2-0) and PF2P (bits
// 5-3) say how many of the pairs are in front of playfield 1 and 2 (0: none, 4: all; a single
// playfield uses PF2P, as the HRM says); a pixel of colour 0 lets everything behind it show.
//
// Collisions (CLXDAT): sprite groups (each even sprite, with its odd partner when CLXCON's ENSPx
// is set) against each other, and against the odd and even bit planes; a playfield "matches"
// where each plane CLXCON enables (ENBPx) has the value its MVBPx says (with none enabled, every
// pixel matches). Bit 0 is the odd planes against the even ones. Only inside the display window.
// The A1200 (AGA): FMODE's SPR32 and SPAGEM (bits 2-3: 0 16 pixels, 1 or 2 32, 3 64) make each of
// a sprite's fetches 1, 2 or 4 words (the control words the first word of each fetch, its other
// words not used; a row's DATA then DATB each that wide), the pointer at the fetch's width
// (its low bits not used) and the sprite that many pixels wide; BPLCON4's ESPRM (bits 7-4) and
// OSPRM (3-0) give the even and the odd sprites' colours their bank of 16 (ESPRM x 16 + 4 x pair
// + the pixel; an attached pair OSPRM x 16 + its 4 bits: unchecked); with ECSENA and BRDSPRT
// the sprites show in the border too (denise.js). Not done: SPRES (sprites in hires or super-hires
// pixels: always lores here), SSCAN2, the AGA position bits (SH0-1, SV9, EV9), CLXCON2.
// Unchecked: ECS's sprites in the border on the A600 (BPLCON3's BRDRSPRT) and SHRES positions.

export const SPRITE_DMA_LINE = 25;
const W_POS = 0, W_CTL = 1, W_DATA = 2, W_DATB = 3;
const S_OFF = 0, S_CTL = 1, S_WAIT = 2, S_DATA = 3;
// lores positions simulated on a line: from well left of the frame to its right edge
const H0 = 0x20, HN = 0x1e0;
const FB_H0 = 0x49;
const FB_W = 800;

// AGA: the words a sprite fetch takes for FMODE's bits 3-2
const SPR_WORDS = [1, 2, 2, 4];
// CLXDAT's bit for each pair of sprite groups (a, b), a < b
const PAIR_BIT = [[0, 9, 10, 11], [9, 0, 12, 13], [10, 12, 0, 14], [11, 13, 14, 0]];

export class Sprites {
  constructor(m) {
    this.m = m;
    this.pt = new Int32Array(8);
    this.pos = new Uint16Array(8);
    this.ctl = new Uint16Array(8);
    this.data = new Uint16Array(8);
    this.datb = new Uint16Array(8);
    // AGA: each sprite's DATA and DATB words (4 each: a wide fetch's)
    this.dataW = new Uint16Array(32);
    this.datbW = new Uint16Array(32);
    this.armed = new Uint8Array(8);
    this.state = new Uint8Array(8);
    // the line's start (for drawing it) and its changes: [h, sprite, which, value] ...
    this.st = { pos: new Uint16Array(8), ctl: new Uint16Array(8), data: new Uint16Array(8), datb: new Uint16Array(8), armed: new Uint8Array(8), dataW: new Uint16Array(32), datbW: new Uint16Array(32) };
    this.sw = new Uint16Array(8); // (render: a sprite's words as loaded)
    this.sbw = new Uint16Array(8);
    this.log = [];
    // a line's sprite pixels, by lores position: 2 bits a sprite
    this.px = new Uint8Array(8 * 512);
    this.attPair = new Uint8Array(4);
    // and by the frame's pixels: the colour (16-31, 0 none), the front pair, the groups there
    this.col = new Uint8Array(FB_W);
    this.pair = new Uint8Array(FB_W);
    this.groups = new Uint8Array(FB_W);
    this.reset();
  }

  reset() {
    this.pt.fill(0); this.pos.fill(0); this.ctl.fill(0); this.data.fill(0); this.datb.fill(0); this.dataW.fill(0); this.datbW.fill(0);
    this.armed.fill(0); this.state.fill(S_OFF);
    this.log.length = 0;
    this.clxcon = 0;
    this.clxdat = 0;
    this.lineHas = false;
    this.loX = 0;
    this.hiX = -1;
    this.col.fill(0);
    this.groups.fill(0);
  }

  vstart(n) { return (this.pos[n] >> 8) | ((this.ctl[n] & 4) << 6); }
  vstop(n) { return (this.ctl[n] >> 8) | ((this.ctl[n] & 2) << 7); }

  // ---------------------------------------------------------------- registers
  // SPRxPT's halves
  writePt(reg, v) {
    const n = (reg - 0x120) >> 2;
    if (reg & 2) this.pt[n] = (this.pt[n] & 0x1f0000) | (v & 0xfffe);
    else this.pt[n] = ((v & 0x1f) << 16) | (this.pt[n] & 0xffff);
  }

  // SPRxPOS, CTL, DATA, DATB written at colour clock h (by the CPU, the copper or the DMA); k: a
  // wide fetch's word (AGA), 0 the first
  write(reg, v, h, k = 0) {
    const n = (reg - 0x140) >> 3, which = (reg >> 1) & 3;
    this.set(n, which, v, k);
    this.log.push(h, n, which | (k << 2), v);
  }

  set(n, which, v, k = 0) {
    switch (which) {
      case W_POS: this.pos[n] = v; break;
      case W_CTL: this.ctl[n] = v; this.armed[n] = 0; break;
      case W_DATA: this.dataW[n * 4 + k] = v; if (!k) { this.data[n] = v; this.armed[n] = 1; } break;
      default: this.datbW[n * 4 + k] = v; if (!k) this.datb[n] = v; break;
    }
  }

  readClx() {
    const v = this.clxdat | 0x8000;
    this.clxdat = 0;
    return v;
  }

  peekClx() { return this.clxdat | 0x8000; }

  // ---------------------------------------------------------------- the DMA (from Agnus's slot)
  // colour clock h of line v, one of the sprites' odd slots $17-$35; used: the bit planes have it.
  // True if the sprite's DMA took it.
  dma(h, v, used) {
    const n = (h - 0x17) >> 2, second = (h - 0x17) & 2;
    if (!second) {
      // the line's decisions, at the channel's first slot
      if (v < SPRITE_DMA_LINE) this.state[n] = S_OFF;
      else if (v === SPRITE_DMA_LINE) this.state[n] = S_CTL;
      else if (this.state[n] === S_WAIT && v === this.vstart(n)) this.state[n] = S_DATA;
      if (this.state[n] === S_DATA && v === this.vstop(n)) this.state[n] = S_CTL;
    }
    const s = this.state[n];
    if (used || s === S_OFF || s === S_WAIT) return false;
    const ag = this.m.agnus;
    if (this.m.aga) {
      // (AGA: 1, 2 or 4 words a fetch, from the fetch's width)
      const nw = SPR_WORDS[(ag.fmode >> 2) & 3];
      const a = this.pt[n] & ~(nw * 2 - 1);
      this.pt[n] = (a + nw * 2) & 0x1ffffe;
      if (s === S_CTL) {
        this.write(0x140 + n * 8 + (second ? 2 : 0), ag.read16(a), h);
        if (second) this.state[n] = S_WAIT;
      } else for (let k = 0; k < nw; k++) this.write(0x140 + n * 8 + (second ? 6 : 4), ag.read16(a + k * 2), h, k);
      return true;
    }
    const a = this.pt[n];
    const w = ag.read16(a);
    this.pt[n] = (a + 2) & 0x1ffffe;
    if (s === S_CTL) {
      this.write(0x140 + n * 8 + (second ? 2 : 0), w, h);
      if (second) this.state[n] = S_WAIT;
    } else {
      // DATA (which arms it), then DATB: the list's order
      this.write(0x140 + n * 8 + (second ? 6 : 4), w, h);
    }
    return true;
  }

  // ---------------------------------------------------------------- a line (from Denise)
  startLine() {
    const st = this.st;
    st.pos.set(this.pos); st.ctl.set(this.ctl); st.data.set(this.data); st.datb.set(this.datb); st.armed.set(this.armed);
    st.dataW.set(this.dataW); st.datbW.set(this.datbW);
    this.log.length = 0;
  }

  // the line's sprite pixels worked out; true if there are any
  render() {
    const st = this.st, log = this.log, px = this.px;
    let lo = HN + 1, hi = -1;
    // each pair attached or not: the odd sprite's ATTACH bit, whether or not it shows on the line
    const attPair = this.attPair;
    for (let q = 0; q < 4; q++) attPair[q] = st.ctl[q * 2 + 1] & 0x80;
    // (AGA: the sprites' width in words, and their colours' banks)
    const aga = this.m.aga;
    const nw = aga ? SPR_WORDS[(this.m.agnus.fmode >> 2) & 3] : 1;
    const con4 = aga ? this.m.denise.bplcon4 : 0x11;
    const eBank = ((con4 >> 4) & 15) << 4, oBank = (con4 & 15) << 4;
    const sw = this.sw, sbw = this.sbw;
    for (let n = 0; n < 8; n++) {
      // the sprite's first change on the line (log entry li, taking effect at nextAt)
      let li = 1;
      while (li < log.length && log[li] !== n) li += 4;
      li--;
      let nextAt = li < log.length ? 2 * log[li] + 3 : Infinity;
      if (!st.armed[n] && nextAt === Infinity) continue;
      // the sprite along the line: its registers as they change, its comparator, its shifter
      let pos = st.pos[n], ctl = st.ctl[n], armed = st.armed[n];
      const dw = st.dataW.slice(n * 4, n * 4 + 4), db = st.datbW.slice(n * 4, n * 4 + 4);
      dw[0] = st.data[n];
      db[0] = st.datb[n];
      let hs = ((pos & 0xff) << 1) | (ctl & 1);
      let count = 0, bits = 16 * nw;
      const base = n * 512, att = (n & 1) ? 4 : 0;
      let h = Math.max(H0, Math.min(hs, nextAt));
      for (; h < HN; h++) {
        while (nextAt <= h) {
          const which = log[li + 2] & 3, k = log[li + 2] >> 2, v = log[li + 3];
          if (which === W_POS) pos = v;
          else if (which === W_CTL) { ctl = v; armed = 0; }
          else if (which === W_DATA) { dw[k] = v; if (!k) armed = 1; }
          else db[k] = v;
          hs = ((pos & 0xff) << 1) | (ctl & 1);
          li += 4;
          while (li < log.length && log[li + 1] !== n) li += 4;
          nextAt = li < log.length ? 2 * log[li] + 3 : Infinity;
        }
        if (armed && h === hs) {
          for (let k = 0; k < nw; k++) { sw[k] = dw[k]; sbw[k] = db[k]; }
          count = bits;
        }
        if (count) {
          const j = bits - count, b = 15 - (j & 15);
          const out = ((sw[j >> 4] >> b) & 1) | (((sbw[j >> 4] >> b) & 1) << 1);
          count--;
          if (out) {
            px[base + h + 1] = out;
            if (h + 1 < lo) lo = h + 1;
            if (h + 1 > hi) hi = h + 1;
          }
        } else if (nextAt === Infinity && (!armed || h > hs)) break;
      }
      if (att) attPair[n >> 1] = ctl & 0x80;
    }
    // the colour, the front pair and the groups at each of the frame's pixels (those of the line
    // before cleared first)
    const col = this.col, pair = this.pair, groups = this.groups;
    if (this.hiX >= 0) { col.fill(0, this.loX, this.hiX + 2); groups.fill(0, this.loX, this.hiX + 2); this.hiX = -1; }
    if (lo < FB_H0) lo = FB_H0;
    if (hi > FB_H0 + FB_W / 2 - 1) hi = FB_H0 + FB_W / 2 - 1;
    this.lineHas = hi >= lo;
    if (!this.lineHas) { if (hi >= 0) for (let n = 0; n < 8; n++) px.fill(0, n * 512 + H0, n * 512 + HN + 1); return false; }
    const en = this.clxcon >> 12; // ENSP1, 3, 5, 7 in bits 0-3
    for (let h = lo; h <= hi; h++) {
      let c = 0, p = 7, g = 0;
      for (let q = 3; q >= 0; q--) {
        const e = px[(q * 2) * 512 + h], o = px[(q * 2 + 1) * 512 + h];
        if (!e && !o) continue;
        if (e || (en & (1 << q))) g |= 1 << q;
        if (attPair[q]) c = oBank + (e | (o << 2));
        else c = e ? eBank + q * 4 + e : oBank + q * 4 + o;
        p = q;
      }
      const x = (h - FB_H0) * 2;
      col[x] = col[x + 1] = c;
      pair[x] = pair[x + 1] = p;
      groups[x] = groups[x + 1] = g;
    }
    this.loX = (lo - FB_H0) * 2;
    this.hiX = (hi - FB_H0) * 2;
    for (let n = 0; n < 8; n++) px.fill(0, n * 512 + H0, n * 512 + HN + 1);
    return true;
  }

  // a pixel inside the display window: the playfield's colour c (pal[...]) and its planes' bits
  // p (n planes; dual: dual playfield; con2: BPLCON2), with the sprites there; the colour shown
  mix(x, p, n, dual, con2, pal, c) {
    const pm = p & ((1 << n) - 1);
    // collisions
    const clx = this.clxcon;
    if (this.lineHas || !(this.clxdat & 1)) {
      const en = (clx >> 6) & 0x3f, mv = clx & 0x3f;
      const oddMask = en & 0x15, evenMask = en & 0x2a;
      const oddMatch = ((pm ^ mv) & oddMask) === 0, evenMatch = ((pm ^ mv) & evenMask) === 0;
      let bits = oddMatch && evenMatch ? 1 : 0;
      const g = this.lineHas ? this.groups[x] : 0;
      if (g) {
        for (let q = 0; q < 4; q++) {
          if (!(g & (1 << q))) continue;
          if (oddMatch) bits |= 2 << q;
          if (evenMatch) bits |= 0x20 << q;
          for (let r = q + 1; r < 4; r++) if (g & (1 << r)) bits |= 1 << PAIR_BIT[q][r];
        }
      }
      this.clxdat |= bits;
    }
    if (!this.lineHas) return c;
    const sc = this.col[x];
    if (!sc) return c;
    const sp = this.pair[x];
    const lim = (v) => (v > 4 ? 4 : v);
    if (dual) {
      // (AGA's 8 planes: the 4th plane of each, 7 and 8)
      const p1 = (pm & 1) | ((pm >> 1) & 2) | ((pm >> 2) & 4) | ((pm >> 3) & 8);
      const p2 = ((pm >> 1) & 1) | ((pm >> 2) & 2) | ((pm >> 3) & 4) | ((pm >> 4) & 8);
      const in1 = !p1 || sp < lim(con2 & 7), in2 = !p2 || sp < lim((con2 >> 3) & 7);
      return in1 && in2 ? pal[sc] : c;
    }
    return !pm || sp < lim((con2 >> 3) & 7) ? pal[sc] : c;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    const st = this.st;
    return {
      pt: Array.from(this.pt), pos: Array.from(this.pos), ctl: Array.from(this.ctl), data: Array.from(this.data), datb: Array.from(this.datb),
      dataW: Array.from(this.dataW), datbW: Array.from(this.datbW),
      armed: Array.from(this.armed), state: Array.from(this.state), clxcon: this.clxcon, clxdat: this.clxdat, log: this.log.slice(),
      st: { pos: Array.from(st.pos), ctl: Array.from(st.ctl), data: Array.from(st.data), datb: Array.from(st.datb), armed: Array.from(st.armed), dataW: Array.from(st.dataW), datbW: Array.from(st.datbW) },
    };
  }

  loadState(s) {
    if (!s) { this.reset(); return; }
    this.pt.set(s.pt); this.pos.set(s.pos); this.ctl.set(s.ctl); this.data.set(s.data); this.datb.set(s.datb);
    if (s.dataW) { this.dataW.set(s.dataW); this.datbW.set(s.datbW); }
    this.armed.set(s.armed); this.state.set(s.state);
    this.clxcon = s.clxcon; this.clxdat = s.clxdat; this.log = s.log.slice();
    for (const k of ['pos', 'ctl', 'data', 'datb', 'armed']) this.st[k].set(s.st[k]);
    if (s.st.dataW) { this.st.dataW.set(s.st.dataW); this.st.datbW.set(s.st.datbW); }
  }
}
