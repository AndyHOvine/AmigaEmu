// The Commodore Amiga 500, 600 and 1200 for AmigaEmu, written for it in 2026. GPL v2 or later,
// see LICENSE.
//
// The machine needs no browser: tools and tests run it in Node. It ties the 68000 (cpu68k.js,
// STEmu's) to the Amiga's memory and chips: Agnus with the copper (agnus.js) and the blitter
// (blitter.js), the sprites (sprites.js), Denise (denise.js), the two 8520 CIAs (cia.js), the keyboard (keyboard.js)
// and the floppy drives with Paula's disk DMA (floppy.js).
// With no Kickstart (the default) AmigaEmu's own small ROM is at $F80000 and the system a
// program calls is done in JavaScript (os.js); a program is loaded and started as AmigaDOS
// would.
//
// Time is the CPU's clock (7,093,790 Hz on the A500 and A600, a PAL 68000's; 14,187,580 Hz on
// the A1200), counted in cpu.cycles; the chips' time is colour clocks, 2 (A1200: 4) CPU clocks
// each. The machine runs from event to event: each line's start, the copper's next possible
// write, the CIAs' timers, the keyboard's bytes. The CPU runs between them; Agnus is brought up
// to the CPU's time at each event and at each of the CPU's accesses to the chip bus.
//
// The chip bus: chip RAM, slow RAM ($C00000) and the custom registers ($DFF000) are reached
// through Agnus's slots: the CPU's access waits for an even colour clock that no DMA has, and
// then takes two colour clocks (one of them the slot), as a 68000's 4-clock bus cycle does at
// 7 MHz. On the A1200 the 68000 core runs at 14 MHz and its chip accesses are timed the same
// way (two colour clocks, eight of its clocks): near enough for now (the 68EC020's own timing
// and instructions come in a later stage). Fast RAM ($200000, up to 8 MB, on every model in
// this stage) and the ROM never wait. The CIAs ($BFE001 odd bytes, CIA-A; $BFD000 even bytes,
// CIA-B) are 6800-family chips: an access waits for the E clock (finishing on the first E
// clock edge at least 6 CPU clocks on: 6-15 clocks on the 68000, unchecked).
//
// Memory map: chip RAM from 0 (mirrored to $1FFFFF), Kickstart's ROM over it at 0 while CIA-A's
// OVL is set (only with a Kickstart ROM; AmigaEmu's own system starts with OVL clear), fast RAM
// at $200000, the CIAs at $BFxxxx, slow RAM at $C00000, the custom registers at $DFF000, the
// ROM at $F80000. Nothing else answers: reads give 0, writes go nowhere (no bus errors).

import { Cpu68k } from './cpu68k.js';
import { Cpu68020 } from './cpu68020.js';
import { Agnus, LINE_CCK, LONG_LINES, SHORT_LINES, REG, DMAF, INTF } from './agnus.js';
import { Denise, FB_W, FB_LINES, STD_X, STD_Y } from './denise.js';
import { Cia } from './cia.js';
import { Keyboard, KEYCODES } from './keyboard.js';
import { NoKickstart, ROM_BASE, MEMF } from './os.js';
import { Blitter } from './blitter.js';
import { Sprites } from './sprites.js';
import { Paula } from './paula.js';
import { Floppy } from './floppy.js';

export const PAL_HZ = 7093790;
export const CCK_HZ = PAL_HZ / 2;
export const JOY = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, FIRE1: 16, FIRE2: 32 };

export const MODELS = {
  a500: { name: 'Amiga 500', chip: 512, slow: 512, fast: 0, hz: PAL_HZ, ecs: false, aga: false, kickstart: 34, agnusId: 0x00, deniseId: 0xffff, cpu: '68000' },
  a600: { name: 'Amiga 600', chip: 1024, slow: 0, fast: 0, hz: PAL_HZ, ecs: true, aga: false, kickstart: 37, agnusId: 0x20, deniseId: 0xfffc, cpu: '68000' },
  a1200: { name: 'Amiga 1200', chip: 2048, slow: 0, fast: 0, hz: PAL_HZ * 2, ecs: true, aga: true, kickstart: 39, agnusId: 0x22, deniseId: 0xfff8, cpu: '68EC020' },
};

const CHIP_SIZES = [256, 512, 1024, 2048];

export class Amiga {
  // model: 'a500', 'a600' or 'a1200'; chip, slow, fast: memory in KB (each the model's own when
  // left out: chip 256-2048 in powers of two, slow 0-1536 in steps of 256, fast 0-8192 in steps
  // of 64); kickstart: the version the system says it is (34, 37, 39, 40: the model's own when
  // left out), or a Kickstart ROM image (Uint8Array, 256K or 512K at $F80000, overlaid at 0 as
  // the machine starts); ext: a 512K extended ROM at $E00000 (AROS's aros-ext.bin, beside its
  // aros-rom.bin as the Kickstart)
  constructor({ model = 'a500', chip, slow, fast, kickstart, ext } = {}) {
    this.files = new Map(); // the program's drive: upper-case name (with / between folders) to Uint8Array
    this.onConsole = null; // (text): what the program writes to Output()
    this.onExit = null; // (code)
    this.onFileWrite = null; // (name): a file was written or deleted
    this.configure({ model, chip, slow, fast, kickstart, ext });
  }

