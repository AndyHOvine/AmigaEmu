// Agnus (and Alice's OCS/ECS part) for AmigaEmu, with the copper and the interrupt and DMA
// control registers Paula keeps, written for it in 2026. GPL v2 or later, see LICENSE.
//
// Time on the chip bus is counted in colour clocks (cck: 3,546,895 a second on a PAL machine,
// two of the 68000's clocks at 7.09 MHz, four of the A1200's at 14.18 MHz). Each colour clock
// is one slot on the chip bus, and every slot goes through slot() below, in order: Agnus
// decides who has it (refresh, disk, audio, sprites, bit planes, the copper, the blitter, or the
// CPU), as the Hardware Reference Manual's DMA time-slot chart has it.
//
// A line is 227 colour clocks (hpos 0-226; the HRM's 227.5 is an NTSC figure, whose lines
// alternate 227 and 228). A frame is 313 lines (vpos 0-312) when it is a long frame and 312 when
// short: without interlace every frame is long (LOF stays set, 49.92 frames a second); with
// interlace (BPLCON0's LACE) long and short frames take turns.
//
// The fixed slots, all odd (unchecked against a real machine: the HRM's figure gives their
// count, not each position): refresh $01, $03, $05, $07; disk $09, $0B, $0D; audio $0F, $11,
// $13, $15 (channels 0-3, taken when Paula's channel has asked for a word: paula.js); sprites
// $17-$35 (two for each of the 8, taken while the sprite's DMA fetches: sprites.js). The 68000
// never uses odd slots; the blitter can.
//
// Bit planes are fetched in units of 8 colour clocks from DDFSTRT, while a unit's start is no
// later than DDFSTOP, on lines inside the display window's vertical start and stop. In a lores
// unit the planes are fetched in the order (slot 0-7) - 4 6 2 - 3 5 1, in hires 4 2 3 1 4 2 3 1
// (the HRM's figures 6-11 and 6-12): so lores with 5 or 6 planes and hires with 3 or 4 take
// even slots, which the CPU then waits for. A plane's modulo is added after its last fetch of
// the line. Plane 1's fetch is Denise's BPL1DAT, which loads all the planes' words into her
// shift registers (denise.js).
//
// The copper fetches its two words in even slots the bit planes leave, before the CPU; a MOVE
// writes its register at the second word's slot; a WAIT is compared on every slot after it
// (the vertical position's 8 bits with bit 7 always compared, the horizontal's bits 8-1, under
// their masks, and the blitter finished unless BFD is set), and the copper fetches again from
// the next even slot after the beam gets there; SKIP skips the next instruction if the beam is
// there. It starts again from COP1LC at each frame's start (vpos 0, hpos 0), and at COPJMP1 or
// COPJMP2 from that list. Registers below $40 stop it on OCS, $40-$7E unless COPCON's CDANG is
// set (ECS and AGA: below $80 unless CDANG; with it anything): unchecked against hardware.
//
// The A1200's Alice (AGA) fetches the planes by fetchAga(): 1-8 planes (BPLCON0's BPU3), lores,
// hires or super-hires (BPLCON0 bit 6), each fetch FMODE's width (bits 1-0: 0 one word, 1 or 2
// two, 3 four) from the pointer with its low bits not used, the pointer then on by that many
// bytes. A unit is 8 colour clocks at 1x (lores 8 4 6 2 7 3 5 1, so 7 and 8 planes take the
// slots OCS leaves the CPU; hires 4 2 3 1 twice; super-hires 2 1 four times), 2x lores 16
// (the eight planes' fetches in its first 8 slots, the rest free), hires 8, super-hires 8 (4 2
// 3 1 twice), 4x lores 32, hires 16, super-hires 8 (WinUAE's cycle diagrams as remembered). At
// 1x a unit starts while it is no later than DDFSTOP, as OCS; with wider units the fetch goes
// on to the end of the unit DDFSTOP is in (the units counted from the line's DDFSTRT): so lores
// 320 at 4x is DDFSTRT $38, DDFSTOP $A0 (or anything to $B8). The modulo after a plane's last
// fetch of the line, as OCS. Unchecked against an A1200: the slots inside the wider units, a
// DDFSTRT that isn't on a unit's boundary, the pointer's low bits.
//
// The blitter has the colour clocks (odd and even) that these leave (blitter.js), before the CPU
// unless it has kept the CPU waiting for three and BLTPRI is clear. The CPU's accesses to chip
// RAM, slow RAM and the custom registers wait for an even slot no one else has (amiga.js). Fast
// RAM and the ROM never wait.

