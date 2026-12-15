// The blitter (Agnus's) for AmigaEmu, written for it in 2026 from the Hardware Reference
// Manual's description. GPL v2 or later, see LICENSE.
//
// Area mode: a rectangle of words (BLTSIZE: height in bits 15-6, 0 for 1024; width in words in
// bits 5-0, 0 for 64; ECS's BLTSIZV and BLTSIZH: 15 and 11 bits, 0 for 32768 and 2048) is
// worked through row by row. For each word: A, B and C are read from memory by their channels
// (USEA, USEB, USEC in BLTCON0), or taken from BLTxDAT when the channel is off; A is ANDed with
// BLTAFWM on a row's first word and BLTALWM on its last (both on a one-word row), before any
// shift; A and B are shifted by ASH and BSH, right in ascending mode, left in descending
// (BLTCON1's DESC), the bits shifted out going into the next word (zeros into the blit's first
// word; a row's first word gets the bits shifted out of the row before, as the HRM says); the
// minterm (BLTCON0's LF: bit 7 ABC down to bit 0 abc) makes D; a fill (BLTCON1's IFE or EFE,
// meant for descending mode) is applied to D from its bit 0 up with the carry starting each
// row at FCI (inclusive: the edges kept; exclusive: the left edges left out); and D is written
// (unless ECS's DOFF is set). The pointers step by a word (back in descending mode) and their
// modulos are added at each row's end (taken away in descending mode). BZERO (DMACONR bit 13)
// stays set while every D made has been zero.
//
// Line mode (BLTCON1 bit 0): a line drawn a pixel at a time with the octant bits SUD, SUL and
// AUL (BLTCON1 bits 4-2: octant 0 = 110, 1 = 001, 2 = 011, 3 = 111, 4 = 101, 5 = 010, 6 = 000,
// 7 = 100, the HRM's table: SUD set when the line steps along x each pixel, SUL the minor step
// up or left, AUL the major step up or left), Bresenham's error term in BLTAPTL (4dy - 2dx to
// start, SIGN in BLTCON1 bit 6 its sign, BLTAMOD 4(dy - dx) added after a minor step, BLTBMOD
// 4dy otherwise), the pixel BLTADAT ($8000) shifted by ASH, the texture BLTBDAT from bit 15 -
// BSH on, rotating a bit a pixel (unchecked), C read and D written at BLTCPT (stepping by
// BLTCMOD a row), ONEDOT (BLTCON1 bit 1) drawing only a row's first pixel. BLTSIZE's height is
// the number of pixels (dx + 1).
//
// Time: each colour clock is one of the blitter's cycles, in the order the HRM's Table 6-2
// gives for its channels (ABCD: A B C D a word, 4 cycles; AD: A D, 2; D: D -, 2; and so on),
// a "-" taking its cycle without the bus. With sources and D, D is written a word behind (the
// first word's D cycle is idle, and the last D comes after the last word), as the table shows.
// A cycle that needs the bus waits for one that refresh, the bit planes and the copper leave;
// unless BLTPRI (DMACON bit 10, "blitter nasty") is set, the blitter lets the CPU have a cycle
// after it has kept it waiting for three. A line takes 4 cycles a pixel (C, -, D, -: the HRM's
// "eight ticks"). (Unchecked against a real machine: the cycles' order within a word and a
// line's pixel, the start's delay, fill mode costing no more, the three-cycle rule's count.)
// BLTSIZE (or BLTSIZH) starts it: BBUSY (DMACONR bit 14) is set at once; the blit runs while
// DMACON's DMAEN and BLTEN are on; at its end BBUSY clears and INTREQ's BLIT (level 3) is set.
// The pointer and data registers are worked on directly, so after a blit they hold where it
// stopped.

// the cycles of a word for each USE code (A = 8, B = 4, C = 2, D = 1), and after the last word
const PATTERN = ['--', 'D-', 'C-', 'CD-', 'B--', 'BD-', 'BC-', 'BCD-', 'A-', 'AD', 'AC', 'ACD', 'AB-', 'ABD', 'ABC', 'ABCD'];
const TAIL = { 15: 'D', 13: '-D', 11: '-D', 9: '-D', 7: '-D', 5: 'D', 3: 'D' };
const LINE_PATTERN = 'C-D-';

