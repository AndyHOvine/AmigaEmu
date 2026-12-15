// The Motorola 68EC020 for AmigaEmu's A1200, written for it in 2026. GPL v2 or later, see
// LICENSE.
//
// The 68000 (cpu68k.js) grown into the 68EC020: what the 68000's instructions do is the same, so
// they are its own handlers; this adds the 020's instructions (MULS.L / MULU.L with 32- and 64-bit
// products, DIVS.L / DIVU.L / DIVSL.L / DIVUL.L, EXTB.L, CHK.L, LINK.L, RTD, CMP2 / CHK2, CAS,
// MOVES, PACK / UNPK, MOVE from CCR, TRAPcc, Bcc.L / BSR.L, the eight bit field instructions, TST
// of An, # and PC-relative), its addressing modes (the scaled index and the full extension word:
// base and outer displacements, memory indirect pre- and post-indexed, suppressed base and
// index), its exception frames (the format word; RTE reads it: formats 0, 1, 2, 9, $A and $B, a
// format error for any other), MOVE from SR privileged, the control registers (VBR, CACR, CAAR,
// SFC, DFC, USP, MSP, ISP) and words and longs at odd addresses (no address error for data). CALLM,
// RTM, CAS2 and BKPT are illegal instructions here; the coprocessor lines take the line F
// exception, as on an A1200 with no FPU. The trace on change of flow (T0) and the master stack
// (M) aren't kept.
//
// The instruction cache: 64 longs (256 bytes), direct mapped by address bits 7-2, each tagged
// with its address and the supervisor bit, filled from the instruction stream while CACR's E bit
// is set and F (freeze) is clear; CACR's C bit clears it all and CE the entry CAAR names. Nothing
// watches writes: code changed in memory while its longs are in the cache runs as it was until
// the cache is cleared (exec's CacheClearU, or MOVEC to CACR), as on the chip. With the cache off,
// the long fetched last is kept (the 020 fetches its instructions a long at a time), and a write
// to it drops it.
//
// Time: an instruction takes its cache-case time (the 68020 User's Manual's tables: the
// instruction in the cache, each operand access 3 clocks with no waits) and, on top, whatever
// its accesses wait for more than 3 clocks (chip RAM's slots: the A1200's chip bus is 32 bits, a
// long one access; the custom registers; the CIAs' E clock) and every instruction long fetched
// from memory (a cache miss or the cache off). The cache-case times are the manual's, as
// remembered and unchecked against a real A1200 (no WinUAE here); the instruction fetches
// overlap nothing (a real 020 fetches while it works, so a cacheless loop is a little slower
// here than on the chip).

import { Cpu68k, Group0, validEa, ALL, DATA, MEM_ALT, CONTROL, CONTROL_ALT, DATA_ALT } from './cpu68k.js';

const MASK = [0, 0xff, 0xffff, 0, 0xffffffff];
const sext8 = (v) => (v << 24) >> 24;
const sext16 = (v) => (v << 16) >> 16;

// the cache-case time an exception takes
const EXC_TIME = { 2: 50, 3: 50, 5: 38, 6: 38, 7: 23, 9: 25, 14: 25 };
// the frames by format: their sizes in bytes
const FRAME = { 0: 8, 1: 8, 2: 12, 9: 20, 10: 32, 11: 92 };

export class Cpu68020 extends Cpu68k {
  constructor(bus) {
    super(bus);
    this.movec = true;
    this.is020 = true;
  }

  build() {
    this.cc = new Uint16Array(0x10000);
    super.build();
  }

  reset(readVectors = true) {
    if (!this.ctag) { this.ctag = new Int32Array(64); this.cdata = new Uint32Array(64); }
    this.ctag.fill(-1);
    this.pipeTag = -1; this.pipeData = 0;
    this.caar = 0; this.msp = 0;
    this.t20 = this.cycles; this.x20 = 0; this.inNative = false;
    super.reset(readVectors);
  }

  get pc() { return (this.fetchAddr - 4) >>> 0; }
  set pc(v) { this.pipeTag = -1; super.pc = v; }

  // the whole instruction cache emptied (CACR's C bit, exec's CacheClearU)
  clearCache() { this.ctag.fill(-1); this.pipeTag = -1; }

  // ---------------------------------------------------------------- the bus
  // a data access of size 1, 2 or 4 that the bus takes in one go: from t20 (the instruction's
  // own clock), 3 clocks, or as long as the machine kept it (its chip slot or E clock)
  rd(a, size) {
    a &= 0xffffff;
    if (a < this.ramHi && a >= this.ramLo) {
      this.t20 += 3;
      const m = this.ram, o = a - this.ramOff;
      return size === 1 ? m[o] : size === 2 ? (m[o] << 8) | m[o + 1] : ((m[o] << 24) | (m[o + 1] << 16) | (m[o + 2] << 8) | m[o + 3]) >>> 0;
    }
    const s = this.inNative && this.cycles > this.t20 ? this.cycles : this.t20;
    this.cycles = s;
    this.accessAddr = a;
    const b = this.bus;
    const v = size === 1 ? b.read8(a) : size === 2 ? b.read16(a) : b.read32 ? b.read32(a) : ((b.read16(a) << 16) | b.read16(a + 2)) >>> 0;
    const e = this.cycles !== s ? this.cycles + 4 : s + 3;
    this.t20 = e;
    this.x20 += e - s - 3;
    return v;
  }