export const LINE_CCK = 227;
export const LONG_LINES = 313;
export const SHORT_LINES = 312;

// lores and hires fetch units: the plane fetched in each of the 8 slots (0: none)
const LORES_ORDER = [0, 4, 6, 2, 0, 3, 5, 1];
const HIRES_ORDER = [4, 2, 3, 1, 4, 2, 3, 1];
// AGA's fetch units: [fetch width (0 1x, 1 2x, 2 4x)][resolution (0 lores, 1 hires, 2 super-hires)]:
// the plane in each slot (0 none), the words a fetch takes, and each plane's last slot
const SEQ8 = [8, 4, 6, 2, 7, 3, 5, 1];
const pad = (seq, n) => [...seq, ...new Array(n - seq.length).fill(0)];
const unit = (seq, nw) => {
  const last = new Int8Array(9).fill(-1);
  seq.forEach((p, i) => { if (p) last[p] = i; });
  return { seq, B: seq.length, nw, last };
};
const AGA_UNITS = [
  [unit(SEQ8, 1), unit(HIRES_ORDER, 1), unit([2, 1, 2, 1, 2, 1, 2, 1], 1)],
  [unit(pad(SEQ8, 16), 2), unit(SEQ8, 2), unit(HIRES_ORDER, 2)],
  [unit(pad(SEQ8, 32), 4), unit(pad(SEQ8, 16), 4), unit(SEQ8, 4)],
];
const FMODE_WIDTH = [0, 1, 1, 2];

// the custom registers' names (for tools and messages)
export const REG = {
  BLTDDAT: 0x000, DMACONR: 0x002, VPOSR: 0x004, VHPOSR: 0x006, DSKDATR: 0x008, JOY0DAT: 0x00a, JOY1DAT: 0x00c,
  CLXDAT: 0x00e, ADKCONR: 0x010, POT0DAT: 0x012, POT1DAT: 0x014, POTGOR: 0x016, SERDATR: 0x018, DSKBYTR: 0x01a,
  INTENAR: 0x01c, INTREQR: 0x01e, DSKPT: 0x020, DSKLEN: 0x024, DSKDAT: 0x026, REFPTR: 0x028, VPOSW: 0x02a,
  VHPOSW: 0x02c, COPCON: 0x02e, SERDAT: 0x030, SERPER: 0x032, POTGO: 0x034, JOYTEST: 0x036,
  BLTCON0: 0x040, BLTCON1: 0x042, BLTAFWM: 0x044, BLTALWM: 0x046, BLTCPT: 0x048, BLTBPT: 0x04c, BLTAPT: 0x050,
  BLTDPT: 0x054, BLTSIZE: 0x058, BLTCON0L: 0x05a, BLTSIZV: 0x05c, BLTSIZH: 0x05e, BLTCMOD: 0x060, BLTBMOD: 0x062,
  BLTAMOD: 0x064, BLTDMOD: 0x066, BLTCDAT: 0x070, BLTBDAT: 0x072, BLTADAT: 0x074, DENISEID: 0x07c, DSKSYNC: 0x07e,
  COP1LC: 0x080, COP2LC: 0x084, COPJMP1: 0x088, COPJMP2: 0x08a, COPINS: 0x08c, DIWSTRT: 0x08e, DIWSTOP: 0x090,
  DDFSTRT: 0x092, DDFSTOP: 0x094, DMACON: 0x096, CLXCON: 0x098, INTENA: 0x09a, INTREQ: 0x09c, ADKCON: 0x09e,
  AUD0LC: 0x0a0, BPL1PT: 0x0e0, BPLCON0: 0x100, BPLCON1: 0x102, BPLCON2: 0x104, BPLCON3: 0x106, BPL1MOD: 0x108,
  BPL2MOD: 0x10a, BPLCON4: 0x10c, CLXCON2: 0x10e, BPL1DAT: 0x110, SPR0PT: 0x120, SPR0POS: 0x140, COLOR00: 0x180,
  BEAMCON0: 0x1dc, DIWHIGH: 0x1e4, FMODE: 0x1fc,
};