  // another model or memory, and switched on again (reset()); the files stay
  configure({ model = this.model || 'a500', chip, slow, fast, kickstart, ext } = {}) {
    if (!MODELS[model]) model = 'a500';
    const spec = MODELS[model];
    this.model = model;
    this.spec = spec;
    this.ecs = spec.ecs;
    this.aga = spec.aga;
    const kb = (v, d) => (v === undefined || v === null ? d : v | 0);
    let c = kb(chip, spec.chip);
    if (!CHIP_SIZES.includes(c)) c = spec.chip;
    this.chipSize = c * 1024;
    this.chipMask = this.chipSize - 1;
    this.slowSize = Math.max(0, Math.min(1536, kb(slow, spec.slow) & ~255)) * 1024;
    this.fastSize = Math.max(0, Math.min(8192, kb(fast, spec.fast) & ~63)) * 1024;
    this.kickImage = kickstart instanceof Uint8Array ? kickstart : null;
    this.extImage = this.kickImage && ext instanceof Uint8Array ? ext : null;
    this.kickVersion = typeof kickstart === 'number' ? kickstart : spec.kickstart;
    this.hz = spec.hz;
    this.k = spec.hz / CCK_HZ; // CPU clocks a colour clock
    this.ePeriod = 10 * this.k / 2;
    this.chip = new Uint8Array(this.chipSize);
    this.slow = new Uint8Array(this.slowSize);
    this.fast = new Uint8Array(this.fastSize);
    this.cpu = model === 'a1200' ? new Cpu68020(this) : new Cpu68k(this);
    this.cpu.movec = model === 'a1200';
    this.cpu.nativeFrom = ROM_BASE;
    this.cpu.slots = false;
    // fast RAM: the CPU reads and writes it itself, with no waits
    this.cpu.ram = this.fast;
    this.cpu.ramLo = 0x200000;
    this.cpu.ramHi = 0x200000 + this.fastSize;
    this.cpu.ramOff = 0x200000;
    this.agnus = new Agnus(this);
    this.agnus.blitterBusy = () => !!(this.blitter && this.blitter.busy);
    this.denise = new Denise(this);
    this.video = this.denise;
    this.ciaA = new Cia('A', this.ePeriod, (on) => this.ciaIrq(0x0008, on));
    this.ciaB = new Cia('B', this.ePeriod, (on) => this.ciaIrq(0x2000, on));
    this.ciaA.portA = () => this.ciaAInputs();
    this.ciaA.onPortA = (pra, ddra) => { this.ovl = ddra & 1 ? pra & 1 : 1; };
    this.ciaA.onSpMode = (out) => this.keyboard.spMode(out, this.cpu.cycles);
    this.keyboard = new Keyboard(this.hz, this.ciaA, (t) => this.reschedule(t));
    this.blitter = new Blitter(this);
    this.sprites = new Sprites(this);
    this.paula = new Paula(this, this.audioRate || 48000);
    // (the drives keep their disks through a change of model)
    const drives = this.floppy ? this.floppy.drives : null;
    this.floppy = new Floppy(this);
    if (drives) this.floppy.drives = drives;
    this.ciaB.onPortB = (pins) => this.floppy.portB(pins);
    this.os = new NoKickstart(this);
    this.cpu.native = (op) => this.os.native(op);
    this.cpu.iack = () => -1; // (the autovectors)
    this.cpu.onReset = () => this.resetChips();
    this.reset();
  }

  get time() { return this.cpu.cycles / this.hz; }
  get frames() { return this.agnus.frame; }
  get clock() { return this.hz; }
  // the CPU clocks the frame now running takes (a long frame's 313 lines, a short one's 312)
  get frameCycles() { return (this.agnus.lof ? LONG_LINES : SHORT_LINES) * LINE_CCK * this.k; }

  // the machine as switched on, the system set up and waiting for a program (the files stay)
  reset() {
    this.chip.fill(0);
    this.slow.fill(0);
    this.fast.fill(0);
    this.cpu.reset(false);
    this.cpu.cycles = 0;
    this.exited = false;
    this.exitCode = 0;
    this.exitCheck = null;
    this.bootCheck = null; // (a booted disk: what its boot block's program didn't give back, os.js dosBoot)
    this.error = null;
    this.errorPc = null;
    this.console = '';
    this.program = null;
    this.ovl = 0;
    this.joyX = [0, 0];
    this.joyY = [0, 0];
    this.joyBits = [0, 0];
    this.joyOn = [false, false];
    this.mouseButtons = 0;
    this.mouseAt = null;
    this.potgo = 0;
    this.custom = new Uint16Array(256); // what was written to the registers nothing else keeps
    this.resetChips();
    if (this.kickImage) {
      this.os.state();
      this.ovl = 1;
      this.cpu.native = null;
      this.cpu.reset(true);
    } else {
      this.ovl = 0;
      this.cpu.native = (op) => this.os.native(op);
      this.os.install();
      this.os.park();
    }
  }

  resetChips() {
    this.agnus.reset();
    this.blitter.reset();
    this.sprites.reset();
    this.denise.reset();
    this.ciaA.reset();
    this.ciaB.reset();
    this.keyboard.reset(this.cpu.cycles);
    this.agnus.cck = Math.floor(this.cpu.cycles / this.k);
    this.agnus.lineStart = this.agnus.cck;
    this.paula.reset();
    this.floppy.reset();
    this.denise.startLine(0);
    this.ovl = 1;
    this.updateIpl();
  }

