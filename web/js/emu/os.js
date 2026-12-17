// What AmigaEmu gives a program instead of Kickstart and AmigaDOS, written for it in 2026. GPL
// v2 or later, see LICENSE.
//
// With no Kickstart ROM (the default) the machine is set up as Kickstart and Workbench leave it
// when a program is started from the Shell or from Workbench, and the few system functions a
// program calls to take the machine over and give it back are done here in JavaScript:
//
//   - ExecBase (its address at 4, in chip RAM) with what start-up code reads: LIB_VERSION per
//     model (34, 37 or 39), AttnFlags (the A1200: 68010 and 68020), ThisTask (the program's
//     Process, with pr_MsgPort and pr_CLI), VBlankFrequency 50, IDNestCnt and TDNestCnt, the
//     library list, ex_EClockFrequency.
//   - exec.library, graphics.library, dos.library and intuition.library: each a Library with its
//     jump table (a JMP at each negative offset, 6 bytes apiece) into AmigaEmu's own small ROM
//     at $F80000, where each function is one instruction that calls into JavaScript (an opcode
//     the 68000 hasn't: $71xx-$7Fxx with bit 8 set, only taken as a call in the ROM) and an RTS.
//     A function AmigaEmu doesn't do stops the run, naming it.
//   - The interrupt vectors at $64-$7C point to the ROM's own handlers (the VERTB count WaitTOF
//     waits for, the keyboard's handshake, clearing what was asked), the others to a handler that
//     stops the run with the exception and its PC (a Guru Meditation, in effect).
//   - The system's copper list (gb_copinit) shows a plain Workbench-blue screen.
//
// The functions done (and nothing else; see README):
//   exec: Supervisor, Disable, Enable, Forbid, Permit, SuperState, UserState, AllocMem, FreeMem,
//     AvailMem, FindTask, SetTaskPri, SetSignal, GetMsg, ReplyMsg, WaitPort, OldOpenLibrary,
//     CloseLibrary, OpenLibrary, FindResident (dos.library's, for a boot block), OpenDevice and
//     CloseDevice (trackdisk.device), DoIO, SendIO and WaitIO (trackdisk's commands on the disk
//     in DF0:, done at once), AllocVec and FreeVec (36+), CacheClearU, CacheClearE and
//     CacheControl (37+)
//   graphics: LoadView, WaitBlit, WaitTOF, OwnBlitter, DisownBlitter; GfxBase's gb_ActiView,
//     gb_copinit, gb_LOFlist, gb_SHFlist, gb_DefaultFont (an 8 x 8 TextFont of characters 32-255),
//     gb_DisplayFlags (PAL), gb_ChipRevBits0
//   dos: Open (1004, 1005, 1006), Close, Read, Write, Input, Output, Seek, DeleteFile, Lock,
//     UnLock, CurrentDir, IoErr, Delay
//   intuition: RemakeDisplay, RethinkDisplay (the system's view loaded again)
//
// Supervisor calls the routine at a5 in supervisor mode with a 68000's exception frame on the
// supervisor stack (SR, then the return address), so it ends with RTE, on the A1200 too (whose
// real 68020 would push a format word: AmigaEmu's 68000 core doesn't). WaitTOF returns at the
// next frame's start (even with interrupts off, which a real one would not survive); Delay waits
// its ticks of 1/50 s; WaitPort waits for a message (none ever comes but WBStartup's).
//
// A disk boots (bootDisk) as Kickstart's strap boots it: its boot block read from DF0: into chip
// RAM, "DOS" and its checksum checked, and its code called (user mode, ExecBase in a6, an
// IOStdReq for trackdisk.device in a1). It gives back d0 0 and dos.library's initialisation in a0
// (FindResident's Resident's rt_Init): then AmigaEmu's AmigaDOS starts, with the disk's files
// (its OFS read, adf.js) as the program's drive, and runs the first command of
// s/startup-sequence it finds on the disk (in its top folder or in C), with the rest of the line
// as its arguments; what the program writes is written onto the disk as well. A boot block that
// never gives back (a game's own loader, an intro) just runs.
//
// A program is loaded as LoadSeg loads it (its hunks each allocated with a size long and the
// next segment's BPTR before it) and started as the Shell starts a command, or as Workbench
// starts a tool (pr_CLI 0, a WBStartup message waiting at pr_MsgPort). Its RTS ends it, and the
// exit check compares the machine with how the program found it (amiga.js, exitCheck).
//
// The disk: the files are the program's drive, a floppy (DF0:). A dos function that reads or
// writes one switches its motor on (CIA-B's PRB bit 7 low, as trackdisk.device leaves it), and
// the system stops it 2 seconds after the last, from its own frame interrupt (the ROM's level 3
// handler, with multitasking on): as on a real Amiga, a program that takes the machine back
// straight after a call leaves the motor running until it gives the system time. Only names
// with no device or DF0: to DF3: start it (RAM:, DH0: and the like aren't floppies).
//
// strictDos (off unless set: m.os.strictDos = true, kept through resets) stops the run when a
// dos function that needs the system (Open, Close, Read, Write, Seek, DeleteFile, Lock, UnLock,
// Delay) is called while the program has it stopped: in the supervisor's mode, with interrupts
// held off (the SR's level, Disable), multitasking stopped (Forbid), the level 1-6 vectors not
// the system's, its interrupts (INTENA) or its DMA for the disk and blitter off, or the blitter
// owned on Kickstart 1.3 (whose trackdisk.device decodes with it). On a real Kickstart such a
// call hangs or crashes; AmigaEmu's own dos.library would answer it.

import { FONT8 } from './font.js';
import { readAdf, writeAdfFile, deleteAdfFile } from './adf.js';

export const ROM_BASE = 0xf80000;
export const ROM_SIZE = 0x80000;
const SYS_START = 0x400;
export const SYS_END = 0xc000; // the system's own structures in chip RAM below here

export const MEMF = { ANY: 0, PUBLIC: 1, CHIP: 2, FAST: 4, LOCAL: 0x100, CLEAR: 0x10000, LARGEST: 0x20000, REVERSE: 0x40000, TOTAL: 0x80000 };
const ERR = { NO_FREE_STORE: 103, OBJECT_IN_USE: 202, OBJECT_NOT_FOUND: 205, SEEK_ERROR: 219, DISK_FULL: 221 };
const HUNK = { UNIT: 0x3e7, NAME: 0x3e8, CODE: 0x3e9, DATA: 0x3ea, BSS: 0x3eb, RELOC32: 0x3ec, RELOC16: 0x3ed, RELOC8: 0x3ee, EXT: 0x3ef, SYMBOL: 0x3f0, DEBUG: 0x3f1, END: 0x3f2, HEADER: 0x3f3, OVERLAY: 0x3f5, BREAK: 0x3f6, DREL32: 0x3f7, RELOC32SHORT: 0x3fc };

// the libraries: their ROM blocks' opcode (high byte), and how many jump table entries
const LIBS = {
  exec: { op: 0x75, entries: 140, pos: 0x280, name: 'exec.library' },
  graphics: { op: 0x77, entries: 190, pos: 0x200, name: 'graphics.library' },
  dos: { op: 0x79, entries: 170, pos: 0x100, name: 'dos.library' },
  intuition: { op: 0x7b, entries: 140, pos: 0x100, name: 'intuition.library' },
};

const BOMBS = { 2: 'bus error', 3: 'address error', 4: 'illegal instruction', 5: 'division by zero', 6: 'CHK', 7: 'TRAPV', 8: 'privilege violation', 9: 'trace', 10: 'line A', 11: 'line F', 24: 'spurious interrupt' };

// the functions' names, for messages
const NAMES = {
  exec: { 5: 'Supervisor', 16: 'FindResident', 20: 'Disable', 21: 'Enable', 22: 'Forbid', 23: 'Permit', 25: 'SuperState', 26: 'UserState', 33: 'AllocMem', 35: 'FreeMem', 36: 'AvailMem', 49: 'FindTask', 50: 'SetTaskPri', 51: 'SetSignal', 62: 'GetMsg', 63: 'ReplyMsg', 64: 'WaitPort', 68: 'OldOpenLibrary', 69: 'CloseLibrary', 74: 'OpenDevice', 75: 'CloseDevice', 76: 'DoIO', 77: 'SendIO', 79: 'WaitIO', 92: 'OpenLibrary', 106: 'CacheClearU', 107: 'CacheClearE', 108: 'CacheControl', 114: 'AllocVec', 115: 'FreeVec' },
  graphics: { 37: 'LoadView', 38: 'WaitBlit', 45: 'WaitTOF', 76: 'OwnBlitter', 77: 'DisownBlitter' },
  dos: { 5: 'Open', 6: 'Close', 7: 'Read', 8: 'Write', 9: 'Input', 10: 'Output', 11: 'Seek', 12: 'DeleteFile', 14: 'Lock', 15: 'UnLock', 21: 'CurrentDir', 22: 'IoErr', 33: 'Delay' },
  intuition: { 64: 'RemakeDisplay', 65: 'RethinkDisplay' },
};