const s16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;

export function minterm(a, b, c, lf) {
  let d = 0;
  if (lf & 0x80) d |= a & b & c;
  if (lf & 0x40) d |= a & b & ~c;
  if (lf & 0x20) d |= a & ~b & c;
  if (lf & 0x10) d |= a & ~b & ~c;
  if (lf & 0x08) d |= ~a & b & c;
  if (lf & 0x04) d |= ~a & b & ~c;
  if (lf & 0x02) d |= ~a & ~b & c;
  if (lf & 0x01) d |= ~a & ~b & ~c;
  return d & 0xffff;
}

const STATE_KEYS = ['con0', 'con1', 'afwm', 'alwm', 'apt', 'bpt', 'cpt', 'dpt', 'amod', 'bmod', 'cmod', 'dmod', 'adat', 'bdat', 'cdat', 'ddat', 'sizv',
  'busy', 'zero', 'line', 'desc', 'use', 'pattern', 'tail', 'pipelined', 'width', 'height', 'row', 'col', 'phase', 'inTail', 'first', 'computed',
  'aold', 'bold', 'carry', 'pend', 'pendAddr', 'pendWrite', 'dotDone', 'cpuWait', 'done', 'total'];

export class Blitter {
  constructor(m) {
    this.m = m;
    this.reset();
  }

  reset() {
    this.con0 = 0; this.con1 = 0; this.afwm = 0xffff; this.alwm = 0xffff;
    this.apt = 0; this.bpt = 0; this.cpt = 0; this.dpt = 0;
    this.amod = 0; this.bmod = 0; this.cmod = 0; this.dmod = 0;
    this.adat = 0; this.bdat = 0; this.cdat = 0; this.ddat = 0;
    this.sizv = 0;
    this.busy = false;
    this.zero = true;
    this.cpuWait = 0;
    this.blits = 0; // blits started (for tests and tools)
    this.done = 0; this.total = 0;
  }

  // DMACONR's bits 14 (BBUSY) and 13 (BZERO)
  dmaconBits() {
    return (this.busy ? 0x4000 : 0) | (this.zero ? 0x2000 : 0);
  }

  read(reg) {
    return reg === 0 ? this.ddat : 0;
  }

  write(reg, v) {
    const ecs = this.m.ecs;
    const hi = (p) => ((v & 0x1f) << 16) | (p & 0xffff), lo = (p) => (p & 0x1f0000) | (v & 0xfffe);
    switch (reg) {
      case 0x040: this.con0 = v; break;
      case 0x042: this.con1 = v; break;
      case 0x044: this.afwm = v; break;
      case 0x046: this.alwm = v; break;
      case 0x048: this.cpt = hi(this.cpt); break;
      case 0x04a: this.cpt = lo(this.cpt); break;
      case 0x04c: this.bpt = hi(this.bpt); break;
      case 0x04e: this.bpt = lo(this.bpt); break;
      case 0x050: this.apt = hi(this.apt); break;
      case 0x052: this.apt = lo(this.apt); break;
      case 0x054: this.dpt = hi(this.dpt); break;
      case 0x056: this.dpt = lo(this.dpt); break;
      case 0x058: this.start((v >> 6) & 0x3ff || 1024, v & 0x3f || 64); break;
      case 0x05a: if (ecs) this.con0 = (this.con0 & 0xff00) | (v & 0xff); break;
      case 0x05c: if (ecs) this.sizv = v & 0x7fff; break;
      case 0x05e: if (ecs) this.start(this.sizv || 0x8000, v & 0x7ff || 0x800); break;
      case 0x060: this.cmod = s16(v & 0xfffe); break;
      case 0x062: this.bmod = s16(v & 0xfffe); break;
      case 0x064: this.amod = s16(v & 0xfffe); break;
      case 0x066: this.dmod = s16(v & 0xfffe); break;
      case 0x070: this.cdat = v; break;
      case 0x072: this.bdat = v; break;
      case 0x074: this.adat = v; break;
    }
  }