  wr(a, v, size) {
    a &= 0xffffff;
    if ((a & 0xfffffc) === this.pipeTag || ((a + size - 1) & 0xfffffc) === this.pipeTag) this.pipeTag = -1;
    if (a < this.ramHi && a >= this.ramLo) {
      this.t20 += 3;
      const m = this.ram, o = a - this.ramOff;
      if (size === 1) m[o] = v & 0xff;
      else if (size === 2) { m[o] = (v >> 8) & 0xff; m[o + 1] = v & 0xff; }
      else { m[o] = (v >>> 24) & 0xff; m[o + 1] = (v >> 16) & 0xff; m[o + 2] = (v >> 8) & 0xff; m[o + 3] = v & 0xff; }
      return;
    }
    const s = this.inNative && this.cycles > this.t20 ? this.cycles : this.t20;
    this.cycles = s;
    this.accessAddr = a;
    const b = this.bus;
    if (size === 1) b.write8(a, v & 0xff);
    else if (size === 2) b.write16(a, v & 0xffff);
    else if (b.write32) b.write32(a, v >>> 0);
    else { b.write16(a, (v >>> 16) & 0xffff); b.write16(a + 2, v & 0xffff); }
    const e = this.cycles !== s ? this.cycles + 4 : s + 3;
    this.t20 = e;
    this.x20 += e - s - 3;
  }

  read8(a) { this.fc = this.s ? 5 : 1; return this.rd(a, 1); }
  read16(a) {
    this.fc = this.s ? 5 : 1;
    if (!(a & 1)) return this.rd(a, 2);
    return (this.rd(a, 1) << 8) | this.rd(a + 1, 1);
  }
  read32(a) {
    this.fc = this.s ? 5 : 1;
    if (!(a & 3)) return this.rd(a, 4);
    if (!(a & 1)) return ((this.rd(a, 2) << 16) | this.rd(a + 2, 2)) >>> 0;
    return ((this.rd(a, 1) << 24) | (this.rd(a + 1, 2) << 8) | this.rd(a + 3, 1)) >>> 0;
  }
  write8(a, v) { this.fc = this.s ? 5 : 1; this.wr(a, v, 1); }
  write16(a, v) {
    this.fc = this.s ? 5 : 1;
    if (!(a & 1)) { this.wr(a, v, 2); return; }
    this.wr(a, v >> 8, 1); this.wr(a + 1, v, 1);
  }
  write32(a, v) {
    this.fc = this.s ? 5 : 1;
    if (!(a & 3)) { this.wr(a, v, 4); return; }
    if (!(a & 1)) { this.wr(a, v >>> 16, 2); this.wr(a + 2, v, 2); return; }
    this.wr(a, v >>> 24, 1); this.wr(a + 1, v >>> 8, 2); this.wr(a + 3, v, 1);
  }
  write32lo(a, v) { this.write32(a, v); }

  busRead(addr, word, fc) {
    if (fc & 2) return this.fetch(addr);
    return word ? this.read16(addr) : this.read8(addr);
  }

  busWrite(addr, word, v, fc) {
    if (word) this.write16(addr, v); else this.write8(addr, v);
  }

  readProg(a) { return this.fetch(a); }

  // an instruction word: from the cache, or the long last fetched, or a long fetched from memory
  fetch(addr) {
    if (addr & 1) throw new Group0(3, addr >>> 0, 1, this.s ? 6 : 2, 1);
    const la = addr & 0xfffffc;
    let v;
    if (this.cacr & 1) {
      const i = (la >> 2) & 63, key = la | this.s;
      if (this.ctag[i] === key) v = this.cdata[i];
      else if (this.pipeTag === la) v = this.pipeData;
      else {
        v = this.fetchLong(la);
        if (!(this.cacr & 2)) { this.ctag[i] = key; this.cdata[i] = v; }
      }
    } else if (this.pipeTag === la) v = this.pipeData;
    else v = this.fetchLong(la);
    return addr & 2 ? v & 0xffff : v >>> 16;
  }

  fetchLong(la) {
    this.fc = this.s ? 6 : 2;
    const v = this.rd(la, 4);
    this.x20 += 3;
    this.pipeTag = la;
    this.pipeData = v;
    return v;
  }

  // ---------------------------------------------------------------- running
  execute(pc) {
    const c0 = this.cycles;
    this.t20 = c0;
    this.x20 = this.cc[this.ir];
    super.execute(pc);
    const e = c0 + this.x20;
    this.cycles = e > this.t20 ? e : this.t20;
  }