  // the custom chips and CIAs as Kickstart leaves them with Workbench on the screen
  setupAsSystem(copinit) {
    const w = (r, v) => this.customWriteNow(r, v);
    w(REG.DMACON, 0x7fff); w(REG.INTENA, 0x7fff); w(REG.INTREQ, 0x7fff); w(REG.ADKCON, 0x7fff);
    w(REG.COP1LC, copinit >>> 16); w(REG.COP1LC + 2, copinit & 0xffff);
    w(REG.COP2LC, copinit >>> 16); w(REG.COP2LC + 2, copinit & 0xffff);
    w(REG.BPLCON0, 0x0200); w(REG.DIWSTRT, 0x2c81); w(REG.DIWSTOP, 0x2cc1); w(REG.DDFSTRT, 0x0038); w(REG.DDFSTOP, 0x00d0);
    [0x05a, 0xfff, 0x002, 0xf80].forEach((c, i) => w(REG.COLOR00 + i * 2, c));
    // (the A1200: the AGA registers as Kickstart 3's display sets them for an OCS screen)
    if (this.aga) { w(REG.FMODE, 0); w(REG.BPLCON3, 0x0c00); w(REG.BPLCON4, 0x0011); }
    w(REG.COPJMP1, 0);
    w(REG.DMACON, 0x8000 | DMAF.MASTER | DMAF.RASTER | DMAF.COPPER | DMAF.BLITTER | DMAF.SPRITE | DMAF.DISK);
    w(REG.INTENA, 0x8000 | INTF.INTEN | INTF.EXTER | INTF.VERTB | INTF.PORTS | INTF.SOFTINT);
    const now = this.cpu.cycles;
    const a = this.ciaA, b = this.ciaB;
    a.write(2, 0x03, now); a.write(0, 0x00, now); a.write(13, 0x88, now);
    b.write(2, 0xc0, now); b.write(0, 0xc0, now); b.write(1, 0xff, now); b.write(3, 0xff, now);
  }