const NEEDS = { exec: { 106: 37, 107: 37, 108: 37, 114: 36, 115: 36 } };

// dos.library's functions that need the system running (strictDos)
const DOS_SYSTEM = new Set(['Open', 'Close', 'Read', 'Write', 'Seek', 'DeleteFile', 'Lock', 'UnLock', 'Delay']);
// the frames the floppy's motor runs on after the last access (2 seconds)
const MOTOR_FRAMES = 100;
// a name on the floppy: no device, or DF0: to DF3:
const onFloppy = (raw) => !/^[^:/]*:/.test(raw) || /^DF[0-3]:/i.test(raw);

// the system copper list's colour: Workbench 1.3's blue
const WB_BLUE = 0x05a;

export class NoKickstart {
  constructor(m) {
    this.m = m;
    this.strictDos = false;
    this.rom = this.buildRom();
    this.state();
  }

  state() {
    this.program = null;
    this.snapshot = null;
    this.handles = new Map(); // a FileHandle's BPTR to { name, data, size, pos, write, dirty, console }
    this.locks = new Map(); // a FileLock's BPTR to { name }
    this.ioErr = 0;
    this.wait = null; // what a waiting function waits for: { kind, until }
    this.blitterOwned = 0;
    this.wbMsg = 0;
    this.wbReplied = false;
    this.vblanks = 0;
    this.motorOff = 0; // the frame the floppy's motor stops at (0: not running)
    this.bootDrive = null; // the drive AmigaDOS booted from (its files are written onto its disk)
  }

  // ---------------------------------------------------------------- the ROM
  buildRom() {
    const rom = new Uint8Array(ROM_SIZE).fill(0xff);
    let at = 0;
    const w = (...ws) => { for (const v of ws) { rom[at++] = (v >> 8) & 0xff; rom[at++] = v & 0xff; } };
    const sym = this.sym = {};
    w(0x0000, 0x0000, 0x00f8, 0x0008); // (a reset with the ROM overlaid: the stack, then idle)
    sym.idle = at; w(0x4e72, 0x2000, 0x60fa); // stop #$2000; bra idle
    sym.exit = at; w(0x7101);
    sym.bootret = at; w(0x7102);
    sym.dosinit = at; w(0x7103);
    sym.level = at; for (let n = 1; n <= 7; n++) w(0x7110 + n, 0x4e73);
    sym.rte = at; w(0x4e73);
    sym.rts = at; w(0x4e75);
    sym.crash = at; for (let v = 0; v < 256; v++) w(0x7300 | v);
    for (const [k, lib] of Object.entries(LIBS)) {
      sym[k] = at;
      for (let i = 1; i <= lib.entries; i++) w((lib.op << 8) | (i & 0xff), 0x4e75);
    }
    sym.end = at;
    return rom;
  }

  romAt(a) {
    const o = a - ROM_BASE;
    return o >= 0 && o < ROM_SIZE ? this.rom[o] : -1;
  }

  addr(name) { return ROM_BASE + this.sym[name]; }

  // ---------------------------------------------------------------- memory helpers
  rb(a) { return this.m.peek(a); }
  rw(a) { return (this.m.peek(a) << 8) | this.m.peek(a + 1); }
  rl(a) { return ((this.rw(a) << 16) | this.rw(a + 2)) >>> 0; }
  wb(a, v) { this.m.pokeRam(a, v); }
  ww(a, v) { this.wb(a, v >> 8); this.wb(a + 1, v); }
  wl(a, v) { this.ww(a, v >>> 16); this.ww(a + 2, v & 0xffff); }
  str(a, max = 512) { let s = ''; for (let i = 0; i < max && a; i++) { const c = this.rb(a + i); if (!c) break; s += String.fromCharCode(c); } return s; }
  wstr(a, s) { for (let i = 0; i < s.length; i++) this.wb(a + i, s.charCodeAt(i)); this.wb(a + s.length, 0); }

  // the system area's own allocations (never freed)
  sysAlloc(size, align = 4) {
    this.sysTop = (this.sysTop + align - 1) & ~(align - 1);
    const a = this.sysTop;
    this.sysTop += size;
    if (this.sysTop > SYS_END) throw new Error('AmigaEmu: the system area is full');
    for (let i = 0; i < size; i++) this.wb(a + i, 0);
    return a;
  }

  sysStr(s) { const a = this.sysAlloc(s.length + 1, 2); this.wstr(a, s); return a; }

  // lists: a List's header at a (lh_Head, lh_Tail, lh_TailPred), nodes added at the end
  newList(a, type = 0) { this.wl(a, a + 4); this.wl(a + 4, 0); this.wl(a + 8, a); this.wb(a + 12, type); }
  addTail(list, node) {
    const pred = this.rl(list + 8);
    this.wl(node, list + 4);
    this.wl(node + 4, pred);
    this.wl(pred, node);
    this.wl(list + 8, node);
  }
  remHead(list) {
    const node = this.rl(list);
    const succ = this.rl(node);
    if (!succ) return 0;
    this.wl(list, succ);
    this.wl(succ + 4, list);
    return node;
  }

  // ---------------------------------------------------------------- the memory pools
  pools() {
    const m = this.m;
    const p = [];
    if (m.fastSize) p.push({ name: 'fast', start: 0x200000, end: 0x200000 + m.fastSize, attr: MEMF.FAST | MEMF.PUBLIC, pri: 0 });
    if (m.slowSize) p.push({ name: 'slow', start: 0xc00000, end: 0xc00000 + m.slowSize, attr: MEMF.FAST | MEMF.PUBLIC, pri: -5 });
    p.push({ name: 'chip', start: SYS_END, end: m.chipSize, attr: MEMF.CHIP | MEMF.PUBLIC, pri: -10 });
    for (const q of p) q.free = [{ start: q.start, size: q.end - q.start }];
    return p;
  }

  poolFits(pool, flags) {
    if (flags & MEMF.CHIP && !(pool.attr & MEMF.CHIP)) return false;
    if (flags & MEMF.FAST && !(pool.attr & MEMF.FAST)) return false;
    return true;
  }

  allocMem(size, flags) {
    if (size <= 0) return 0;
    size = (size + 7) & ~7;
    for (const pool of this.mem) {
      if (!this.poolFits(pool, flags)) continue;
      const list = pool.free;
      const order = flags & MEMF.REVERSE ? [...list.keys()].reverse() : list.keys();
      for (const i of order) {
        const b = list[i];
        if (b.size < size) continue;
        let a;
        if (flags & MEMF.REVERSE) { a = b.start + b.size - size; b.size -= size; } else { a = b.start; b.start += size; b.size -= size; }
        if (!b.size) list.splice(i, 1);
        if (flags & MEMF.CLEAR) this.m.clearRam(a, size);
        return a;
      }
    }
    return 0;
  }

  freeMem(a, size) {
    if (!a || size <= 0) return;
    size = (size + 7) & ~7;
    const pool = this.mem.find((p) => a >= p.start && a < p.end);
    if (!pool) return;
    const list = pool.free;
    let i = 0;
    while (i < list.length && list[i].start < a) i++;
    list.splice(i, 0, { start: a, size });
    // joined with its neighbours
    for (let j = Math.max(0, i - 1); j < list.length - 1;) {
      if (list[j].start + list[j].size === list[j + 1].start) { list[j].size += list[j + 1].size; list.splice(j + 1, 1); } else j++;
      if (j > i + 1) break;
    }
  }

  availMem(flags) {
    let total = 0, largest = 0;
    for (const pool of this.mem) {
      if (!this.poolFits(pool, flags)) continue;
      if (flags & MEMF.TOTAL) { total += pool.end - pool.start; continue; }
      for (const b of pool.free) { total += b.size; if (b.size > largest) largest = b.size; }
    }
    return flags & MEMF.LARGEST ? largest : total;
  }

  // ---------------------------------------------------------------- setting up
  get version() { return this.m.kickVersion; }