  // ---------------------------------------------------------------- exceptions
  // the 020's frames: format 0 (SR, PC, the format and vector word), or format 2 with the
  // instruction's address too (zero divide, CHK and CHK2, TRAPV and TRAPcc, trace)
  exception(vector, pushPc) {
    const sr = this.sr;
    this.setSuper(1);
    this.t = 0;
    this.stopped = false;
    this.inException = true;
    if (vector === 5 || vector === 6 || vector === 7 || vector === 9) {
      this.push32(this.instPc);
      this.push16(0x2000 | (vector * 4));
    } else this.push16(vector * 4);
    this.push32(pushPc >>> 0);
    this.push16(sr);
    const to = this.read32((this.vbr + vector * 4) >>> 0);
    this.inException = false;
    this.x20 += EXC_TIME[vector] || 20;
    if (this.onException) this.onException(vector, pushPc);
    this.jump(to);
  }

  // an address error (an instruction fetched from an odd address) or a bus error: the short
  // bus fault frame (format $A, 16 words)
  group0(e, op) {
    void op;
    if (this.inException) { this.halt(); return; }
    const sr = this.sr;
    this.setSuper(1);
    this.t = 0;
    this.stopped = false;
    const pc = this.instPc;
    this.inException = true;
    try {
      const sp = (this.a[7] - 32) >>> 0;
      this.a[7] = sp;
      this.write16(sp, sr);
      this.write32(sp + 2, pc);
      this.write16(sp + 6, 0xa000 | (e.vector * 4));
      this.write16(sp + 8, 0);
      this.write16(sp + 10, (e.read ? 0x40 : 0) | 0x20 | e.fc); // the special status word
      this.write16(sp + 12, this.irc); this.write16(sp + 14, this.ir);
      this.write32(sp + 16, e.addr);
      this.write32(sp + 20, 0); this.write32(sp + 24, 0); this.write32(sp + 28, 0);
      const to = this.read32((this.vbr + e.vector * 4) >>> 0);
      this.inException = false;
      this.x20 += EXC_TIME[e.vector];
      if (this.onException) this.onException(e.vector, pc);
      this.jump(to);
    } catch (e2) {
      if (!(e2 instanceof Group0)) throw e2;
      this.halt();
    }
  }

  interrupt(level) {
    const c0 = this.cycles;
    this.t20 = c0;
    this.x20 = 26;
    this.stopped = false;
    const sr = this.sr;
    this.setSuper(1);
    this.t = 0;
    this.intMask = level;
    const pc = (this.fetchAddr - 4) >>> 0;
    this.inException = true;
    try {
      let vector = this.iack ? this.iack(level) : -1;
      if (vector < 0) vector = 24 + level;
      this.push16(vector * 4);
      this.push32(pc);
      this.push16(sr);
      const to = this.read32((this.vbr + vector * 4) >>> 0);
      this.inException = false;
      if (this.onException) this.onException(vector, pc);
      this.jump(to);
    } catch (e) {
      if (!(e instanceof Group0)) throw e;
      if (this.inException) this.halt(); else this.group0(e, this.ir);
    }
    const e = c0 + this.x20;
    this.cycles = e > this.t20 ? e : this.t20;
  }

  // RTE: the frame's format word says how much to take off the stack
  rte() {
    if (!this.s) { this.privilege(); return; }
    for (;;) {
      const sp = this.a[7] >>> 0;
      const sr = this.read16(sp);
      const pc = this.read32(sp + 2);
      const fmt = this.read16(sp + 6) >> 12;
      const size = FRAME[fmt];
      if (size === undefined) { this.exception(14, this.instPc); return; }
      this.a[7] = sp + size;
      this.sr = sr & 0xa71f;
      if (fmt === 1 && this.s) continue; // (the throwaway frame: the next one is the real one)
      this.jump(pc);
      return;
    }
  }

  // ---------------------------------------------------------------- addressing
  ea(mode, r, sz) {
    if (mode === 6) return this.indexed(this.a[r], r);
    if (mode === 7 && r === 3) return this.indexed(this.fetchAddr - 2, -1);
    return super.ea(mode, r, sz);
  }

  idx(w) {
    const r = (w >> 12) & 7;
    let x = w & 0x8000 ? this.a[r] : this.d[r];
    if (!(w & 0x800)) x = sext16(x);
    return x << ((w >> 9) & 3);
  }

  // d8(An,Xn*scale) and the full extension word's forms
  indexed(base, r) {
    void r;
    const w = this.ext();
    if (!(w & 0x100)) return (base + this.idx(w) + sext8(w)) >>> 0;
    const bdSize = (w >> 4) & 3, iis = w & 7;
    let extra = 2;
    if (w & 0x80) base = 0;
    let bd = 0;
    if (bdSize === 2) bd = sext16(this.ext());
    else if (bdSize === 3) { bd = this.ext32() | 0; extra += 2; }
    const x = w & 0x40 ? 0 : this.idx(w);
    const od = () => {
      const s = iis & 3;
      if (s === 2) return sext16(this.ext());
      if (s === 3) { extra += 2; return this.ext32() | 0; }
      return 0;
    };
    let a;
    if ((iis & 3) === 0) a = base + bd + x; // no memory indirect
    else if (w & 0x40 || !(iis & 4)) {
      // pre-indexed (or no index): [bd,An,Xn],od
      extra += 3;
      const m = this.read32((base + bd + (w & 0x40 ? 0 : x)) >>> 0);
      a = m + od();
    } else {
      // post-indexed: [bd,An],Xn,od
      extra += 3;
      const m = this.read32((base + bd) >>> 0);
      a = m + x + od();
    }
    this.x20 += extra;
    return a >>> 0;
  }