// DMACON's bits
export const DMAF = { AUD0: 1, AUD1: 2, AUD2: 4, AUD3: 8, DISK: 0x10, SPRITE: 0x20, BLITTER: 0x40, COPPER: 0x80, RASTER: 0x100, MASTER: 0x200, BLITHOG: 0x400, BLTDONE: 0x4000, BLTNZERO: 0x2000 };
// INTENA / INTREQ's bits
export const INTF = { TBE: 1, DSKBLK: 2, SOFTINT: 4, PORTS: 8, COPER: 0x10, VERTB: 0x20, BLIT: 0x40, AUD0: 0x80, AUD1: 0x100, AUD2: 0x200, AUD3: 0x400, RBF: 0x800, DSKSYNC: 0x1000, EXTER: 0x2000, INTEN: 0x4000 };
// the CPU's level for each interrupt bit
const LEVEL = [1, 1, 1, 2, 3, 3, 3, 4, 4, 4, 4, 5, 5, 6];

const C_IDLE = 0, C_FETCH1 = 1, C_FETCH2 = 2, C_WAIT = 3, C_STOPPED = 4;

export class Agnus {
  // m: the machine: m.chip (chip RAM), m.chipMask, m.denise, m.ecs, m.aga, m.agnusId, and the
  // callbacks m.updateIpl(), m.hsync(), m.vsync(), m.customRead(reg), m.customWrite(reg, v)
  constructor(m) {
    this.m = m;
    this.bplpt = new Int32Array(9); // 1-6 (1-8 on AGA)
    this.reset();
  }

  reset() {
    this.cck = 0; // the slot being processed: colour clocks since switching on
    this.hpos = 0;
    this.vpos = 0;
    this.frame = 0;
    this.lof = 1;
    this.lineStart = 0; // the cck the current line started on
    this.dmacon = 0;
    this.intena = 0;
    this.intreq = 0;
    this.adkcon = 0;
    this.copcon = 0;
    this.cop1lc = 0;
    this.cop2lc = 0;
    this.diwstrt = 0;
    this.diwstop = 0;
    this.diwhigh = 0;
    this.diwHighOn = false;
    this.ddfstrt = 0;
    this.ddfstop = 0;
    this.bplcon0 = 0;
    this.bplmod1 = 0;
    this.bplmod2 = 0;
    this.fmode = 0; // AGA's FMODE
    this.fetchFrom = 0; // (AGA: the line's first unit, and the unit fetching)
    this.unit = null;
    this.bplpt.fill(0);
    this.vdiw = false; // the display window's vertical part: bit-plane DMA and Denise's picture
    this.fetching = false;
    this.unitStart = 0;
    // the copper
    this.cop = { state: C_IDLE, pc: 0, ir1: 0, ir2: 0, wakeAt: 0 };
    this.lineVdiw = false;
    this.blitterBusy = () => false;
  }

  // ---------------------------------------------------------------- reading chip RAM (DMA)
  read16(a) {
    const m = this.m;
    a &= m.chipMask & ~1;
    return (m.chip[a] << 8) | m.chip[a + 1];
  }

  // ---------------------------------------------------------------- running
  // processes the slots before colour clock t
  sync(t) {
    while (this.cck < t) {
      this.slot(false);
      this.advance();
    }
  }