  start(height, width) {
    this.blits++;
    this.busy = true;
    this.zero = true;
    this.line = (this.con1 & 1) !== 0;
    this.desc = !this.line && (this.con1 & 2) !== 0;
    let use = (this.con0 >> 8) & 15;
    if (!this.line && this.m.ecs && (this.con1 & 0x80)) use &= ~1; // DOFF
    this.use = use;
    this.height = height;
    this.width = this.line ? 1 : width;
    this.pattern = this.line ? LINE_PATTERN : PATTERN[use];
    this.pipelined = !this.line && (use & 1) !== 0 && (use & 14) !== 0;
    this.tail = this.pipelined ? TAIL[use] : '';
    this.row = 0; this.col = 0; this.phase = 0;
    this.inTail = false;
    this.first = true;
    this.computed = false;
    this.aold = 0; this.bold = 0;
    this.carry = (this.con1 & 4) ? 1 : 0;
    this.pend = 0; this.pendAddr = 0; this.pendWrite = false;
    this.dotDone = false;
    this.cpuWait = 0;
    this.done = 0;
    this.total = this.height * this.width * this.pattern.length + this.tail.length;
    // (the CPU, running ahead in fast RAM, comes back to the chips' time often enough to see
    // the blit end)
    this.m.reschedule(this.m.cpu.cycles);
  }

  // the fewest colour clocks the blit can still take
  cyclesLeft() {
    return this.busy ? Math.max(1, this.total - this.done) : Infinity;
  }

  // ---------------------------------------------------------------- the cycles
  // the current cycle: 'A', 'B', 'C', 'D' or '-'
  current() {
    if (this.inTail) return this.tail[this.phase];
    const k = this.pattern[this.phase];
    return k === 'D' && this.pipelined && this.first ? '-' : k;
  }

  // a colour clock of Agnus's: taken is true if refresh, the bit planes or the copper had the
  // bus; cpu if the CPU is waiting for it. True if the blitter used the bus.
  slot(taken, cpu, h, nasty) {
    const kind = this.current();
    if (kind === '-') { this.next(); return false; }
    if (taken) return false;
    if (cpu) {
      if (!nasty && this.cpuWait >= 3 && (h & 1) === 0) { this.cpuWait = 0; return false; }
      this.cpuWait++;
    } else this.cpuWait = 0;
    this.cycle(kind);
    this.next();
    return true;
  }

  cycle(kind) {
    const ag = this.m.agnus, inc = this.desc ? -2 : 2;
    switch (kind) {
      case 'A': this.adat = ag.read16(this.apt); this.apt = (this.apt + inc) & 0x1ffffe; break;
      case 'B': this.bdat = ag.read16(this.bpt); this.bpt = (this.bpt + inc) & 0x1ffffe; break;
      case 'C':
        this.cdat = ag.read16(this.cpt);
        if (!this.line) this.cpt = (this.cpt + inc) & 0x1ffffe;
        break;
      case 'D':
        if (this.line) { this.linePixel(); break; }
        if (!this.pipelined) this.compute();
        if (this.pendWrite) { this.write16(this.pendAddr, this.pend); this.pendWrite = false; }
        break;
    }
  }

  next() {
    this.done++;
    this.phase++;
    if (this.inTail) {
      if (this.phase >= this.tail.length) this.finish();
      return;
    }
    if (this.phase < this.pattern.length) return;
    this.phase = 0;
    if (!this.line && !this.computed) this.compute();
    this.computed = false;
    this.first = false;
    if (++this.col < this.width) return;
    this.col = 0;
    if (!this.line) {
      // the row's end: the modulos (the D pointer's was added as its word was made)
      const sign = this.desc ? -1 : 1;
      if (this.use & 8) this.apt = (this.apt + sign * this.amod) & 0x1ffffe;
      if (this.use & 4) this.bpt = (this.bpt + sign * this.bmod) & 0x1ffffe;
      if (this.use & 2) this.cpt = (this.cpt + sign * this.cmod) & 0x1ffffe;
      this.carry = (this.con1 & 4) ? 1 : 0;
    }
    if (++this.row < this.height) return;
    if (this.tail) { this.inTail = true; this.phase = 0; return; }
    this.finish();
  }