  // ---------------------------------------------------------------- the instructions
  decode(op) {
    const f = this.decode020(op);
    this.cc[op] = cc020(op);
    return f === undefined ? super.decode(op) : f;
  }

  illegalOp(op) {
    const c = this;
    if (op >> 12 === 7) {
      // the machine's own ROM calls: their accesses timed from the clock they leave
      return () => {
        if (c.native === null || c.instPc < c.nativeFrom) { c.exception(4, c.instPc); return; }
        c.cycles = c.t20;
        c.inNative = true;
        let r;
        try { r = c.native(op); } finally { c.inNative = false; }
        if (c.cycles > c.t20) c.t20 = c.cycles;
        if (r === false) c.exception(4, c.instPc);
        else if (r !== 'jump') c.prefetch();
      };
    }
    return super.illegalOp(op);
  }

  // the instructions the 020 has and the 68000 hasn't, and those it does otherwise: a handler,
  // null (illegal), or undefined (the 68000's)
  decode020(op) {
    const c = this;
    const line = op >> 12, mode = (op >> 3) & 7, reg = op & 7, rx = (op >> 9) & 7;
    switch (line) {
      case 0: {
        if ((op & 0xf9c0) === 0x00c0 && ((op >> 9) & 3) !== 3) {
          if (!validEa(mode, reg, CONTROL)) return null;
          return this.cmp2Op(op, [1, 2, 4][(op >> 9) & 3]);
        }
        if ((op & 0xf9c0) === 0x08c0 && (op & 0x0600)) {
          if (!validEa(mode, reg, MEM_ALT)) return null; // (CAS2 isn't here)
          return this.casOp(op, [0, 1, 2, 4][(op >> 9) & 3]);
        }
        if ((op & 0xff00) === 0x0e00 && ((op >> 6) & 3) !== 3) {
          if (!validEa(mode, reg, MEM_ALT)) return null;
          return this.movesOp(op, [1, 2, 4][(op >> 6) & 3]);
        }
        if ((op & 0xfff0) === 0x06c0) return null; // RTM
        if ((op & 0xffc0) === 0x06c0) return null; // CALLM
        return undefined;
      }
      case 4: {
        if ((op & 0xf1c0) === 0x4100) {
          // CHK.L <ea>,Dn
          if (!validEa(mode, reg, DATA)) return null;
          return () => {
            const bound = c.readEa(mode, reg, 4) | 0;
            const v = c.d[rx];
            c.prefetch();
            c.z = v === 0 ? 1 : 0; c.v = 0; c.c = 0;
            if (v < 0) { c.n = 1; c.exception(6, (c.fetchAddr - 4) >>> 0); return; }
            if (v > bound) { c.n = 0; c.exception(6, (c.fetchAddr - 4) >>> 0); }
          };
        }
        if ((op & 0xfff8) === 0x49c0) return () => { const v = sext8(c.d[reg]); c.logic(v >>> 0, 4); c.d[reg] = v; c.prefetch(); }; // EXTB.L
        if ((op & 0xfff8) === 0x4808) {
          // LINK.L
          return () => {
            const d = c.ext32() | 0;
            c.a[7] -= 4;
            const sp = c.a[7] >>> 0;
            c.write32(sp, reg === 7 ? sp : c.a[reg]);
            c.a[reg] = sp;
            c.a[7] += d;
            c.prefetch();
          };
        }
        if ((op & 0xfff8) === 0x4848) return null; // BKPT
        if ((op & 0xffc0) === 0x42c0) {
          // MOVE from CCR
          if (!validEa(mode, reg, DATA_ALT)) return null;
          if (mode === 0) return () => { c.dset(reg, c.ccr, 2); c.prefetch(); };
          return () => { const a = c.ea(mode, reg, 2); c.prefetch(); c.write16(a, c.ccr); };
        }
        if ((op & 0xffc0) === 0x40c0) {
          // MOVE from SR: privileged from the 68010 on
          const f = super.decode(op);
          return f ? () => (c.s ? f(op) : c.privilege()) : null;
        }
        if ((op & 0xffc0) === 0x4c00) { if (!validEa(mode, reg, DATA)) return null; return this.mulL(mode, reg); }
        if ((op & 0xffc0) === 0x4c40) { if (!validEa(mode, reg, DATA)) return null; return this.divL(mode, reg); }
        if (op === 0x4e74) return () => { const d = sext16(c.ext()); const pc = c.pop32(); c.a[7] += d; c.jump(pc); }; // RTD
        if (op === 0x4e73) return () => c.rte();
        if ((op & 0xff00) === 0x4a00 && ((op >> 6) & 3) !== 3 && op !== 0x4afc) {
          // TST: An, PC-relative and # too
          const sz = [1, 2, 4][(op >> 6) & 3];
          if (!validEa(mode, reg, ALL) || (sz === 1 && mode === 1)) return null;
          return () => { const v = c.readEa(mode, reg, sz); c.logic(v, sz); c.prefetch(); };
        }
        if ((op & 0xff80) === 0x4e80) {
          // JSR, JMP
          if (!validEa(mode, reg, CONTROL)) return null;
          const jsr = !(op & 0x40);
          return () => {
            const to = c.ea(mode, reg, 4);
            if (jsr) c.push32((c.fetchAddr - 2) >>> 0);
            c.jump(to);
          };
        }
        if ((op & 0xfb80) === 0x4880 && mode >= 2) {
          // MOVEM: each register's time
          const f = super.decode(op);
          if (!f) return null;
          const per = op & 0x400 ? 4 : 3;
          return () => {
            let m = c.irc, n = 0;
            while (m) { n += m & 1; m >>>= 1; }
            c.x20 += n * per;
            f(op);
          };
        }
        return undefined;
      }
      case 5: {
        if ((op & 0xf0f8) === 0x50f8 && reg >= 2 && reg <= 4) {
          // TRAPcc
          const cc = (op >> 8) & 15;
          return () => {
            if (reg === 2) c.ext(); else if (reg === 3) c.ext32();
            c.prefetch();
            if (c.cond(cc)) c.exception(7, (c.fetchAddr - 4) >>> 0);
          };
        }
        return undefined;
      }
      case 6: {
        // Bcc, BRA, BSR: .B, .W, and .L (a displacement of $FF)
        const cc = (op >> 8) & 15, d8 = op & 0xff;
        return () => {
          const base = c.fetchAddr - 2;
          let disp, words = 0;
          if (d8 === 0) { disp = sext16(c.irc); words = 1; } else if (d8 === 0xff) { const h = c.ext(); disp = ((h << 16) | c.irc) | 0; words = 1; } else disp = sext8(d8);
          const to = (base + disp) >>> 0;
          if (cc === 1) { c.push32((words ? c.fetchAddr : base) >>> 0); c.jump(to); return; }
          if (c.cond(cc)) { c.jump(to); return; }
          c.x20 -= 2;
          if (words) c.ext();
          c.prefetch();
        };
      }
      case 8: {
        if ((op & 0xf1f0) === 0x8140 || (op & 0xf1f0) === 0x8180) return this.packOp(op);
        return undefined;
      }
      case 14: {
        if ((op & 0xf8c0) === 0xe8c0) {
          const kind = (op >> 8) & 7;
          const readOnly = kind === 0 || kind === 1 || kind === 3 || kind === 5;
          if (mode !== 0 && !validEa(mode, reg, readOnly ? CONTROL : CONTROL_ALT)) return null;
          if (mode === 1) return null;
          return this.bitField(op, kind);
        }
        return undefined;
      }
    }
    return undefined;
  }