  // the current slot's DMA; true if the CPU (cpu: it asks for this slot) has it
  slot(cpu) {
    const h = this.hpos;
    let used = (h & 1) === 1 && h <= 7; // refresh
    // the disk's words (floppy.js), brought up to date once a line in its first slot
    if (h === 9 && this.m.floppy) this.m.floppy.sync(this.cck);
    // audio (paula.js): a channel's word in its slot ($0F, $11, $13, $15) when it has asked
    if (h >= 0x0f && h <= 0x15 && (h & 1) && this.m.paula && this.m.paula.dmaSlot((h - 0x0f) >> 1, this.cck)) used = true;
    // bit planes
    if (this.m.aga) { if (this.fetchAga(h)) used = true; }
    else if (this.fetching || (this.vdiw && h === this.ddfStart() && (this.dmacon & 0x300) === 0x300)) {
      if (!this.fetching) { this.fetching = true; this.unitStart = h; }
      let off = h - this.unitStart;
      if (off >= 8) {
        if (h > this.ddfStop()) this.fetching = false;
        else { this.unitStart = h; off = 0; }
      }
      if (this.fetching && (this.dmacon & 0x300) === 0x300) {
        const hires = (this.bplcon0 & 0x8000) !== 0;
        const plane = (hires ? HIRES_ORDER : LORES_ORDER)[off];
        if (plane && plane <= this.bpu()) {
          used = true;
          const w = this.read16(this.bplpt[plane]);
          this.bplpt[plane] = (this.bplpt[plane] + 2) & 0x1ffffe;
          // the plane's last fetch of the line: its modulo
          if (this.unitStart + 8 > this.ddfStop() && (!hires || off >= 4)) {
            const mod = plane & 1 ? this.bplmod1 : this.bplmod2;
            this.bplpt[plane] = (this.bplpt[plane] + mod) & 0x1ffffe;
          }
          this.m.denise.bpldat(plane, w, h);
        }
      }
    }
    // sprites (sprites.js): two slots a sprite, $17-$35, while DMAEN and SPREN are on
    if ((h & 1) && h >= 0x17 && h <= 0x35 && (this.dmacon & 0x220) === 0x220 && this.m.sprites && this.m.sprites.dma(h, this.vpos, used)) used = true;
    // the copper
    const cop = this.cop;
    if (cop.state === C_WAIT) {
      if (this.copperCompare(cop.ir1, cop.ir2, h)) { cop.state = C_FETCH1; cop.wakeAt = this.cck + 1; }
    } else if (!used && (h & 1) === 0 && cop.state !== C_IDLE && cop.state !== C_STOPPED && this.cck >= cop.wakeAt && (this.dmacon & 0x280) === 0x280 && h < 0xe2) {
      used = true;
      this.copperStep(h);
    }
    // the blitter (blitter.js): the cycles the others leave, while DMAEN and BLTEN are on
    const b = this.m.blitter;
    if (b && b.busy && (this.dmacon & 0x240) === 0x240 && b.slot(used, cpu, h, (this.dmacon & 0x400) !== 0)) used = true;
    return cpu && !used && (h & 1) === 0;
  }

  advance() {
    this.cck++;
    if (++this.hpos === LINE_CCK) this.endLine();
  }

  endLine() {
    const m = this.m;
    m.denise.endLine(this.vpos, this.lineVdiw);
    this.hpos = 0;
    this.lineStart = this.cck;
    this.fetching = false;
    this.vpos++;
    if (this.vpos >= (this.lof ? LONG_LINES : SHORT_LINES)) {
      this.vpos = 0;
      this.frame++;
      if (this.bplcon0 & 4) this.lof ^= 1;
      m.denise.endFrame(this.frame, this.lof, (this.bplcon0 & 4) !== 0);
      this.vdiw = false;
      // the copper from COP1LC, VERTB, the CIA-A's TOD
      this.cop.state = C_FETCH1;
      this.cop.pc = this.cop1lc;
      this.cop.wakeAt = this.cck;
      this.setIntreq(0x8000 | INTF.VERTB);
      m.vsync();
    }
    // the display window's vertical comparators
    const v = this.vpos;
    if (v === this.vstart()) this.vdiw = true;
    if (v === this.vstop()) this.vdiw = false;
    this.lineVdiw = this.vdiw;
    m.denise.startLine(this.vpos);
    m.hsync();
  }