  // the system as Kickstart leaves it with the Shell or Workbench waiting (the memory is cleared)
  install() {
    const m = this.m;
    this.state();
    this.sysTop = SYS_START;
    this.mem = this.pools();
    const ver = this.version;
    // the vectors
    for (let v = 2; v < 256; v++) this.wl(v * 4, this.addr('crash') + v * 2);
    for (let n = 1; n <= 7; n++) this.wl((24 + n) * 4, this.addr('level') + (n - 1) * 4);
    this.wl(0, 0);
    // the supervisor stack
    this.ssp = this.sysAlloc(0x1800) + 0x1800;
    // the libraries
    const libs = this.libs = {};
    for (const [k, l] of Object.entries(LIBS)) {
      const neg = (l.entries * 6 + 3) & ~3;
      const base = this.sysAlloc(neg + l.pos) + neg;
      for (let i = 1; i <= l.entries; i++) {
        this.ww(base - 6 * i, 0x4ef9);
        this.wl(base - 6 * i + 2, this.addr(k) + (i - 1) * 4);
      }
      this.wb(base + 8, 9); // NT_LIBRARY
      this.wl(base + 10, this.sysStr(l.name));
      this.wb(base + 14, 6); // LIBF_SUMUSED | LIBF_CHANGED
      this.ww(base + 16, neg);
      this.ww(base + 18, l.pos);
      this.ww(base + 20, ver);
      this.ww(base + 22, 0);
      this.wl(base + 24, this.sysStr(`${l.name.replace('.library', '')} ${ver}.0 (AmigaEmu)\r\n`));
      this.ww(base + 32, k === 'exec' ? 1 : 1);
      libs[k] = base;
    }
    const exec = libs.exec, gfx = libs.graphics;
    this.wl(4, exec);
    // ExecBase
    this.ww(exec + 34, ver); // SoftVer
    this.wl(exec + 54, this.ssp); // SysStkUpper
    this.wl(exec + 58, this.ssp - 0x1800); // SysStkLower
    this.wl(exec + 62, m.chipSize); // MaxLocMem
    this.wl(exec + 78, m.slowSize ? 0xc00000 + m.slowSize : 0); // MaxExtMem
    this.wb(exec + 294, 0xff); // IDNestCnt -1
    this.wb(exec + 295, 0xff); // TDNestCnt -1
    this.ww(exec + 296, m.model === 'a1200' ? 0x0003 : 0); // AttnFlags: AFF_68010 | AFF_68020
    this.ww(exec + 288, 4); // Quantum
    for (const o of [322, 336, 350, 364, 378, 392, 406, 420, 532]) this.newList(exec + o);
    for (const k of Object.keys(LIBS)) this.addTail(exec + 378, libs[k]);
    this.wb(exec + 530, 50); // VBlankFrequency
    this.wb(exec + 531, 50); // PowerSupplyFrequency
    this.wl(exec + 568, 709379); // ex_EClockFrequency
    // the system's copper list and view
    const copinit = this.copinit = this.sysAlloc(64);
    const cop = [0x0100, 0x0200, 0x008e, 0x2c81, 0x0090, 0x2cc1, 0x0092, 0x0038, 0x0094, 0x00d0, 0x0180, WB_BLUE, 0xffff, 0xfffe];
    // (the A1200's: FMODE, BPLCON3 and BPLCON4 as well, as Kickstart 3's lists have them)
    if (m.aga) cop.splice(cop.length - 2, 0, 0x01fc, 0x0000, 0x0106, 0x0c00, 0x010c, 0x0011);
    cop.forEach((v, i) => this.ww(copinit + i * 2, v));
    this.nullList = this.sysAlloc(16);
    [0x0100, 0x0200, 0x0180, 0x0000, 0xffff, 0xfffe].forEach((v, i) => this.ww(this.nullList + i * 2, v));
    const cprlist = this.sysAlloc(12);
    this.wl(cprlist + 4, copinit);
    this.ww(cprlist + 8, cop.length / 2);
    const view = this.view = this.sysAlloc(18);
    this.wl(view + 4, cprlist); // LOFCprList
    this.wl(view + 8, cprlist); // SHFCprList
    this.ww(view + 12, 0x2c); this.ww(view + 14, 0x81);
    // GfxBase
    this.wl(gfx + 34, view); // gb_ActiView
    this.wl(gfx + 38, copinit); // gb_copinit
    this.wl(gfx + 50, copinit); // gb_LOFlist
    this.wl(gfx + 54, copinit); // gb_SHFlist
    this.wl(gfx + 154, this.makeFont()); // gb_DefaultFont
    this.ww(gfx + 206, 4); // gb_DisplayFlags: PAL
    this.wb(gfx + 236, m.aga ? 0x0f : m.ecs ? 0x03 : 0x00); // gb_ChipRevBits0
    this.ww(gfx + 216, 256); this.ww(gfx + 218, 640); // gb_NormalDisplayRows, Columns
    // IntuitionBase's ViewLord (a View inside it, at 34)
    this.wl(libs.intuition + 34 + 4, cprlist);
    // the process the program runs as
    const pr = this.process = this.sysAlloc(256);
    this.wb(pr + 8, 13); // NT_PROCESS
    this.wl(pr + 10, this.sysStr('AmigaEmu'));
    this.wb(pr + 15, 2); // TS_RUN
    this.wb(pr + 16, 0xff); this.wb(pr + 17, 0xff);
    this.wl(pr + 18, 0xffff); // tc_SigAlloc: the system's 16
    this.newList(pr + 74);
    const port = pr + 92;
    this.wb(port + 8, 4); // NT_MSGPORT
    this.wb(port + 15, 8); // SIGB_DOS
    this.wl(port + 16, pr);
    this.newList(port + 20, 5);
    this.wl(exec + 276, pr); // ThisTask
    // trackdisk.device (its functions are DoIO's in JavaScript), dos.library's Resident (its
    // initialisation AmigaEmu's AmigaDOS starting from a boot block)
    this.trackdisk = this.sysAlloc(36);
    this.wb(this.trackdisk + 8, 3); // NT_DEVICE
    this.wl(this.trackdisk + 10, this.sysStr('trackdisk.device'));
    this.dosResident = this.sysAlloc(26);
    this.ww(this.dosResident, 0x4afc); // RTC_MATCHWORD
    this.wl(this.dosResident + 2, this.dosResident);
    this.wl(this.dosResident + 14, this.sysStr('dos.library'));
    this.wl(this.dosResident + 22, this.addr('dosinit'));
    // the console
    this.console = this.newHandle({ name: '*', console: true });
    this.consoleIn = this.newHandle({ name: '*', console: true, input: true });
    // the custom chips and CIAs as the system leaves them
    m.setupAsSystem(copinit);
  }

  // an 8 x 8 TextFont: characters 32-255 and one for the rest, side by side
  makeFont() {
    const n = 256 - 32 + 1;
    const modulo = (n + 1) & ~1;
    const data = this.sysAlloc(modulo * 8, 2);
    const loc = this.sysAlloc(n * 4);
    for (let i = 0; i < n; i++) {
      const c = i < n - 1 ? 32 + i : 0x7f;
      for (let row = 0; row < 8; row++) this.wb(data + row * modulo + i, FONT8[c * 8 + row]);
      this.wl(loc + i * 4, ((i * 8) << 16) | 8);
    }
    const f = this.sysAlloc(52);
    this.wb(f + 8, 12); // NT_FONT
    this.wl(f + 10, this.sysStr('topaz.font'));
    this.ww(f + 20, 8); // tf_YSize
    this.wb(f + 23, 0x42); // tf_Flags: FPF_ROMFONT | FPF_DESIGNED
    this.ww(f + 24, 8); // tf_XSize
    this.ww(f + 26, 6); // tf_Baseline
    this.ww(f + 28, 1); // tf_BoldSmear
    this.wb(f + 32, 32); // tf_LoChar
    this.wb(f + 33, 255); // tf_HiChar
    this.wl(f + 34, data); // tf_CharData
    this.ww(f + 38, modulo); // tf_Modulo
    this.wl(f + 40, loc); // tf_CharLoc
    return f;
  }