  mulL(mode, reg) {
    const c = this;
    return () => {
      const w = c.ext();
      const s = c.readEa(mode, reg, 4);
      const dl = (w >> 12) & 7, dh = w & 7, signed = w & 0x800;
      if (w & 0x400) {
        const p = signed ? BigInt(s | 0) * BigInt(c.d[dl]) : BigInt(s >>> 0) * BigInt(c.d[dl] >>> 0);
        const u = BigInt.asUintN(64, p);
        c.d[dh] = Number(u >> 32n) | 0;
        c.d[dl] = Number(u & 0xffffffffn) | 0;
        c.n = u >> 63n ? 1 : 0; c.z = u === 0n ? 1 : 0; c.v = 0;
      } else {
        const a = signed ? s | 0 : s >>> 0, b = signed ? c.d[dl] : c.d[dl] >>> 0;
        const lo = Math.imul(a, b);
        const p = a * b;
        c.v = signed ? (p > 0x7fffffff || p < -0x80000000 ? 1 : 0) : (p > 0xffffffff ? 1 : 0);
        c.d[dl] = lo;
        c.n = lo < 0 ? 1 : 0; c.z = lo === 0 ? 1 : 0;
      }
      c.c = 0;
      c.prefetch();
    };
  }

  divL(mode, reg) {
    const c = this;
    return () => {
      const w = c.ext();
      const s = c.readEa(mode, reg, 4);
      const dq = (w >> 12) & 7, dr = w & 7, signed = w & 0x800;
      if (signed) c.x20 += 12;
      c.prefetch();
      if (s === 0) { c.c = 0; c.exception(5, (c.fetchAddr - 4) >>> 0); return; }
      if (w & 0x400) {
        let n = (BigInt(c.d[dr] >>> 0) << 32n) | BigInt(c.d[dq] >>> 0);
        let dv;
        if (signed) { n = BigInt.asIntN(64, n); dv = BigInt(s | 0); } else dv = BigInt(s >>> 0);
        const q = n / dv, r = n % dv;
        if (signed ? q > 0x7fffffffn || q < -0x80000000n : q > 0xffffffffn) { c.v = 1; c.c = 0; return; }
        c.d[dr] = Number(BigInt.asIntN(32, r));
        c.d[dq] = Number(BigInt.asIntN(32, q));
      } else {
        let q, r;
        if (signed) {
          const a = c.d[dq], b = s | 0;
          q = Math.trunc(a / b);
          if (q > 0x7fffffff) { c.v = 1; c.c = 0; return; } // (-2^31 / -1: Dq kept)
          r = a - q * b;
        } else {
          const a = c.d[dq] >>> 0, b = s >>> 0;
          q = Math.floor(a / b);
          r = a - q * b;
        }
        if (dr !== dq) c.d[dr] = r;
        c.d[dq] = q;
      }
      const q = c.d[dq];
      c.n = q < 0 ? 1 : 0; c.z = q === 0 ? 1 : 0; c.v = 0; c.c = 0;
    };
  }