  // ---------------------------------------------------------------- display window and fetch
  bpu() {
    const n = (this.bplcon0 >> 12) & 7;
    if (this.bplcon0 & 0x8000) return n > 4 ? 4 : n;
    return n > 6 ? 6 : n;
  }

  // AGA: the planes BPLCON0 asks for (BPU3 the 8th)
  bpuAga() {
    const n = ((this.bplcon0 >> 12) & 7) | (this.bplcon0 & 0x10 ? 8 : 0);
    return n > 8 ? 8 : n;
  }

  // AGA: the unit for FMODE and BPLCON0 now
  unitNow() {
    const c = this.bplcon0;
    return AGA_UNITS[FMODE_WIDTH[this.fmode & 3]][c & 0x40 ? 2 : c & 0x8000 ? 1 : 0];
  }

  // AGA: whether a unit starts at colour clock h (the fetch going on)
  unitGoesOn(h, B) {
    if (B === 8) return h <= this.ddfStop();
    const stop = this.ddfStop() - this.fetchFrom;
    return h - this.fetchFrom <= Math.ceil(stop / B) * B;
  }

  // AGA: the bit planes' slot h (see the top); true if a plane took it
  fetchAga(h) {
    const on = (this.dmacon & 0x300) === 0x300;
    if (!this.fetching) {
      if (!this.vdiw || h !== this.ddfStart() || !on) return false;
      this.fetching = true;
      this.unitStart = this.fetchFrom = h;
      this.unit = this.unitNow();
    }
    let off = h - this.unitStart;
    if (off >= this.unit.B) {
      if (!this.unitGoesOn(h, this.unit.B)) { this.fetching = false; return false; }
      this.unitStart = h;
      off = 0;
      this.unit = this.unitNow();
    }
    if (!on) return false;
    const u = this.unit, plane = u.seq[off];
    if (!plane || plane > this.bpuAga()) return false;
    const nw = u.nw, de = this.m.denise;
    let a = this.bplpt[plane] & ~(nw * 2 - 1);
    for (let k = 0; k < nw; k++) de.datA[plane * 4 + k] = this.read16(a + k * 2);
    a = (a + nw * 2) & 0x1ffffe;
    // the plane's last fetch of the line: its modulo
    if (off === u.last[plane] && !this.unitGoesOn(this.unitStart + u.B, u.B)) a = (a + (plane & 1 ? this.bplmod1 : this.bplmod2)) & 0x1ffffe;
    this.bplpt[plane] = a;
    de.loadA(plane, nw, h);
    return true;
  }

  ddfStart() { const v = this.ddfstrt & 0xfc; return v < 0x18 ? 0x18 : v; }
  ddfStop() { const v = this.ddfstop & 0xfc; return v > 0xd8 ? 0xd8 : v; }

  vstart() {
    let v = this.diwstrt >>> 8;
    if (this.diwHighOn) v |= (this.diwhigh & 7) << 8;
    return v;
  }

  vstop() {
    let v = this.diwstop >>> 8;
    if (this.diwHighOn) v |= ((this.diwhigh >> 8) & 7) << 8;
    else if (!(v & 0x80)) v |= 0x100;
    return v;
  }

  // ---------------------------------------------------------------- the copper
  copperCompare(ir1, ir2, h) {
    const vm = 0x80 | ((ir2 >> 8) & 0x7f), hm = ir2 & 0xfe;
    const bv = this.vpos & 0xff & vm, wv = (ir1 >> 8) & vm;
    let ok = bv > wv || (bv === wv && (h & hm) >= (ir1 & hm));
    if (ok && !(ir2 & 0x8000) && this.blitterBusy()) ok = false;
    return ok;
  }