  // ---------------------------------------------------------------- loading a program
  // an AmigaDOS executable's hunks into memory as LoadSeg puts them; the hunks' addresses
  loadSeg(bytes, name) {
    let p = 0;
    const L = () => { if (p + 4 > bytes.length) throw new Error(`${name}: the hunk file ends too soon`); const v = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0; p += 4; return v; };
    if (L() !== HUNK.HEADER) throw new Error(`${name} is not an AmigaDOS program (no HUNK_HEADER at its start)`);
    for (let n = L(); n; n = L()) { p += n * 4; throw new Error(`${name} asks for resident libraries, which AmigaDOS doesn't load`); }
    L(); // table size
    const first = L(), last = L();
    const hunks = [];
    for (let i = first; i <= last; i++) {
      const v = L();
      let flags = MEMF.PUBLIC;
      const kind = v >>> 30;
      if (kind === 1) flags |= MEMF.CHIP;
      else if (kind === 2) flags |= MEMF.FAST;
      else if (kind === 3) flags |= L() & ~MEMF.CLEAR;
      hunks.push({ size: (v & 0x3fffffff) * 4, flags });
    }
    // each allocated: a size long, the next one's BPTR, the contents (cleared)
    const segs = hunks.map((h) => {
      const a = this.allocMem(h.size + 8, h.flags | MEMF.CLEAR);
      if (!a) throw new Error(`${name}: no ${h.flags & MEMF.CHIP ? 'chip ' : h.flags & MEMF.FAST ? 'fast ' : ''}memory for a hunk of ${h.size} bytes`);
      this.wl(a, h.size + 8);
      h.addr = a + 8;
      h.chip = a < this.m.chipSize;
      return a;
    });
    segs.forEach((a, i) => this.wl(a + 4, i + 1 < segs.length ? (segs[i + 1] + 4) >>> 2 : 0));
    let h = 0;
    const cur = () => { if (h >= hunks.length) throw new Error(`${name}: more hunks than its header says`); return hunks[h]; };
    while (p < bytes.length) {
      const type = L() & 0x1fffffff;
      switch (type) {
        case HUNK.CODE: case HUNK.DATA: {
          const n = (L() & 0x3fffffff) * 4;
          const hk = cur();
          if (n > hk.size) throw new Error(`${name}: hunk ${h} has ${n} bytes, more than its header's ${hk.size}`);
          this.m.writeBytes(hk.addr, bytes.subarray(p, p + n));
          p += n;
          break;
        }
        case HUNK.BSS: L(); cur(); break;
        case HUNK.RELOC32:
          for (let n = L(); n; n = L()) {
            const target = hunks[L()];
            for (let i = 0; i < n; i++) { const a = cur().addr + L(); this.wl(a, (this.rl(a) + target.addr) >>> 0); }
          }
          break;
        case HUNK.RELOC32SHORT: case HUNK.DREL32: {
          const W = () => { const v = (bytes[p] << 8) | bytes[p + 1]; p += 2; return v; };
          for (let n = W(); n; n = W()) {
            const target = hunks[W()];
            for (let i = 0; i < n; i++) { const a = cur().addr + W(); this.wl(a, (this.rl(a) + target.addr) >>> 0); }
          }
          if (p & 2) p += 2;
          break;
        }
        case HUNK.SYMBOL: for (let n = L(); n; n = L()) p += n * 4 + 4; break;
        case HUNK.DEBUG: case HUNK.NAME: p += L() * 4; break;
        case HUNK.END: h++; break;
        default: throw new Error(`${name}: hunk type $${type.toString(16).toUpperCase()} isn't one an executable has`);
      }
    }
    return { hunks: hunks.map((k) => ({ addr: k.addr, size: k.size, chip: k.chip })), segList: (segs[0] + 4) >>> 2 };
  }

  // the program started as the Shell (or Workbench) starts it
  start(bytes, { name = 'PROGRAM', args = '', workbench = false } = {}) {
    const m = this.m, cpu = m.cpu;
    const seg = this.loadSeg(bytes, name);
    // (the A1200: Kickstart 3 leaves the 68EC020's instruction cache on, and LoadSeg clears it)
    if (cpu.is020) { cpu.cacr = 1; cpu.clearCache(); }
    const pr = this.process;
    const STACK = 8192;
    const stack = this.allocMem(STACK, MEMF.PUBLIC | MEMF.CLEAR);
    const top = stack + STACK;
    this.wl(pr + 58, stack); this.wl(pr + 62, top); // tc_SPLower, tc_SPUpper
    this.wl(pr + 10, this.sysStr(name));
    this.wl(pr + 128, seg.segList); // pr_SegList
    this.wl(pr + 132, STACK); // pr_StackSize
    this.wl(pr + 144, stack >>> 2); // pr_StackBase
    // the return address, and the stack's size above it
    this.wl(top - 4, STACK);
    this.wl(top - 8, this.addr('exit'));
    cpu.d.fill(0); cpu.a.fill(0);
    if (workbench) {
      this.wl(pr + 172, 0); // pr_CLI
      this.wl(pr + 156, 0); this.wl(pr + 160, 0); // pr_CIS, pr_COS
      const msg = this.wbMsg = this.sysAlloc(48);
      const reply = this.sysAlloc(34);
      this.wb(reply + 8, 4); this.newList(reply + 20, 5);
      const arg = this.sysAlloc(8);
      this.wl(arg, this.newLock('')); this.wl(arg + 4, this.sysStr(name));
      this.wb(msg + 8, 5); // NT_MESSAGE
      this.wl(msg + 14, reply); this.ww(msg + 18, 40);
      this.wl(msg + 20, pr + 92); // sm_Process
      this.wl(msg + 24, seg.segList); this.wl(msg + 28, 1); this.wl(msg + 36, arg);
      this.addTail(pr + 92 + 20, msg);
    } else {
      const cli = this.sysAlloc(64);
      const cmd = this.sysAlloc(name.length + 2, 4);
      this.wb(cmd, name.length); for (let i = 0; i < name.length; i++) this.wb(cmd + 1 + i, name.charCodeAt(i));
      this.wl(cli + 16, cmd >>> 2); // cli_CommandName (a BSTR)
      this.wl(cli + 20, 10); // cli_FailLevel
      this.wl(cli + 28, this.consoleIn); this.wl(cli + 32, this.consoleIn); this.wl(cli + 56, this.console); this.wl(cli + 48, this.console);
      this.wl(cli + 40, -1); // cli_Interactive
      this.wl(cli + 52, STACK / 4); // cli_DefaultStack
      this.wl(cli + 60, seg.segList); // cli_Module
      this.wl(pr + 172, cli >>> 2);
      this.wl(pr + 156, this.consoleIn); this.wl(pr + 160, this.console);
      const line = args + '\n';
      const a = this.sysAlloc(line.length + 1, 2);
      this.wstr(a, line);
      cpu.d[0] = line.length;
      cpu.a[0] = a;
    }
    this.program = { name, hunks: seg.hunks, segList: seg.segList, stackTop: top - 4, workbench };
    // into the program, in user mode
    cpu.setSuper(1);
    cpu.a[7] = this.ssp;
    cpu.sr = 0x0000;
    cpu.a[7] = top - 8;
    cpu.stopped = false;
    cpu.halted = false;
    cpu.pc = seg.hunks[0].addr;
    this.snapshot = this.takeSnapshot();
    return { hunks: seg.hunks };
  }

  // ---------------------------------------------------------------- booting a disk
  // DF0:'s boot block read and called as Kickstart's strap does: null, or why it can't boot
  bootDisk() {
    const m = this.m, cpu = m.cpu;
    const adf = m.floppy.adf(0);
    if (!adf) return 'there is no disk in DF0:';
    const bb = adf.subarray(0, 1024);
    if (bb[0] !== 0x44 || bb[1] !== 0x4f || bb[2] !== 0x53) return 'the disk has no boot block (no "DOS" at its start)';
    let sum = 0;
    for (let i = 0; i < 1024; i += 4) { if (i === 4) continue; sum += ((bb[i] << 24) | (bb[i + 1] << 16) | (bb[i + 2] << 8) | bb[i + 3]) >>> 0; if (sum > 0xffffffff) sum = (sum + 1) % 0x100000000; }
    if ((~sum >>> 0) !== (((bb[4] << 24) | (bb[5] << 16) | (bb[6] << 8) | bb[7]) >>> 0)) return 'the boot block\'s checksum is wrong';
    const buf = this.allocMem(1024, MEMF.CHIP | MEMF.PUBLIC);
    m.writeBytes(buf, bb);
    // trackdisk's IOStdReq, as it was after reading the boot block
    const io = this.allocMem(56, MEMF.PUBLIC | MEMF.CLEAR);
    this.wb(io + 8, 5); // NT_MESSAGE
    this.wl(io + 20, this.trackdisk); // io_Device
    this.ww(io + 28, 2); // io_Command CMD_READ
    this.wl(io + 32, 1024); this.wl(io + 36, 1024); this.wl(io + 40, buf); // io_Actual, io_Length, io_Data
    const STACK = 8192;
    const stack = this.allocMem(STACK, MEMF.PUBLIC | MEMF.CLEAR);
    const top = stack + STACK;
    this.wl(this.process + 58, stack); this.wl(this.process + 62, top);
    this.wl(top - 4, this.addr('bootret'));
    cpu.d.fill(0); cpu.a.fill(0);
    cpu.a[1] = io;
    cpu.a[6] = this.libs.exec;
    cpu.setSuper(1);
    cpu.a[7] = this.ssp;
    cpu.sr = 0x0000;
    cpu.a[7] = top - 4;
    cpu.stopped = false;
    cpu.halted = false;
    cpu.pc = buf + 12;
    this.boot = { buf, io, stackTop: top };
    m.floppy.drives[0].motor = true;
    // (what a boot block's own program must give back before AmigaDOS starts: dosBoot checks)
    this.program = null;
    this.snapshot = this.takeSnapshot();
    m.bootCheck = null;
    return null;
  }