  // CMP2 and CHK2: in bounds if Rn - lower <= upper - lower (unsigned), for signed and
  // unsigned bounds alike; An against bounds sign-extended to 32 bits
  cmp2Op(op, sz) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      const w = c.ext();
      const a = c.ea(mode, reg, sz);
      let lo = c.readMem(a, sz), hi = c.readMem((a + sz) >>> 0, sz);
      const rn = (w >> 12) & 15;
      let v, m;
      if (rn >= 8) {
        v = c.a[rn - 8] >>> 0;
        if (sz === 1) { lo = sext8(lo) >>> 0; hi = sext8(hi) >>> 0; } else if (sz === 2) { lo = sext16(lo) >>> 0; hi = sext16(hi) >>> 0; }
        m = 0xffffffff;
      } else { v = c.dget(rn, sz); m = MASK[sz]; }
      c.z = v === lo || v === hi ? 1 : 0;
      c.c = ((v - lo) & m) >>> 0 > ((hi - lo) & m) >>> 0 ? 1 : 0;
      c.prefetch();
      if (w & 0x800 && c.c) c.exception(6, (c.fetchAddr - 4) >>> 0);
    };
  }

  casOp(op, sz) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      const w = c.ext();
      const a = c.ea(mode, reg, sz);
      const v = c.readMem(a, sz);
      const dc = w & 7, du = (w >> 6) & 7;
      c.cmp(c.dget(dc, sz), v, sz);
      if (c.z) c.writeMem(a, c.dget(du, sz), sz); else c.dset(dc, v, sz);
      c.prefetch();
    };
  }

  movesOp(op, sz) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      if (!c.s) { c.privilege(); return; }
      const w = c.ext();
      const rn = (w >> 12) & 15;
      const a = c.ea(mode, reg, sz);
      if (w & 0x800) c.writeMem(a, (rn < 8 ? c.d[rn] : c.a[rn - 8]) & MASK[sz], sz);
      else {
        const v = c.readMem(a, sz);
        if (rn < 8) c.dset(rn, v, sz); else c.a[rn - 8] = sz === 1 ? sext8(v) : sz === 2 ? sext16(v) : v;
      }
      c.prefetch();
    };
  }

  // PACK and UNPK: Dx to Dy, or -(Ax) to -(Ay); the source is bits 2-0
  packOp(op) {
    const c = this;
    const unpk = (op & 0x1c0) === 0x180, mem = op & 8;
    const sr = op & 7, dr = (op >> 9) & 7;
    const unpack = (b, adj) => ((((b & 0xf0) << 4) | (b & 0x0f)) + adj) & 0xffff;
    const pack = (v) => ((v >> 4) & 0xf0) | (v & 0x0f);
    return () => {
      const adj = c.ext();
      if (!mem) {
        if (unpk) c.dset(dr, unpack(c.d[sr] & 0xff, adj), 2);
        else c.dset(dr, pack((c.d[sr] + adj) & 0xffff), 1);
      } else if (unpk) {
        c.a[sr] -= sr === 7 ? 2 : 1;
        const v = unpack(c.read8(c.a[sr] >>> 0), adj);
        c.a[dr] -= 1; c.write8(c.a[dr] >>> 0, v);
        c.a[dr] -= 1; c.write8(c.a[dr] >>> 0, v >> 8);
      } else {
        c.a[sr] -= 1; const lo = c.read8(c.a[sr] >>> 0);
        c.a[sr] -= 1; const hi = c.read8(c.a[sr] >>> 0);
        c.a[dr] -= dr === 7 ? 2 : 1;
        c.write8(c.a[dr] >>> 0, pack((((hi << 8) | lo) + adj) & 0xffff));
      }
      c.prefetch();
    };
  }

  // BFTST BFEXTU BFCHG BFEXTS BFCLR BFFFO BFSET BFINS (kind 0-7)
  bitField(op, kind) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      const w = c.ext();
      const offset = w & 0x800 ? c.d[(w >> 6) & 7] : (w >> 6) & 31;
      let width = w & 0x20 ? c.d[w & 7] & 31 : w & 31;
      if (!width) width = 32;
      const dn = (w >> 12) & 7;
      const wp = 2 ** width;
      let field, put;
      if (mode === 0) {
        const o = offset & 31, v = c.d[reg] >>> 0;
        const rot = o ? ((v << o) | (v >>> (32 - o))) >>> 0 : v;
        field = width === 32 ? rot : rot >>> (32 - width);
        put = (nf) => {
          const hm = width === 32 ? 0xffffffff : (((1 << width) - 1) << (32 - width)) >>> 0;
          const rn = ((rot & ~hm) | ((nf << (32 - width)) & hm)) >>> 0;
          c.d[reg] = o ? (rn >>> o) | (rn << (32 - o)) : rn;
        };
      } else {
        const a = c.ea(mode, reg, 1);
        const ba = (a + Math.floor(offset / 8)) >>> 0, bo = offset & 7;
        const nb = (bo + width + 7) >> 3;
        let val = 0;
        for (let i = 0; i < nb; i++) val = val * 256 + c.read8((ba + i) >>> 0);
        const p = 2 ** (nb * 8 - bo - width);
        field = Math.floor(val / p) % wp;
        put = (nf) => {
          let t = val - field * p + nf * p;
          for (let i = nb - 1; i >= 0; i--) { c.write8((ba + i) >>> 0, t % 256); t = Math.floor(t / 256); }
        };
      }
      const flags = (f) => { c.n = f >= wp / 2 ? 1 : 0; c.z = f === 0 ? 1 : 0; c.v = 0; c.c = 0; };
      if (kind === 7) {
        const nf = (c.d[dn] >>> 0) % wp;
        flags(nf);
        put(nf);
      } else {
        flags(field);
        switch (kind) {
          case 1: c.d[dn] = field; break;
          case 3: c.d[dn] = field >= wp / 2 ? field - wp : field; break;
          case 5: {
            let i = 0;
            while (i < width && !(Math.floor(field / 2 ** (width - 1 - i)) & 1)) i++;
            c.d[dn] = (offset | 0) + i;
            break;
          }
          case 2: put(wp - 1 - field); break;
          case 4: put(0); break;
          case 6: put(wp - 1); break;
        }
      }
      c.prefetch();
    };
  }

  movecOp(toCtrl) {
    if (!this.s) { this.privilege(); return; }
    const w = this.ext();
    const rn = (w >> 12) & 15, cr = w & 0xfff;
    if (![0x000, 0x001, 0x002, 0x800, 0x801, 0x802, 0x803, 0x804].includes(cr)) { this.exception(4, this.instPc); return; }
    if (toCtrl) {
      const v = (rn < 8 ? this.d[rn] : this.a[rn - 8]) >>> 0;
      switch (cr) {
        case 0x000: this.sfc = v & 7; break;
        case 0x001: this.dfc = v & 7; break;
        case 0x002:
          if (v & 8) this.clearCache();
          if (v & 4) this.ctag[(this.caar >> 2) & 63] = -1;
          this.cacr = v & 3;
          break;
        case 0x800: this.usp = v; break;
        case 0x801: this.vbr = v; break;
        case 0x802: this.caar = v; break;
        case 0x803: this.msp = v; break;
        default: this.setSsp(v); break;
      }
    } else {
      const v = { 0x000: this.sfc, 0x001: this.dfc, 0x002: this.cacr, 0x800: this.usp, 0x801: this.vbr, 0x802: this.caar, 0x803: this.msp }[cr] ?? this.getSsp();
      if (rn < 8) this.d[rn] = v; else this.a[rn - 8] = v;
    }
    this.prefetch();
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return { ...super.saveState(), caar: this.caar, msp: this.msp, ctag: Array.from(this.ctag), cdata: Array.from(this.cdata) };
  }

  loadState(s) {
    super.loadState(s);
    this.caar = s.caar || 0; this.msp = s.msp || 0;
    if (s.ctag) { this.ctag.set(s.ctag); this.cdata.set(s.cdata); } else this.ctag.fill(-1);
    this.pipeTag = -1;
  }
}