  copperStep(h) {
    const cop = this.cop;
    if (cop.state === C_FETCH1) {
      cop.ir1 = this.read16(cop.pc);
      cop.pc = (cop.pc + 2) & 0x1ffffe;
      cop.state = C_FETCH2;
      return;
    }
    cop.ir2 = this.read16(cop.pc);
    cop.pc = (cop.pc + 2) & 0x1ffffe;
    cop.state = C_FETCH1;
    const ir1 = cop.ir1, ir2 = cop.ir2;
    if (!(ir1 & 1)) {
      // MOVE
      const reg = ir1 & 0x1fe;
      const cdang = (this.copcon & 2) !== 0;
      const ok = this.m.ecs ? (reg >= 0x80 || cdang) : (reg >= 0x80 || (reg >= 0x40 && cdang));
      if (!ok) { cop.state = C_STOPPED; return; }
      this.m.copperWrite(reg, ir2);
      return;
    }
    if (ir2 & 1) {
      // SKIP
      if (this.copperCompare(ir1, ir2, h)) cop.pc = (cop.pc + 4) & 0x1ffffe;
      return;
    }
    cop.state = C_WAIT;
  }

  copperJump(n) {
    this.cop.pc = n === 2 ? this.cop2lc : this.cop1lc;
    this.cop.state = C_FETCH1;
    this.cop.wakeAt = this.cck + 1;
  }

  // the cck by which the copper may next write a register: the CPU runs no further without the
  // machine looking (so a copper interrupt is taken where it is written, near enough)
  copperNext() {
    const cop = this.cop;
    if ((this.dmacon & 0x280) !== 0x280 || cop.state === C_IDLE || cop.state === C_STOPPED) return Infinity;
    if (cop.state !== C_WAIT) return this.cck + 4;
    if (this.copperCompare(cop.ir1, cop.ir2, this.hpos)) return this.cck + 1;
    const vm = 0x80 | ((cop.ir2 >> 8) & 0x7f);
    if ((this.vpos & 0xff & vm) === ((cop.ir1 >> 8) & vm)) {
      if ((cop.ir2 & 0xfe) !== 0xfe) return this.cck + 8;
      const t = this.lineStart + (cop.ir1 & 0xfe);
      return t > this.cck ? t : this.cck + 8;
    }
    return Infinity;
  }

  // ---------------------------------------------------------------- interrupts
  setIntreq(v) {
    if (v & 0x8000) this.intreq |= v & 0x7fff; else this.intreq &= ~v;
    this.m.updateIpl();
  }

  setIntena(v) {
    if (v & 0x8000) this.intena |= v & 0x7fff; else this.intena &= ~v;
    this.m.updateIpl();
  }

  // the CPU's interrupt level now
  ipl() {
    if (!(this.intena & INTF.INTEN)) return 0;
    const on = this.intena & this.intreq & 0x3fff;
    if (!on) return 0;
    return LEVEL[31 - Math.clz32(on)];
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    const s = {};
    for (const k of ['cck', 'hpos', 'vpos', 'frame', 'lof', 'lineStart', 'dmacon', 'intena', 'intreq', 'adkcon', 'copcon', 'cop1lc', 'cop2lc', 'diwstrt', 'diwstop', 'diwhigh', 'diwHighOn', 'ddfstrt', 'ddfstop', 'bplcon0', 'bplmod1', 'bplmod2', 'vdiw', 'fetching', 'unitStart', 'lineVdiw', 'fmode', 'fetchFrom']) s[k] = this[k];
    s.bplpt = Array.from(this.bplpt);
    s.cop = { ...this.cop };
    return s;
  }

  loadState(s) {
    const { bplpt, cop, ...rest } = s;
    Object.assign(this, rest);
    this.fmode = rest.fmode || 0;
    this.fetchFrom = rest.fetchFrom || 0;
    this.unit = this.m.aga ? this.unitNow() : null;
    this.bplpt.fill(0);
    this.bplpt.set(bplpt);
    this.cop = { ...cop };
  }
}