  // the boot block's rts: d0 0 and an initialisation in a0 to call, else the boot failed
  bootReturned() {
    const m = this.m, cpu = m.cpu;
    if (cpu.d[0] !== 0) { m.fail(`The boot block gave back ${cpu.d[0] | 0}: the disk didn't boot`); return 'jump'; }
    const init = cpu.a[0] >>> 0;
    cpu.a[7] = this.boot.stackTop - 4;
    this.wl(cpu.a[7] >>> 0, this.addr('exit'));
    cpu.jump(init);
    return 'jump';
  }

  // dos.library's initialisation: AmigaDOS on the disk in DF0:, its startup-sequence's command
  dosBoot() {
    const m = this.m;
    // the boot block's program (a boot block game, a track loader's) gave the machine back as it
    // found it: the same exit check as a program's, in m.bootCheck (null when all is back)
    m.bootCheck = this.checkExit();
    const adf = m.floppy.adf(0);
    const disk = readAdf(adf);
    m.files = new Map([...disk.files].map(([k, v]) => [k.toUpperCase(), v]));
    this.bootDrive = 0;
    m.floppy.drives[0].motor = false;
    const seq = m.files.get('S/STARTUP-SEQUENCE');
    // (no startup-sequence: AmigaDOS's shell would wait for commands, so AmigaEmu ends there)
    if (!seq) { m.print('AmigaDOS: the disk has no s/startup-sequence\n'); m.exitCheck = m.bootCheck; this.park(); m.exit(0); return 'jump'; }
    const lines = new TextDecoder('latin1').decode(seq).split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.replace(/;.*$/, '').trim();
      if (!line) continue;
      const [cmd, ...args] = line.split(/\s+/);
      const name = this.fileName(cmd);
      const bytes = m.files.get(name) ?? m.files.get('C/' + name);
      if (!bytes) continue;
      this.start(bytes, { name: name.split('/').pop(), args: args.join(' ') });
      m.program = this.program;
      return 'jump';
    }
    m.fail('The startup-sequence names no program on the disk');
    return 'jump';
  }

  // ---------------------------------------------------------------- the exit check
  takeSnapshot() {
    const m = this.m, a = m.agnus, cpu = m.cpu;
    const exec = this.libs.exec, gfx = this.libs.graphics;
    const vectors = [];
    for (let n = 1; n <= 6; n++) vectors.push(this.rl((cpu.vbr + (24 + n) * 4) >>> 0));
    return {
      dmacon: a.dmacon & 0x7ff, intena: a.intena & 0x7fff, adkcon: a.adkcon & 0x7fff, vbr: cpu.vbr, vectors,
      aga: m.aga ? { FMODE: a.fmode, BPLCON3: m.denise.bplcon3, BPLCON4: m.denise.bplcon4 } : null,
      cop1lc: this.rl(gfx + 38), view: this.rl(gfx + 34),
      cia: { 'CIA-A CRA': m.ciaA.cra, 'CIA-A CRB': m.ciaA.crb, 'CIA-A ICR mask': m.ciaA.mask, 'CIA-B CRA': m.ciaB.cra, 'CIA-B CRB': m.ciaB.crb, 'CIA-B ICR mask': m.ciaB.mask },
      idNest: this.rb(exec + 294), tdNest: this.rb(exec + 295),
      opens: Object.fromEntries(Object.entries(this.libs).map(([k, b]) => [k, this.rw(b + 32)])),
    };
  }

  checkExit() {
    const was = this.snapshot;
    if (!was) return null;
    const m = this.m, a = m.agnus, cpu = m.cpu;
    const exec = this.libs.exec, gfx = this.libs.graphics;
    const d = [];
    const h = (v, n = 4) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
    if ((a.dmacon & 0x7ff) !== was.dmacon) d.push(`DMACON ${h(a.dmacon & 0x7ff)}, was ${h(was.dmacon)}`);
    if ((a.intena & 0x7fff) !== was.intena) d.push(`INTENA ${h(a.intena & 0x7fff)}, was ${h(was.intena)}`);
    if ((a.adkcon & 0x7fff) !== was.adkcon) d.push(`ADKCON ${h(a.adkcon & 0x7fff)}, was ${h(was.adkcon)}`);
    if (cpu.vbr !== was.vbr) d.push(`VBR ${h(cpu.vbr, 8)}, was ${h(was.vbr, 8)}`);
    // (the A1200: the AGA registers a program changed, put back)
    if (was.aga) {
      const now = { FMODE: a.fmode, BPLCON3: m.denise.bplcon3, BPLCON4: m.denise.bplcon4 };
      for (const k of Object.keys(was.aga)) if (now[k] !== was.aga[k]) d.push(`${k} ${h(now[k])}, was ${h(was.aga[k])}`);
    }
    for (let n = 1; n <= 6; n++) {
      const v = this.rl((cpu.vbr + (24 + n) * 4) >>> 0);
      if (v !== was.vectors[n - 1]) d.push(`the level ${n} interrupt vector ${h(v, 8)}, was ${h(was.vectors[n - 1], 8)}`);
    }
    const copinit = this.rl(gfx + 38);
    if (a.cop1lc !== copinit) d.push(`COP1LC ${h(a.cop1lc, 8)}, not gb_copinit (${h(copinit, 8)})`);
    else if ((a.dmacon & 0x280) !== 0x280) d.push('the copper not running');
    else if (a.cop.state === 4) d.push('the copper stopped (a register it may not write)');
    const now = this.takeSnapshot();
    for (const k of Object.keys(was.cia)) if (now.cia[k] !== was.cia[k]) d.push(`${k} ${h(now.cia[k], 2)}, was ${h(was.cia[k], 2)}`);
    if (this.rl(gfx + 34) !== was.view) d.push(`gb_ActiView ${h(this.rl(gfx + 34), 8)}: LoadView wasn't given back the view (${h(was.view, 8)})`);
    const id = (this.rb(exec + 294) << 24) >> 24, td = (this.rb(exec + 295) << 24) >> 24;
    const wasId = (was.idNest << 24) >> 24, wasTd = (was.tdNest << 24) >> 24;
    if (id !== wasId) d.push(`Disable and Enable not in step (IDNestCnt ${id}, was ${wasId})`);
    // (a Workbench program replies to WBStartup under Forbid and ends so: Workbench's way)
    if (td !== wasTd && !(this.program && this.program.workbench && this.wbReplied && td === wasTd + 1)) d.push(`Forbid and Permit not in step (TDNestCnt ${td}, was ${wasTd})`);
    if (this.blitterOwned) d.push(`OwnBlitter without DisownBlitter (${this.blitterOwned})`);
    for (const [k, b] of Object.entries(this.libs)) {
      const n = this.rw(b + 32);
      if (n !== was.opens[k]) d.push(`${LIBS[k].name} opened ${n - was.opens[k]} time${Math.abs(n - was.opens[k]) === 1 ? '' : 's'} more than closed`);
    }
    if (this.program && this.program.workbench && !this.wbReplied) d.push('the WBStartup message not replied to');
    if (this.program && (cpu.a[7] >>> 0) !== this.program.stackTop) d.push(`the stack pointer ${h(cpu.a[7], 8)}, was ${h(this.program.stackTop, 8)}`);
    if (cpu.s) d.push('the CPU left in supervisor mode');
    return d.length ? d.join('; ') : null;
  }

  // ---------------------------------------------------------------- calls from the ROM
  native(op) {
    const hi = op >> 8, n = op & 0xff;
    switch (hi) {
      case 0x71:
        if (n === 0x01) return this.programExit();
        if (n === 0x02) return this.bootReturned();
        if (n === 0x03) return this.dosBoot();
        if (n > 0x10 && n <= 0x17) return this.interrupt(n - 0x10);
        return false;
      case 0x73: return this.crash(n);
      case 0x75: return this.call('exec', n);
      case 0x77: return this.call('graphics', n);
      case 0x79: return this.call('dos', n);
      case 0x7b: return this.call('intuition', n);
    }
    return false;
  }

  programExit() {
    const m = this.m, cpu = m.cpu;
    for (const [, f] of this.handles) this.commit(f);
    const code = cpu.d[0] | 0;
    m.exitCheck = this.checkExit();
    m.exitCode = code;
    this.park();
    m.exit(code);
    return 'jump';
  }

  // the CPU left waiting in the ROM, the system's interrupts on
  park() {
    const cpu = this.m.cpu;
    cpu.setSuper(1);
    cpu.a[7] = this.ssp;
    cpu.sr = 0x2000;
    cpu.jump(this.addr('idle'));
  }

  crash(v) {
    const m = this.m, cpu = m.cpu, sp = cpu.a[7] >>> 0;
    const group0 = v === 2 || v === 3;
    // (the 68000's group 0 frame has the PC at 10 and the address at 2; the 68020's format $A
    // frame the PC at 2 and the address at 16)
    const f20 = !!cpu.is020;
    const pc = this.rl(sp + (group0 && !f20 ? 10 : 2));
    const what = BOMBS[v] || (v >= 32 && v < 48 ? `TRAP #${v - 32}` : `exception ${v}`);
    const extra = group0 ? ` (address $${this.rl(sp + (f20 ? 16 : 2)).toString(16).toUpperCase().padStart(6, '0')})` : '';
    m.fail(`${what} at $${pc.toString(16).toUpperCase().padStart(6, '0')}${extra}`, pc);
    return 'jump';
  }

  // the system's interrupt handlers: what was asked cleared, the keyboard answered
  interrupt(level) {
    const m = this.m;
    const req = m.agnus.intreq & m.agnus.intena;
    switch (level) {
      case 1: m.customWriteNow(0x09c, req & 7); break;
      case 2: {
        const icr = m.ciaA.read(13, m.cpu.cycles);
        if (icr & 8) {
          // the handshake: KDAT low for 85 us, as the system's handler holds it
          const t = Math.ceil(85 * m.hz / 1e6) + 20;
          m.ciaA.write(14, m.ciaA.cra | 0x40, m.cpu.cycles);
          m.cpu.cycles += t;
          m.ciaA.write(14, m.ciaA.cra & ~0x40, m.cpu.cycles);
        }
        m.customWriteNow(0x09c, 0x0008);
        break;
      }
      case 3:
        if (req & 0x20) {
          this.vblanks++;
          // the motor stopped once its time is up, the system's tasks running (no Forbid)
          if (this.motorOff && m.agnus.frame >= this.motorOff && (this.rb(this.libs.exec + 295) & 0x80)) {
            this.motorOff = 0;
            m.ciaB.prb |= 0x80;
          }
        }
        m.customWriteNow(0x09c, req & 0x70);
        break;
      case 4: m.customWriteNow(0x09c, req & 0x780); break;
      case 5: m.customWriteNow(0x09c, req & 0x1800); break;
      case 6: m.ciaB.read(13, m.cpu.cycles); m.customWriteNow(0x09c, 0x2000); break;
    }
    return 'next';
  }

  call(lib, i) {
    const name = NAMES[lib][i];
    const need = NEEDS[lib] && NEEDS[lib][i];
    if (!name || (need && this.version < need)) {
      const what = `${LIBS[lib].name} ${name || 'function'} (offset -${i * 6})`;
      this.m.fail(need ? `${what} needs version ${need}; this is ${this.version}` : `${what} isn't one AmigaEmu does`, this.rl(this.m.cpu.a[7] >>> 0));
      return 'jump';
    }
    if (lib === 'dos' && this.strictDos && DOS_SYSTEM.has(name)) {
      const why = this.systemStopped();
      if (why) {
        this.m.fail(`dos.library ${name} called with the system stopped: ${why}`, this.rl(this.m.cpu.a[7] >>> 0));
        return 'jump';
      }
    }
    const r = this[`${lib}_${name}`](this.m.cpu);
    return r === 'jump' ? 'jump' : 'next';
  }

  // (strictDos) what a dos call needs of the system that isn't there, or null
  systemStopped() {
    const m = this.m, a = m.agnus, cpu = m.cpu, was = this.snapshot;
    const exec = this.libs.exec;
    const d = [];
    const h = (v) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(4, '0');
    if (cpu.s) d.push("in the supervisor's mode");
    if ((cpu.sr >> 8) & 7) d.push(`interrupts held off (SR level ${(cpu.sr >> 8) & 7})`);
    if (!(this.rb(exec + 294) & 0x80)) d.push('interrupts disabled (Disable)');
    if (!(this.rb(exec + 295) & 0x80)) d.push('multitasking stopped (Forbid)');
    if (was) {
      for (let n = 1; n <= 6; n++) if (this.rl((cpu.vbr + (24 + n) * 4) >>> 0) !== was.vectors[n - 1]) d.push(`the level ${n} vector not the system's`);
      const ints = was.intena & ~a.intena & 0x7fff;
      if (ints) d.push(`the system's interrupts off (INTENA ${h(ints)})`);
      const dma = was.dmacon & ~a.dmacon & 0x0250;
      if (dma) d.push(`the system's DMA for the disk and blitter off (DMACON ${h(dma)})`);
    }
    if (this.blitterOwned && this.version < 36) d.push("the blitter owned (Kickstart 1.3's disk routines need it)");
    return d.length ? d.join(', ') : null;
  }

  // a read or write of the floppy: its motor on, and stopped 2 seconds after the last
  disk(f) {
    if (!f || f.console || f.nil || !f.floppy) return;
    this.m.ciaB.prb &= ~0x80;
    this.motorOff = this.m.agnus.frame + MOTOR_FRAMES;
  }

  // a function that waits: true when done; else the CPU comes back to it (the time skipped on)
  waitFor(done) {
    const cpu = this.m.cpu;
    if (done) { this.wait = null; return true; }
    if (cpu.runUntil > cpu.cycles) cpu.cycles = cpu.runUntil;
    cpu.jump(cpu.instPc);
    return false;
  }

  // ---------------------------------------------------------------- exec
  exec_Supervisor(cpu) {
    const sp = cpu.a[7] >>> 0;
    const ret = this.rl(sp);
    cpu.a[7] = sp + 4;
    const sr = cpu.sr;
    cpu.setSuper(1);
    // (the 68020's frame has its format word: format 0, the privilege violation's vector)
    if (cpu.is020) { cpu.a[7] -= 2; this.ww(cpu.a[7] >>> 0, 0x0020); }
    cpu.a[7] -= 4; this.wl(cpu.a[7] >>> 0, ret);
    cpu.a[7] -= 2; this.ww(cpu.a[7] >>> 0, sr);
    cpu.jump(cpu.a[5] >>> 0);
    return 'jump';
  }

  exec_Disable() {
    const e = this.libs.exec;
    this.m.customWriteNow(0x09a, 0x4000);
    this.wb(e + 294, this.rb(e + 294) + 1);
  }

  exec_Enable() {
    const e = this.libs.exec;
    const n = (this.rb(e + 294) - 1) & 0xff;
    this.wb(e + 294, n);
    if (n & 0x80) this.m.customWriteNow(0x09a, 0xc000);
  }

  exec_Forbid() { const e = this.libs.exec; this.wb(e + 295, this.rb(e + 295) + 1); }
  exec_Permit() { const e = this.libs.exec; this.wb(e + 295, this.rb(e + 295) - 1); }

  // the caller's stack becomes the supervisor's; the old supervisor stack in d0 (0 if already)
  exec_SuperState(cpu) {
    if (cpu.s) { cpu.d[0] = 0; return; }
    const old = cpu.ssp >>> 0;
    cpu.ssp = cpu.a[7] >>> 0;
    cpu.setSuper(1);
    cpu.d[0] = old;
  }

  exec_UserState(cpu) {
    if (!cpu.s) return;
    const sp = cpu.a[7] >>> 0;
    cpu.setSuper(0);
    cpu.a[7] = sp;
    cpu.ssp = cpu.d[0] >>> 0;
  }

  exec_FindResident(cpu) { cpu.d[0] = this.str(cpu.a[1] >>> 0) === 'dos.library' ? this.dosResident : 0; }

  exec_OpenDevice(cpu) {
    const io = cpu.a[1] >>> 0;
    if (this.str(cpu.a[0] >>> 0) !== 'trackdisk.device' || (cpu.d[0] | 0) !== 0) { this.wb(io + 31, -1 & 0xff); cpu.d[0] = -1; return; }
    this.wl(io + 20, this.trackdisk);
    this.wl(io + 24, 0);
    this.wb(io + 31, 0);
    cpu.d[0] = 0;
  }

  exec_CloseDevice() {}

  // trackdisk's commands on DF0:'s disk, done at once: CMD_READ, CMD_WRITE, TD_FORMAT (bytes at
  // io_Offset), TD_MOTOR, CMD_UPDATE, CMD_CLEAR, TD_SEEK, TD_CHANGENUM, TD_CHANGESTATE,
  // TD_PROTSTATUS, TD_GETNUMTRACKS
  exec_DoIO(cpu) {
    const io = cpu.a[1] >>> 0;
    const m = this.m, d = m.floppy.drives[0];
    const cmd = this.rw(io + 28), len = this.rl(io + 36), data = this.rl(io + 40), off = this.rl(io + 44);
    let err = 0, actual = 0;
    if (this.rl(io + 20) !== this.trackdisk) err = -1;
    else if (cmd === 2 || cmd === 3 || cmd === 11) {
      const adf = m.floppy.adf(0);
      if (!adf) err = 29; // TDERR_DiskChanged
      else if (off + len > adf.length || (off | len) & 511) err = 21; // TDERR_SeekError (near enough)
      else if (cmd === 2) { m.writeBytes(data, adf.subarray(off, off + len)); actual = len; }
      else if (d.writeProtected) err = 28; // TDERR_WriteProt
      else { for (let i = 0; i < len; i++) adf[off + i] = this.rb(data + i); d.tracks = []; actual = len; }
      d.motor = true;
    } else if (cmd === 9) { actual = d.motor ? 1 : 0; d.motor = len !== 0; }
    else if (cmd === 13) actual = 1;
    else if (cmd === 14) actual = d.adf ? 0 : 1;
    else if (cmd === 15) actual = d.writeProtected ? 1 : 0;
    else if (cmd === 18) actual = 160;
    else if (cmd !== 4 && cmd !== 5 && cmd !== 10) err = -3; // IOERR_NOCMD
    this.wb(io + 31, err & 0xff);
    this.wl(io + 32, actual);
    cpu.d[0] = err;
  }

  exec_SendIO(cpu) { this.exec_DoIO(cpu); }
  exec_WaitIO(cpu) { cpu.d[0] = (this.rb((cpu.a[1] >>> 0) + 31) << 24) >> 24; }

  exec_AllocMem(cpu) { cpu.d[0] = this.allocMem(cpu.d[0] >>> 0, cpu.d[1] >>> 0); }
  exec_FreeMem(cpu) { this.freeMem(cpu.a[1] >>> 0, cpu.d[0] >>> 0); }
  exec_AvailMem(cpu) { cpu.d[0] = this.availMem(cpu.d[1] >>> 0); }
  exec_AllocVec(cpu) {
    const a = this.allocMem((cpu.d[0] >>> 0) + 4, cpu.d[1] >>> 0);
    if (a) this.wl(a, (cpu.d[0] >>> 0) + 4);
    cpu.d[0] = a ? a + 4 : 0;
  }
  exec_FreeVec(cpu) { const a = cpu.a[1] >>> 0; if (a) this.freeMem(a - 4, this.rl(a - 4)); }

  exec_FindTask(cpu) {
    const n = cpu.a[1] >>> 0;
    cpu.d[0] = !n || this.str(n) === this.str(this.rl(this.process + 10)) ? this.process : 0;
  }

  exec_SetTaskPri(cpu) { const t = cpu.a[1] >>> 0, pri = cpu.d[0] & 0xff; cpu.d[0] = (this.rb(t + 9) << 24) >> 24; this.wb(t + 9, pri); }
  exec_SetSignal(cpu) { cpu.d[0] = 0; }

  exec_GetMsg(cpu) { cpu.d[0] = this.remHead((cpu.a[0] >>> 0) + 20); }

  exec_ReplyMsg(cpu) {
    const msg = cpu.a[1] >>> 0;
    if (msg && msg === this.wbMsg) this.wbReplied = true;
    if (msg) this.wb(msg + 8, 7); // NT_REPLYMSG
  }

  exec_WaitPort(cpu) {
    const list = (cpu.a[0] >>> 0) + 20;
    const head = this.rl(list);
    if (!this.waitFor(this.rl(head) !== 0)) return 'jump';
    cpu.d[0] = head;
  }

  openLib(name, version) {
    for (const [k, l] of Object.entries(LIBS)) {
      if (l.name !== name) continue;
      if (version > this.version) return 0;
      const b = this.libs[k];
      this.ww(b + 32, this.rw(b + 32) + 1);
      return b;
    }
    return 0;
  }

  exec_OldOpenLibrary(cpu) { cpu.d[0] = this.openLib(this.str(cpu.a[1] >>> 0), 0); }
  exec_OpenLibrary(cpu) { cpu.d[0] = this.openLib(this.str(cpu.a[1] >>> 0), cpu.d[0] >>> 0); }
  exec_CloseLibrary(cpu) {
    const b = cpu.a[1] >>> 0;
    if (b && Object.values(this.libs).includes(b)) { const n = this.rw(b + 32); if (n) this.ww(b + 32, n - 1); }
  }

  // the 68EC020's instruction cache emptied (nothing to do on a 68000)
  exec_CacheClearU(cpu) { if (cpu.clearCache) cpu.clearCache(); }
  exec_CacheClearE(cpu) { if (cpu.clearCache) cpu.clearCache(); }
  // CACRF_EnableI (bit 0), CACRF_FreezeI (1), CACRF_ClearI (3): the old EnableI and FreezeI back
  exec_CacheControl(cpu) {
    const old = cpu.cacr & 3;
    const bits = cpu.d[0] >>> 0, mask = cpu.d[1] >>> 0;
    if (cpu.is020) {
      cpu.cacr = ((cpu.cacr & ~mask) | (bits & mask)) & 3;
      if (mask & bits & 8) cpu.clearCache();
    } else if (mask & 1) cpu.cacr = (cpu.cacr & ~1) | (bits & 1);
    cpu.d[0] = old;
  }

  // ---------------------------------------------------------------- graphics
  graphics_LoadView(cpu) {
    const v = cpu.a[1] >>> 0;
    this.wl(this.libs.graphics + 34, v);
    let list = this.nullList;
    if (v) { const cpr = this.rl(v + 4); list = cpr ? this.rl(cpr + 4) : this.nullList; }
    this.m.customWriteNow(0x080, list >>> 16);
    this.m.customWriteNow(0x082, list & 0xffff);
  }

  graphics_WaitBlit() {
    const b = this.m.blitter;
    if (!this.waitFor(!b || !b.busy)) return 'jump';
  }

  graphics_WaitTOF() {
    if (!this.wait) this.wait = { kind: 'tof', until: this.m.agnus.frame + 1 };
    if (!this.waitFor(this.m.agnus.frame >= this.wait.until)) return 'jump';
  }

  graphics_OwnBlitter() { this.blitterOwned++; }
  graphics_DisownBlitter() { if (this.blitterOwned) this.blitterOwned--; }

  // ---------------------------------------------------------------- intuition
  intuition_RethinkDisplay() {
    this.wl(this.libs.graphics + 34, this.view);
    this.m.customWriteNow(0x080, this.copinit >>> 16);
    this.m.customWriteNow(0x082, this.copinit & 0xffff);
  }

  intuition_RemakeDisplay() { this.intuition_RethinkDisplay(); }

  // ---------------------------------------------------------------- dos
  // a name as the files Map has it: upper case, the device left out, / between folders
  fileName(name) {
    let n = name.toUpperCase();
    const c = n.lastIndexOf(':');
    if (c >= 0) n = n.slice(c + 1);
    return n.split('/').filter((p) => p).join('/');
  }

  newHandle(f) {
    const a = this.handleMem(48);
    const b = a >>> 2;
    if (f.console) this.wl(a + 4, this.process ? this.process + 92 : 1); // fh_Port: interactive
    this.handles.set(b, f);
    return b;
  }

  handleMem(size) {
    const a = this.mem ? this.allocMem(size, MEMF.PUBLIC | MEMF.CLEAR) : 0;
    return a || this.sysAlloc(size);
  }

  newLock(name) {
    const a = this.handleMem(24);
    this.locks.set(a >>> 2, { name, addr: a });
    return a >>> 2;
  }

  setErr(e) { this.ioErr = e; if (this.process) this.wl(this.process + 148, e); }

  commit(f) {
    if (!f.dirty) return;
    this.m.files.set(f.name, f.data.slice(0, f.size));
    f.dirty = false;
    this.onDisk((adf) => writeAdfFile(adf, f.name, f.data.slice(0, f.size)), f);
    if (this.m.onFileWrite) this.m.onFileWrite(f.name);
  }

  // a change to the files made on the disk AmigaDOS booted from too (its tracks made again)
  onDisk(change, f) {
    if (this.bootDrive === null || !f.floppy) return;
    const d = this.m.floppy.drives[this.bootDrive];
    if (!d || !d.adf || d.writeProtected) return;
    d.flush();
    try { change(d.adf); } catch (e) { this.m.print(`\nAmigaEmu: ${e.message}\n`); }
    d.tracks = [];
  }

  dos_Open(cpu) {
    const raw = this.str(cpu.d[1] >>> 0);
    const mode = cpu.d[2] | 0;
    if (raw === '*' || /^(CON|RAW):/i.test(raw)) { cpu.d[0] = this.newHandle({ name: '*', console: true }); return; }
    if (/^NIL:/i.test(raw)) { cpu.d[0] = this.newHandle({ name: 'NIL:', nil: true }); return; }
    const n = this.fileName(raw);
    const files = this.m.files;
    const floppy = onFloppy(raw);
    this.disk({ floppy });
    let data = files.get(n);
    if (mode === 1006 || (mode === 1004 && !data)) {
      data = new Uint8Array(0);
      files.set(n, data);
      if (this.m.onFileWrite) this.m.onFileWrite(n);
      cpu.d[0] = this.newHandle({ name: n, data: new Uint8Array(1024), size: 0, pos: 0, write: true, dirty: true, floppy });
      return;
    }
    if (!data) { this.setErr(ERR.OBJECT_NOT_FOUND); cpu.d[0] = 0; return; }
    cpu.d[0] = this.newHandle({ name: n, data: data.slice(), size: data.length, pos: 0, write: mode === 1004, dirty: false, floppy });
  }

  dos_Close(cpu) {
    const b = cpu.d[1] >>> 0;
    const f = this.handles.get(b);
    cpu.d[0] = -1;
    if (!f || b === this.console || b === this.consoleIn) return;
    this.disk(f);
    this.commit(f);
    this.handles.delete(b);
    this.freeMem(b << 2, 48);
  }

  dos_Read(cpu) {
    const f = this.handles.get(cpu.d[1] >>> 0);
    const buf = cpu.d[2] >>> 0, len = cpu.d[3] | 0;
    if (!f) { cpu.d[0] = -1; return; }
    if (f.console || f.nil) { cpu.d[0] = 0; return; }
    this.disk(f);
    const n = Math.max(0, Math.min(len, f.size - f.pos));
    this.m.writeBytes(buf, f.data.subarray(f.pos, f.pos + n));
    f.pos += n;
    cpu.d[0] = n;
  }

  dos_Write(cpu) {
    const f = this.handles.get(cpu.d[1] >>> 0);
    const buf = cpu.d[2] >>> 0, len = cpu.d[3] | 0;
    if (!f || len < 0) { cpu.d[0] = -1; return; }
    if (f.nil) { cpu.d[0] = len; return; }
    if (f.console) {
      let s = '';
      for (let i = 0; i < len; i++) s += String.fromCharCode(this.rb(buf + i));
      this.m.print(s);
      cpu.d[0] = len;
      return;
    }
    if (!f.write) { this.setErr(ERR.OBJECT_IN_USE); cpu.d[0] = -1; return; }
    this.disk(f);
    if (f.pos + len > f.data.length) {
      const bigger = new Uint8Array(Math.max(f.data.length * 2, f.pos + len));
      bigger.set(f.data.subarray(0, f.size));
      f.data = bigger;
    }
    for (let i = 0; i < len; i++) f.data[f.pos + i] = this.rb(buf + i);
    f.pos += len;
    f.size = Math.max(f.size, f.pos);
    f.dirty = true;
    cpu.d[0] = len;
  }

  dos_Input(cpu) { cpu.d[0] = this.rl(this.process + 156); }
  dos_Output(cpu) { cpu.d[0] = this.rl(this.process + 160); }

  dos_Seek(cpu) {
    const f = this.handles.get(cpu.d[1] >>> 0);
    const off = cpu.d[2] | 0, mode = cpu.d[3] | 0;
    if (!f || f.console || f.nil) { this.setErr(ERR.SEEK_ERROR); cpu.d[0] = -1; return; }
    const to = mode === -1 ? off : mode === 0 ? f.pos + off : f.size + off;
    if (to < 0 || to > f.size) { this.setErr(ERR.SEEK_ERROR); cpu.d[0] = -1; return; }
    cpu.d[0] = f.pos;
    f.pos = to;
  }

  dos_DeleteFile(cpu) {
    const raw = this.str(cpu.d[1] >>> 0);
    const n = this.fileName(raw);
    this.disk({ floppy: onFloppy(raw) });
    if (!this.m.files.has(n)) { this.setErr(ERR.OBJECT_NOT_FOUND); cpu.d[0] = 0; return; }
    this.m.files.delete(n);
    this.onDisk((adf) => deleteAdfFile(adf, n), { floppy: onFloppy(raw) });
    if (this.m.onFileWrite) this.m.onFileWrite(n);
    cpu.d[0] = -1;
  }

  dos_Lock(cpu) {
    const raw = this.str(cpu.d[1] >>> 0);
    const n = this.fileName(raw);
    this.disk({ floppy: onFloppy(raw) });
    const files = this.m.files;
    const there = n === '' || files.has(n) || [...files.keys()].some((k) => k.startsWith(n + '/'));
    if (!there) { this.setErr(ERR.OBJECT_NOT_FOUND); cpu.d[0] = 0; return; }
    cpu.d[0] = this.newLock(n);
  }

  dos_UnLock(cpu) {
    const b = cpu.d[1] >>> 0;
    const l = this.locks.get(b);
    if (!l) return;
    this.locks.delete(b);
    this.freeMem(l.addr, 24);
  }

  dos_CurrentDir(cpu) { cpu.d[0] = this.rl(this.process + 152); this.wl(this.process + 152, cpu.d[1] >>> 0); }
  dos_IoErr(cpu) { cpu.d[0] = this.ioErr; }

  dos_Delay(cpu) {
    const m = this.m;
    if (!this.wait) this.wait = { kind: 'delay', until: m.cpu.cycles + Math.max(0, cpu.d[1] | 0) * m.hz / 50 };
    if (!this.waitFor(m.cpu.cycles >= this.wait.until)) return 'jump';
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      program: this.program, snapshot: this.snapshot, handles: [...this.handles].map(([k, f]) => [k, { ...f, data: f.data ? f.data.slice() : null }]),
      locks: [...this.locks], ioErr: this.ioErr, wait: this.wait, blitterOwned: this.blitterOwned, wbMsg: this.wbMsg, wbReplied: this.wbReplied,
      vblanks: this.vblanks, motorOff: this.motorOff, bootDrive: this.bootDrive, boot: this.boot, trackdisk: this.trackdisk, dosResident: this.dosResident, mem: this.mem.map((p) => ({ ...p, free: p.free.map((b) => ({ ...b })) })), sysTop: this.sysTop, libs: { ...this.libs },
      ssp: this.ssp, copinit: this.copinit, nullList: this.nullList, view: this.view, process: this.process, console: this.console, consoleIn: this.consoleIn,
    };
  }

  loadState(s) {
    Object.assign(this, s);
    this.handles = new Map(s.handles.map(([k, f]) => [k, { ...f, data: f.data ? f.data.slice() : null }]));
    this.locks = new Map(s.locks);
    this.mem = s.mem.map((p) => ({ ...p, free: p.free.map((b) => ({ ...b })) }));
  }
}