  // ---------------------------------------------------------------- programs
  // an AmigaDOS executable (hunk file) loaded and started as the Shell starts a command (or,
  // with workbench, as Workbench starts a tool). The machine is switched on again first. name:
  // the command's name; args: its arguments (a newline is added). { hunks: [{ addr, size, chip }] }
  loadHunk(bytes, { name = 'PROGRAM', args = '', workbench = false } = {}) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (this.kickImage) throw new Error('loadHunk needs AmigaEmu\'s own system (no Kickstart ROM)');
    this.reset();
    const r = this.os.start(bytes, { name, args, workbench });
    this.program = this.os.program;
    return r;
  }

  // (STEmu's name for it)
  loadExe(bytes, opts) { return this.loadHunk(bytes, opts); }

  // ---------------------------------------------------------------- disks
  // an .adf (880K) into a drive (DF0: unless drive says 1-3, which connects that drive)
  insertDisk(adf, { drive = 0, writeProtected = false } = {}) {
    this.floppy.insert(adf instanceof Uint8Array ? adf : new Uint8Array(adf), { drive, writeProtected });
  }

  // the machine switched on with a disk in DF0: (adf, or the one in it) to boot as an Amiga does:
  // with a Kickstart ROM, the ROM boots it; else AmigaEmu's own strap runs its boot block and
  // AmigaEmu's AmigaDOS its startup-sequence (os.js). Throws if it can't boot
  bootDisk(adf = null, { writeProtected = false } = {}) {
    if (adf) this.insertDisk(adf, { writeProtected });
    this.reset();
    if (this.kickImage) return;
    const why = this.os.bootDisk();
    if (why) throw new Error(`The disk doesn't boot: ${why}`);
  }

  ejectDisk(drive = 0) { this.floppy.eject(drive); }

  // the disk in a drive as it is now (what was written to it read back into the .adf), or null
  diskImage(drive = 0) { return this.floppy.adf(drive); }

  // ---------------------------------------------------------------- the chip bus
  // the CPU's access waits for its slot; chipDone() after it
  chipBus() {
    const cpu = this.cpu, ag = this.agnus;
    const t = Math.ceil(cpu.cycles / this.k);
    if (ag.cck < t) ag.sync(t);
    while (!ag.slot(true)) ag.advance();
  }

  chipDone() {
    const s = this.agnus.cck;
    this.agnus.advance();
    this.cpu.cycles = (s + 2) * this.k - 4;
  }

  // the CIAs wait for the E clock
  ciaWait() {
    const cpu = this.cpu, e = this.ePeriod;
    const done = Math.ceil((cpu.cycles + 6) / e) * e;
    cpu.cycles = done - 4;
  }

  isChipBus(a) {
    return a < 0x200000 || (a >= 0xc00000 && a < 0xc00000 + this.slowSize) || (a & 0xfff000) === 0xdff000;
  }

  read8(a) {
    if (a < 0x200000) {
      this.chipBus();
      const v = this.ovl && a < 0x80000 ? this.romByte(a) : this.chip[a & this.chipMask];
      this.chipDone();
      return v;
    }
    if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) { this.chipBus(); const v = this.slow[a - 0xc00000]; this.chipDone(); return v; }
    if ((a & 0xfff000) === 0xdff000) { this.chipBus(); const w = this.customRead(a & 0x1fe); this.chipDone(); return a & 1 ? w & 0xff : w >> 8; }
    if (a >= 0xa00000 && a < 0xc00000) { this.ciaWait(); return this.ciaRead(a); }
    if (a >= 0x200000 && a < 0x200000 + this.fastSize) return this.fast[a - 0x200000];
    return this.romByte(a);
  }

  read16(a) {
    if (a < 0x200000) {
      this.chipBus();
      let v;
      if (this.ovl && a < 0x80000) v = (this.romByte(a) << 8) | this.romByte(a + 1);
      else { const o = a & this.chipMask; v = (this.chip[o] << 8) | this.chip[o + 1]; }
      this.chipDone();
      return v;
    }
    if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) { this.chipBus(); const o = a - 0xc00000; const v = (this.slow[o] << 8) | this.slow[o + 1]; this.chipDone(); return v; }
    if ((a & 0xfff000) === 0xdff000) { this.chipBus(); const v = this.customRead(a & 0x1fe); this.chipDone(); return v; }
    if (a >= 0xa00000 && a < 0xc00000) { this.ciaWait(); return (this.ciaRead(a) << 8) | this.ciaRead(a + 1); }
    if (a >= 0x200000 && a < 0x200000 + this.fastSize) { const o = a - 0x200000; return (this.fast[o] << 8) | this.fast[o + 1]; }
    return (this.romByte(a) << 8) | this.romByte(a + 1);
  }

  // a long in one access where the bus is 32 bits (the A1200's chip RAM: the 68EC020's long is
  // one slot), else as two words
  read32(a) {
    if (a < 0x200000 && !(this.ovl && a < 0x80000)) {
      this.chipBus();
      const o = a & this.chipMask;
      const v = ((this.chip[o] << 24) | (this.chip[o + 1] << 16) | (this.chip[(o + 2) & this.chipMask] << 8) | this.chip[(o + 3) & this.chipMask]) >>> 0;
      this.chipDone();
      return v;
    }
    const h = this.read16(a);
    return ((h << 16) | this.read16(a + 2)) >>> 0;
  }

  write32(a, v) {
    if (a < 0x200000) {
      this.chipBus();
      const o = a & this.chipMask;
      this.chip[o] = v >>> 24; this.chip[o + 1] = (v >>> 16) & 0xff; this.chip[(o + 2) & this.chipMask] = (v >>> 8) & 0xff; this.chip[(o + 3) & this.chipMask] = v & 0xff;
      this.chipDone();
      return;
    }
    this.write16(a, v >>> 16);
    this.write16(a + 2, v & 0xffff);
  }

  write8(a, v) {
    if (a < 0x200000) { this.chipBus(); this.chip[a & this.chipMask] = v; this.chipDone(); return; }
    if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) { this.chipBus(); this.slow[a - 0xc00000] = v; this.chipDone(); return; }
    // (a byte written to a custom register is on both halves of the bus)
    if ((a & 0xfff000) === 0xdff000) { this.chipBus(); this.customWrite(a & 0x1fe, (v << 8) | v); this.chipDone(); return; }
    if (a >= 0xa00000 && a < 0xc00000) { this.ciaWait(); this.ciaWrite(a, v); return; }
    if (a >= 0x200000 && a < 0x200000 + this.fastSize) this.fast[a - 0x200000] = v;
  }

  write16(a, v) {
    if (a < 0x200000) { this.chipBus(); const o = a & this.chipMask; this.chip[o] = v >> 8; this.chip[o + 1] = v & 0xff; this.chipDone(); return; }
    if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) { this.chipBus(); const o = a - 0xc00000; this.slow[o] = v >> 8; this.slow[o + 1] = v & 0xff; this.chipDone(); return; }
    if ((a & 0xfff000) === 0xdff000) { this.chipBus(); this.customWrite(a & 0x1fe, v); this.chipDone(); return; }
    if (a >= 0xa00000 && a < 0xc00000) { this.ciaWait(); this.ciaWrite(a, v >> 8); this.ciaWrite(a + 1, v & 0xff); return; }
    if (a >= 0x200000 && a < 0x200000 + this.fastSize) { const o = a - 0x200000; this.fast[o] = v >> 8; this.fast[o + 1] = v & 0xff; }
  }

  romByte(a) {
    if (this.kickImage) {
      const n = this.kickImage.length;
      if (a < 0x80000 || a >= 0xf80000) return this.kickImage[a & (n - 1)];
      if (this.extImage && a >= 0xe00000 && a < 0xe00000 + this.extImage.length) return this.extImage[a - 0xe00000];
      return 0;
    }
    const r = this.os.romAt(a < 0x80000 ? a + ROM_BASE : a);
    return r < 0 ? 0 : r;
  }

  // ---------------------------------------------------------------- the CIAs
  ciaRead(a) {
    const r = (a >> 8) & 15, now = this.cpu.cycles;
    if (a & 1) return !(a & 0x1000) ? this.ciaA.read(r, now) : 0xff;
    return !(a & 0x2000) ? this.ciaB.read(r, now) : 0xff;
  }

  ciaWrite(a, v) {
    const r = (a >> 8) & 15, now = this.cpu.cycles;
    if (a & 1) { if (!(a & 0x1000)) { this.ciaA.write(r, v, now); this.reschedule(this.ciaA.next); } return; }
    if (!(a & 0x2000)) { this.ciaB.write(r, v, now); this.reschedule(this.ciaB.next); }
  }

  ciaIrq(bit, on) {
    if (on) this.agnus.setIntreq(0x8000 | bit);
  }

  // CIA-A's port A: /FIR1 (bit 7, port 1's fire), /FIR0 (bit 6, port 0's: the left mouse
  // button), the drives' /RDY, /TK0, /WPRO and /CHNG (bits 5-2, floppy.js), LED and OVL
  ciaAInputs() {
    const fire0 = this.joyOn[0] ? this.joyBits[0] & JOY.FIRE1 : this.mouseButtons & 1;
    const fire1 = this.joyBits[1] & JOY.FIRE1;
    return (fire1 ? 0 : 0x80) | (fire0 ? 0 : 0x40) | this.floppy.inputs() | 0x03;
  }

  // ---------------------------------------------------------------- the custom registers
  customRead(reg) {
    const ag = this.agnus;
    switch (reg) {
      case 0x002: return (ag.dmacon & 0x07ff) | (this.blitter ? this.blitter.dmaconBits() : 0x2000);
      case 0x004: return (ag.lof << 15) | (this.spec.agnusId << 8) | ((ag.vpos >> 8) & (this.ecs ? 7 : 1));
      case 0x006: return ((ag.vpos & 0xff) << 8) | ag.hpos;
      case 0x00a: return this.joyDat(0);
      case 0x00c: return this.joyDat(1);
      case 0x010: return ag.adkcon;
      case 0x016: return this.potgor();
      case 0x018: return 0x3000; // SERDATR: the transmitter empty
      case 0x01a: return this.floppy.dskbytr();
      case 0x01c: return ag.intena;
      case 0x01e: return ag.intreq;
      case 0x00e: return this.sprites.readClx();
      case 0x07c: return this.spec.deniseId;
      case 0x088: ag.copperJump(1); return 0;
      case 0x08a: ag.copperJump(2); return 0;
    }
    if (reg < 0x40 && this.blitter && reg === 0) return this.blitter.read(reg);
    return 0;
  }

  // a register written by the copper (in its slot)
  copperWrite(reg, v) { this.customWrite(reg, v); }

  customWrite(reg, v) {
    const ag = this.agnus, de = this.denise, h = ag.hpos;
    this.custom[reg >> 1] = v;
    if (reg >= 0x180 && reg < 0x1c0) { de.write(reg, v, h); return; }
    if (reg === 0x020 || reg === 0x022 || reg === 0x024 || reg === 0x07e) { this.floppy.write(reg, v); return; }
    if (reg >= 0x0e0 && reg < (this.aga ? 0x100 : 0x0f8)) {
      const p = ((reg - 0x0e0) >> 2) + 1;
      if (reg & 2) ag.bplpt[p] = (ag.bplpt[p] & 0x1f0000) | (v & 0xfffe);
      else ag.bplpt[p] = ((v & 0x1f) << 16) | (ag.bplpt[p] & 0xffff);
      return;
    }
    if (reg >= 0x110 && reg < (this.aga ? 0x120 : 0x11c)) { de.bpldat(((reg - 0x110) >> 1) + 1, v, h); return; }
    if (reg >= 0x120 && reg < 0x180) { if (reg < 0x140) this.sprites.writePt(reg, v); else this.sprites.write(reg, v, h); return; }
    if (reg >= 0x040 && reg < 0x080) { if (this.blitter) this.blitter.write(reg, v); return; }
    if (reg >= 0x0a0 && reg < 0x0e0) { this.paula.write(reg, v); return; }
    switch (reg) {
      case 0x02a: ag.lof = (v >> 15) & 1; return;
      case 0x02e: ag.copcon = v; return;
      case 0x098: this.sprites.clxcon = v; return;
      case 0x034: this.potgo = v; return;
      case 0x036: for (let p = 0; p < 2; p++) { this.joyX[p] = (this.joyX[p] & 3) | (v & 0xfc); this.joyY[p] = (this.joyY[p] & 3) | ((v >> 8) & 0xfc); } return;
      case 0x080: ag.cop1lc = ((v & 0x1f) << 16) | (ag.cop1lc & 0xffff); return;
      case 0x082: ag.cop1lc = (ag.cop1lc & 0x1f0000) | (v & 0xfffe); return;
      case 0x084: ag.cop2lc = ((v & 0x1f) << 16) | (ag.cop2lc & 0xffff); return;
      case 0x086: ag.cop2lc = (ag.cop2lc & 0x1f0000) | (v & 0xfffe); return;
      case 0x088: ag.copperJump(1); return;
      case 0x08a: ag.copperJump(2); return;
      case 0x08e: ag.diwstrt = v; ag.diwHighOn = false; de.write(reg, v, h); return;
      case 0x090: ag.diwstop = v; ag.diwHighOn = false; de.write(reg, v, h); return;
      case 0x092: ag.ddfstrt = v & 0xfe; return;
      case 0x094: ag.ddfstop = v & 0xfe; return;
      case 0x096:
        if (v & 0x8000) ag.dmacon |= v & 0x07ff; else ag.dmacon &= ~v & 0x07ff;
        this.paula.dmacon();
        return;
      case 0x09a: ag.setIntena(v); return;
      case 0x09c:
        ag.setIntreq(v);
        // (a CIA still asking holds its bit)
        if (this.ciaA.irqLine) ag.intreq |= 0x0008;
        if (this.ciaB.irqLine) ag.intreq |= 0x2000;
        this.updateIpl();
        return;
      case 0x09e: if (v & 0x8000) ag.adkcon |= v & 0x7fff; else ag.adkcon &= ~v & 0x7fff; return;
      case 0x100: ag.bplcon0 = v; de.write(reg, v, h); return;
      case 0x102: case 0x104: case 0x106: de.write(reg, v, h); return;
      case 0x108: ag.bplmod1 = (v << 16) >> 16; return;
      case 0x10a: ag.bplmod2 = (v << 16) >> 16; return;
      case 0x1e4: if (this.ecs) { ag.diwhigh = v; ag.diwHighOn = true; de.write(reg, v, h); } return;
      // AGA: BPLCON4 (the planes' XOR, the sprites' colour banks), FMODE (the fetch widths)
      case 0x10c: if (this.aga) de.write(reg, v, h); return;
      case 0x1fc: if (this.aga) ag.fmode = v; return;
    }
  }

  // a register written by AmigaEmu's own system now (no slot waited for)
  customWriteNow(reg, v) {
    this.agnus.sync(Math.floor(this.cpu.cycles / this.k));
    this.customWrite(reg, v);
  }

  updateIpl() { this.cpu.ipl = this.agnus.ipl(); }

  // ---------------------------------------------------------------- the ports
  // JOY0DAT / JOY1DAT: Y's counter in bits 15-8, X's in 7-0; a joystick's switches in bits 9, 8,
  // 1 and 0 (right: bit 1; left: bit 9; down: bit 1 XOR bit 0; up: bit 9 XOR bit 8)
  joyDat(p) {
    let x = this.joyX[p] & 0xff, y = this.joyY[p] & 0xff;
    if (this.joyOn[p]) {
      const b = this.joyBits[p];
      const right = b & JOY.RIGHT ? 1 : 0, left = b & JOY.LEFT ? 1 : 0, down = b & JOY.DOWN ? 1 : 0, up = b & JOY.UP ? 1 : 0;
      x = (x & 0xfc) | (right << 1) | (right ^ down);
      y = (y & 0xfc) | (left << 1) | (left ^ up);
    }
    return (y << 8) | x;
  }

  // POTGOR: the second (and middle) buttons on the pot pins, low while pressed; a pin set as an
  // output reads what was written to it, and still low while its button is pressed
  potgor() {
    const port0 = this.joyOn[0] ? (this.joyBits[0] & JOY.FIRE2 ? 2 : 0) : this.mouseButtons;
    const pressed = [port0 & 4, port0 & 2, 0, this.joyBits[1] & JOY.FIRE2]; // LX (middle), LY (right), RX, RY
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const dat = 0x100 << (i * 2), out = 0x200 << (i * 2);
      const level = this.potgo & out ? (this.potgo & dat ? 1 : 0) : 1;
      if (level && !pressed[i]) v |= dat;
    }
    return v;
  }

  // the family's joystick bits (JOY) on a port: 1 (the joystick port) or 0 (the mouse's)
  setJoystick(bits, port = 1) {
    port &= 1;
    this.joyBits[port] = bits;
    this.joyOn[port] = true;
  }

  // the mouse (in port 0) at a place on the screen (lores pixels), with its buttons (1 left, 2
  // right, 4 middle): its counters move by the difference
  setMouse(x, y, buttons = this.mouseButtons) {
    if (!this.mouseAt) this.mouseAt = { x, y };
    const dx = x - this.mouseAt.x, dy = y - this.mouseAt.y;
    this.mouseAt = { x, y };
    this.moveMouse(dx, dy, buttons);
  }

  // the mouse moved by dx, dy (counts: a lores pixel each)
  moveMouse(dx, dy, buttons = this.mouseButtons) {
    this.joyOn[0] = false;
    this.mouseButtons = buttons;
    this.joyX[0] = (this.joyX[0] + Math.round(dx)) & 0xff;
    this.joyY[0] = (this.joyY[0] + Math.round(dy)) & 0xff;
  }

  // a key on the Amiga's keyboard by the browser's name for it (KeyboardEvent.code)
  key(code, down) {
    const raw = KEYCODES[code];
    if (raw !== undefined) this.keyRaw(raw, down);
  }

  // a key by its raw code
  keyRaw(raw, down) {
    this.keyboard.key(raw, down, this.cpu.cycles);
  }

  // ---------------------------------------------------------------- running
  reschedule(t) {
    if (t < this.cpu.runUntil) this.cpu.runUntil = Math.max(t, this.cpu.cycles);
  }

  nextEvent() {
    const ag = this.agnus, k = this.k;
    let t = (ag.lineStart + LINE_CCK) * k;
    const c = ag.copperNext();
    if (c * k < t) t = c * k;
    // (a blit running: back no later than it could end)
    if (this.blitter.busy && (ag.dmacon & 0x240) === 0x240) t = Math.min(t, (ag.cck + this.blitter.cyclesLeft()) * k);
    // (an audio interrupt due)
    const p = this.paula.nextIrq();
    if (p * k < t) t = Math.max(p * k, this.cpu.cycles);
    return Math.min(t, this.ciaA.next, this.ciaB.next, this.keyboard.next);
  }

  // everything brought up to the CPU's time
  catchUp() {
    const now = this.cpu.cycles;
    this.agnus.sync(Math.floor(now / this.k));
    this.paula.sync(this.agnus.cck);
    if (now >= this.ciaA.next) this.ciaA.run(now);
    if (now >= this.ciaB.next) this.ciaB.run(now);
    if (now >= this.keyboard.next) this.keyboard.run(now);
  }

  // the TODs' inputs
  hsync() { this.ciaB.todTick(); }
  vsync() { this.ciaA.todTick(); }

  // until the next frame starts (the picture complete), or until a debugger sets
  // video.frameCompleted = 2 (at once)
  runFrame() {
    const f = this.agnus.frame;
    this.denise.frameCompleted = 0;
    let lines = 0;
    while (this.agnus.frame === f && this.denise.frameCompleted !== 2 && lines++ < 1000) this.runLine();
  }

  // until the next line starts
  runLine() {
    this.catchUp();
    const ag = this.agnus;
    this.runTo((ag.lineStart + LINE_CCK) * this.k, true);
  }

  // for n of the CPU's clock cycles
  runCycles(n) {
    this.runTo(this.cpu.cycles + n);
  }

  runTo(end, lineEnd = false) {
    const cpu = this.cpu, ag = this.agnus;
    const line = ag.vpos, frame = ag.frame;
    let stuck = 0;
    while (cpu.cycles < end) {
      const stop = Math.min(end, this.nextEvent());
      if (stop > cpu.cycles) {
        if (cpu.run(stop)) {
          // a debugger's trap: a trap that keeps skipping its instruction uses no time
          if (++stuck > 1000) cpu.cycles = end;
        }
      }
      this.catchUp();
      if (this.denise.frameCompleted === 2) break;
      if (lineEnd && (ag.vpos !== line || ag.frame !== frame)) break;
    }
  }

  // ---------------------------------------------------------------- memory for tools
  // memory as the CPU sees it (the registers without the side effects reading has)
  peek(a) {
    a &= 0xffffff;
    if (a < 0x200000) return this.ovl && a < 0x80000 ? this.romByte(a) : this.chip[a & this.chipMask];
    if (a < 0x200000 + this.fastSize) return this.fast[a - 0x200000];
    if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) return this.slow[a - 0xc00000];
    if ((a & 0xfff000) === 0xdff000) { const w = this.customPeek(a & 0x1fe); return a & 1 ? w & 0xff : w >> 8; }
    if (a >= 0xa00000 && a < 0xc00000) {
      const r = (a >> 8) & 15, now = this.cpu.cycles;
      if (a & 1) return !(a & 0x1000) ? this.ciaA.peek(r, now) : 0xff;
      return !(a & 0x2000) ? this.ciaB.peek(r, now) : 0xff;
    }
    return this.romByte(a);
  }

  customPeek(reg) {
    if (reg === 0x088 || reg === 0x08a) return 0;
    if (reg === 0x00e) return this.sprites.peekClx();
    if (reg === 0x01a) return this.floppy.dskbytr(true);
    if (reg === 0x002 || reg === 0x004 || reg === 0x006 || reg === 0x00a || reg === 0x00c || reg === 0x010 || reg === 0x016 || reg === 0x018 || reg === 0x01c || reg === 0x01e || reg === 0x07c) return this.customRead(reg);
    return this.custom[reg >> 1];
  }

  peekWord(a) { return (this.peek(a) << 8) | this.peek(a + 1); }
  peekLong(a) { return ((this.peekWord(a) << 16) | this.peekWord(a + 2)) >>> 0; }

  // RAM (chip, slow, fast) written with no time and nothing watching
  pokeRam(a, v) {
    a &= 0xffffff;
    if (a < 0x200000) this.chip[a & this.chipMask] = v & 0xff;
    else if (a < 0x200000 + this.fastSize) this.fast[a - 0x200000] = v & 0xff;
    else if (a >= 0xc00000 && a < 0xc00000 + this.slowSize) this.slow[a - 0xc00000] = v & 0xff;
  }

  clearRam(a, n) { for (let i = 0; i < n; i++) this.pokeRam(a + i, 0); }
  writeBytes(a, bytes) { for (let i = 0; i < bytes.length; i++) this.pokeRam(a + i, bytes[i]); }

  // a byte written: RAM, or a custom register (as a byte on both halves of the bus) or a CIA's
  poke(a, v) {
    a &= 0xffffff;
    if ((a & 0xfff000) === 0xdff000) { this.customWriteNow(a & 0x1fe, ((v & 0xff) << 8) | (v & 0xff)); return; }
    if (a >= 0xa00000 && a < 0xc00000) { this.ciaWrite(a, v & 0xff); return; }
    this.pokeRam(a, v);
  }

  pokeWord(a, v) {
    a &= 0xfffffe;
    if ((a & 0xfff000) === 0xdff000) { this.customWriteNow(a & 0x1fe, v & 0xffff); return; }
    this.poke(a, v >> 8);
    this.poke(a + 1, v);
  }

  pokeLong(a, v) { this.pokeWord(a, v >>> 16); this.pokeWord(a + 2, v & 0xffff); }

  // ---------------------------------------------------------------- output
  // the sound since the last call (paula.js: stereo, interleaved, -1..1, at audioRate)
  takeAudio() { return this.paula.take(); }

  // the sound's sample rate (48000 unless set)
  get audioRate() { return this._audioRate || 48000; }
  set audioRate(r) { this._audioRate = r; if (this.paula) this.paula.setSampleRate(r); }

  print(text) {
    this.console += text;
    if (this.console.length > 65536) this.console = this.console.slice(-32768);
    if (this.onConsole) this.onConsole(text);
  }

  exit(code) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code | 0;
    this.exitTime = this.time;
    if (this.onExit) this.onExit(this.exitCode);
  }

  // stops with a message (an exception the program didn't handle, or a call AmigaEmu can't do)
  fail(message, pc = null) {
    this.error = message;
    this.errorPc = pc;
    this.print(`\nAmigaEmu: ${message}\n`);
    this.exit(-1);
    this.cpu.halted = true;
  }

  // the picture now: { width, height, rgba (Uint8Array, 4 bytes a pixel) }
  screenshot() {
    const v = this.denise;
    return { width: v.width, height: v.height, rgba: new Uint8Array(v.fb.buffer.slice(0, v.width * v.height * 4)) };
  }

  // the colour (0xAABBGGRR) of a lores pixel in the standard 320 x 256 window (DIWSTRT $2C81;
  // y 0-511 while interlace is on)
  pixel(x, y) {
    const v = this.denise;
    const top = v.lace ? STD_Y * 2 : STD_Y;
    return v.fb[(top + y) * FB_W + STD_X + x * 2] >>> 0;
  }

  // a hires pixel of the standard 640-wide window
  pixelHires(x, y) {
    const v = this.denise;
    const top = v.lace ? STD_Y * 2 : STD_Y;
    return v.fb[(top + y) * FB_W + STD_X + x] >>> 0;
  }

  // the A1200: a super-hires pixel of the standard 1280-wide window (Lisa's frame at 1600 across)
  pixelShres(x, y) {
    const v = this.denise;
    if (!v.fbS) return 0;
    const top = v.lace ? STD_Y * 2 : STD_Y;
    return v.fbS[(top + y) * FB_W * 2 + STD_X * 2 + x] >>> 0;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      model: this.model, chipSize: this.chipSize, slowSize: this.slowSize, fastSize: this.fastSize, kickVersion: this.kickVersion,
      cpu: this.cpu.saveState(), chip: this.chip.slice(), slow: this.slow.slice(), fast: this.fast.slice(),
      agnus: this.agnus.saveState(), denise: this.denise.saveState(), ciaA: this.ciaA.saveState(), ciaB: this.ciaB.saveState(),
      keyboard: this.keyboard.saveState(), blitter: this.blitter.saveState(), os: this.os.saveState(), sprites: this.sprites.saveState(), paula: this.paula.saveState(), floppy: this.floppy.saveState(),
      files: [...this.files].map(([k, v]) => [k, v.slice()]),
      regs: {
        ovl: this.ovl, joyX: this.joyX.slice(), joyY: this.joyY.slice(), joyBits: this.joyBits.slice(), joyOn: this.joyOn.slice(),
        mouseButtons: this.mouseButtons, potgo: this.potgo, custom: Array.from(this.custom),
        exited: this.exited, exitCode: this.exitCode, exitCheck: this.exitCheck, bootCheck: this.bootCheck, error: this.error, errorPc: this.errorPc,
      },
    };
  }

  // a state saved from a machine of the same model and memory
  loadState(s) {
    if (s.model !== this.model || s.chipSize !== this.chipSize || s.slowSize !== this.slowSize || s.fastSize !== this.fastSize) {
      throw new Error(`The state is for an ${MODELS[s.model]?.name || s.model} with ${s.chipSize / 1024}K chip, ${s.slowSize / 1024}K slow and ${s.fastSize / 1024}K fast RAM`);
    }
    this.cpu.loadState(s.cpu);
    this.chip.set(s.chip); this.slow.set(s.slow); this.fast.set(s.fast);
    this.agnus.loadState(s.agnus);
    this.denise.loadState(s.denise);
    this.ciaA.loadState(s.ciaA);
    this.ciaB.loadState(s.ciaB);
    this.keyboard.loadState(s.keyboard);
    if (s.blitter) this.blitter.loadState(s.blitter);
    this.sprites.loadState(s.sprites);
    if (s.paula) this.paula.loadState(s.paula);
    if (s.floppy) this.floppy.loadState(s.floppy);
    this.os.loadState(s.os);
    this.files = new Map(s.files.map(([k, v]) => [k, v.slice()]));
    const { custom, ...rest } = s.regs;
    Object.assign(this, rest);
    this.custom.set(custom);
    this.program = this.os.program;
    this.updateIpl();
  }
}

export { KEYCODES, REG, DMAF, INTF, MEMF, FB_W, FB_LINES, STD_X, STD_Y };