  // a word made from A, B and C: D, to be written in the D cycle
  compute() {
    this.computed = true;
    const first = this.col === 0, last = this.col === this.width - 1;
    let a = this.adat;
    if (first) a &= this.afwm;
    if (last) a &= this.alwm;
    const ash = this.con0 >>> 12, bsh = this.con1 >>> 12, b = this.bdat;
    let as, bs;
    if (!this.desc) {
      as = (((this.aold << 16) | a) >>> ash) & 0xffff;
      bs = (((this.bold << 16) | b) >>> bsh) & 0xffff;
    } else {
      as = ((a << ash) | (this.aold >>> (16 - ash))) & 0xffff;
      bs = ((b << bsh) | (this.bold >>> (16 - bsh))) & 0xffff;
    }
    this.aold = a;
    this.bold = b;
    let d = minterm(as, bs, this.cdat, this.con0 & 0xff);
    if (this.con1 & 0x18) d = this.fill(d);
    if (d) this.zero = false;
    this.ddat = d;
    if (this.use & 1) {
      this.pend = d;
      this.pendAddr = this.dpt;
      this.pendWrite = true;
      const inc = this.desc ? -2 : 2;
      this.dpt = (this.dpt + inc) & 0x1ffffe;
      if (last) this.dpt = (this.dpt + (this.desc ? -this.dmod : this.dmod)) & 0x1ffffe;
    }
  }

  // the fill, from bit 0 (the right) to bit 15, the carry going on along the row
  fill(d) {
    const inclusive = (this.con1 & 8) !== 0;
    let out = 0, carry = this.carry;
    for (let i = 0; i < 16; i++) {
      const bit = (d >> i) & 1;
      if (inclusive) { if (bit | carry) out |= 1 << i; carry ^= bit; } else { carry ^= bit; if (carry) out |= 1 << i; }
    }
    this.carry = carry;
    return out;
  }

  // a line's pixel: drawn at BLTCPT, then the step to the next
  linePixel() {
    const con1 = this.con1;
    let ash = this.con0 >>> 12, bsh = con1 >>> 12;
    let as = (this.adat >>> ash) & 0xffff;
    if ((con1 & 2) && this.dotDone) as = 0;
    const bs = (this.bdat >>> (15 - bsh)) & 1 ? 0xffff : 0;
    const d = minterm(as, bs, this.cdat, this.con0 & 0xff);
    if (d) this.zero = false;
    this.ddat = d;
    this.write16(this.cpt, d);
    this.dpt = this.cpt;
    if (as) this.dotDone = true;
    // Bresenham's step: the error's sign chooses the minor step
    let e = s16(this.apt);
    const minor = !(con1 & 0x40);
    e = s16(e + (minor ? this.amod : this.bmod));
    const sud = con1 & 0x10, sul = con1 & 8, aul = con1 & 4;
    let cpt = this.cpt;
    const stepX = (left) => {
      if (left) { if (--ash < 0) { ash = 15; cpt -= 2; } } else if (++ash > 15) { ash = 0; cpt += 2; }
    };
    const stepY = (up) => { cpt += up ? -this.cmod : this.cmod; this.dotDone = false; };
    if (sud) stepX(aul); else stepY(aul);
    if (minor) { if (sud) stepY(sul); else stepX(sul); }
    this.cpt = cpt & 0x1ffffe;
    this.apt = (this.apt & 0x1f0000) | (e & 0xffff);
    this.con0 = (this.con0 & 0x0fff) | (ash << 12);
    this.con1 = (con1 & 0x0fbf) | (((bsh + 1) & 15) << 12) | (e < 0 ? 0x40 : 0);
  }

  write16(a, v) {
    const m = this.m;
    a &= m.chipMask & ~1;
    m.chip[a] = v >> 8;
    m.chip[a + 1] = v & 0xff;
  }

  finish() {
    this.busy = false;
    this.m.agnus.setIntreq(0x8000 | 0x40);
  }

  // ---------------------------------------------------------------- tools
  // the blit as it would finish, at once (no time passes): for tools
  runToEnd() {
    let n = 0;
    while (this.busy && n++ < 1e8) {
      const kind = this.current();
      if (kind !== '-') this.cycle(kind);
      this.next();
    }
  }

  saveState() {
    const s = {};
    for (const k of STATE_KEYS) s[k] = this[k];
    s.blits = this.blits;
    return s;
  }

  loadState(s) {
    Object.assign(this, s);
  }
}