// ---------------------------------------------------------------- cache-case times
// fetch effective address: the time an operand's address and read take
function fea(mode, reg, sz) {
  switch (mode) {
    case 0: case 1: return 0;
    case 2: case 3: return 4;
    case 4: case 5: return 5;
    case 6: return 7;
  }
  return [4, 5, 5, 7, sz === 4 ? 4 : 2][reg] ?? 0;
}

// calculate effective address (LEA, PEA, JMP, JSR, MOVEM, bit fields)
function cea(mode, reg) {
  if (mode === 2 || mode === 5) return 2;
  if (mode === 6) return 4;
  return [2, 4, 2, 4][reg] ?? 2;
}

// MOVE's destination
function moveDst(mode, reg) {
  return [2, 2, 4, 4, 5, 5, 7, reg === 0 ? 4 : 6][mode];
}

// an instruction's cache-case time in clocks (the 68020 User's Manual's tables, near enough)
export function cc020(op) {
  const line = op >> 12, mode = (op >> 3) & 7, reg = op & 7;
  const szc = (op >> 6) & 3, sz = [1, 2, 4, 4][szc];
  const opm = (op >> 6) & 7;
  const mem = mode >= 2;
  switch (line) {
    case 0: {
      if ((op & 0x138) === 0x108) return (op & 0x40) ? 20 : 14; // MOVEP
      if (op & 0x100 || (op & 0xf00) === 0x800) return mem ? (szc === 0 ? 4 : 6) + fea(mode, reg, 1) : 4; // bits
      if (szc === 3) return 18 + fea(mode, reg, 4); // CMP2, CHK2, CAS
      if ((op & 0xff00) === 0x0e00) return 6 + fea(mode, reg, sz);
      if (mode === 7 && reg === 4) return 12; // to CCR, SR
      const imm = sz === 4 ? 4 : 2;
      return mem ? imm + 4 + fea(mode, reg, sz) : imm + 2;
    }
    case 1: case 2: case 3: {
      const s = [0, 1, 4, 2][line];
      return fea(mode, reg, s) + moveDst((op >> 6) & 7, (op >> 9) & 7);
    }
    case 4: {
      if (op & 0x100) {
        if (opm === 7 && mode === 0) return 4; // EXTB
        if (opm === 7) return cea(mode, reg); // LEA
        return 8 + fea(mode, reg, 4); // CHK
      }
      const sub = (op >> 8) & 15;
      if (op >= 0x4e70 && op <= 0x4e77) return [518, 2, 8, 24, 12, 10, 4, 14][op & 7];
      if ((op & 0xfffe) === 0x4e7a) return 6;
      if ((op & 0xfff0) === 0x4e40) return 0; // TRAP: the exception's
      if ((op & 0xfff8) === 0x4e50) return 5; // LINK
      if ((op & 0xfff8) === 0x4808) return 6; // LINK.L
      if ((op & 0xfff8) === 0x4e58) return 6; // UNLK
      if ((op & 0xfff0) === 0x4e60) return 3; // MOVE USP
      if ((op & 0xff80) === 0x4e80) return ((op & 0x40) ? 4 : 7) + (mode === 6 || mode === 7 && reg === 3 ? 3 : mode === 2 ? 0 : 2); // JSR, JMP
      if ((op & 0xffc0) === 0x4c00) return 43 + fea(mode, reg, 4); // MULx.L
      if ((op & 0xffc0) === 0x4c40) return 78 + fea(mode, reg, 4); // DIVx.L (DIVS.L 12 more)
      if ((op & 0xfb80) === 0x4880) {
        if (mode === 0) return 4; // EXT
        return ((op & 0x400) ? 12 : 8) + cea(mode, reg); // MOVEM, and each register's
      }
      if ((op & 0xfff8) === 0x4840) return 4; // SWAP
      if ((op & 0xffc0) === 0x4840) return 5 + cea(mode, reg); // PEA
      if ((op & 0xffc0) === 0x4800) return mem ? 6 + fea(mode, reg, 1) : 6; // NBCD
      if ((op & 0xffc0) === 0x4ac0) return mem ? 12 + fea(mode, reg, 1) : 4; // TAS
      if (szc === 3) {
        if (sub === 0 || sub === 2) return mem ? 5 + fea(mode, reg, 2) : 4; // MOVE from SR, CCR
        if (sub === 4) return 4 + fea(mode, reg, 2); // to CCR
        if (sub === 6) return 8 + fea(mode, reg, 2); // to SR
      }
      if (sub === 10) return 2 + fea(mode, reg, sz); // TST
      return mem ? 4 + fea(mode, reg, sz) : 2; // NEGX CLR NEG NOT
    }
    case 5:
      if (szc === 3) {
        if (mode === 1) return 6; // DBcc
        if (mode === 7 && reg >= 2) return 4; // TRAPcc
        return mem ? 6 + cea(mode, reg) : 4; // Scc
      }
      return mem ? 4 + fea(mode, reg, sz) : 2;
    case 6: return ((op >> 8) & 15) === 1 ? 7 : 6;
    case 7: return 2;
    case 8: case 9: case 11: case 12: case 13: {
      if (opm === 3 || opm === 7) {
        if (line === 12) return 27 + fea(mode, reg, 2); // MULU.W, MULS.W
        if (line === 8) return (opm === 7 ? 56 : 44) + fea(mode, reg, 2); // DIVS.W, DIVU.W
        return (line === 11 ? 4 : 2) + fea(mode, reg, opm === 7 ? 4 : 2); // CMPA ADDA SUBA
      }
      if (opm >= 4 && mode < 2) {
        if (line === 8 && (opm === 5 || opm === 6)) return mode ? 13 : (opm === 5 ? 6 : 8); // PACK, UNPK
        if (line === 11) return mode ? 9 : 2; // CMPM, EOR Dn
        if (line === 12 && opm !== 4) return 2; // EXG
        if (line === 8 || line === 12) return mode ? 16 : 4; // SBCD, ABCD
        return mode ? 12 : 2; // SUBX, ADDX
      }
      if (opm >= 4) return 4 + fea(mode, reg, sz); // Dn,<ea>
      return 2 + fea(mode, reg, sz); // <ea>,Dn
    }
    case 14: {
      if ((op & 0xf8c0) === 0xe8c0) {
        const k = (op >> 8) & 7;
        const t = mem ? [13, 18, 24, 18, 24, 32, 24, 21][k] : [6, 8, 12, 8, 12, 18, 12, 10][k];
        return t + (mem ? cea(mode, reg) : 0);
      }
      if (szc === 3) return 6 + fea(mode, reg, 2);
      const kind = (op >> 3) & 3, left = op & 0x100, byReg = op & 0x20;
      if (kind === 1) return byReg ? 6 : 4;
      if (kind === 0) return left ? 8 : 6;
      return kind === 3 ? 8 : 12;
    }
  }
  return 20;
}
