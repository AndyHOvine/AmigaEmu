// The floppy drives and disks: .adf images with the OFS (adf.js: made, read back, written in
// place, the boot block's checksum), MFM tracks (floppy.js: made from an .adf and read back),
// the drives' lines on the CIAs (select, motor, step, side, /TK0, /WPRO, /CHNG, /RDY, the index
// on CIA-B's FLAG), Paula's disk DMA (a read with and without WORDSYNC, its length, DSKBLK and
// DSKSYN, DSKBYTR; a write read back into the .adf), a save state with a disk in; then disks
// booted: by AmigaEmu's own strap and AmigaDOS (a boot block that gives back dos.library's
// initialisation, the startup-sequence's program, a file it writes found on the disk), and by
// AROS's Kickstart (web/roms/aros-rom.bin and aros-ext.bin, when there) on the A500, A600 and
// A1200. GPL v2 or later, see LICENSE.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Amiga } from '../../web/js/emu/amiga.js';
import { encodeTrack, decodeTrack, TRACK_WORDS, ADF_SIZE } from '../../web/js/emu/floppy.js';
import { makeAdf, readAdf, writeAdfFile, deleteAdfFile, bootChecksum, makeBootBlock, nameHash } from '../../web/js/emu/adf.js';
import { program, tidy } from './asm.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 4) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
const bytes = (n, f) => Uint8Array.from({ length: n }, (_, i) => f(i) & 0xff);

// ---------------------------------------------------------------- .adf and the OFS
{
  check('the boot block: Install\'s, checksum $C0200F19', bootChecksum(makeBootBlock()) === 0xc0200f19, hex(bootChecksum(makeBootBlock()), 8));
  check('a name\'s hash', nameHash('s') === (((1 * 13 + 83) & 0x7ff) % 72) && nameHash('Startup-Sequence') === nameHash('STARTUP-SEQUENCE'));
  const big = bytes(100000, (i) => i * 7 + (i >> 8));
  const { adf, placed } = makeAdf({ files: { Game: bytes(3000, (i) => i), 's/startup-sequence': new TextEncoder().encode('Game\n'), 'data/levels/BIG': big }, label: 'My Game' });
  const r = readAdf(adf);
  check('an .adf is 880K', adf.length === ADF_SIZE);
  check('read back: label, bootable, files, folders, no problems', r.label === 'My Game' && r.bootable && r.dos === 0 && r.problems.length === 0 && same(r.files.get('Game'), bytes(3000, (i) => i)) && same(r.files.get('data/levels/BIG'), big) && r.folders.includes('data/levels'), JSON.stringify(r.problems));
  check('a file of 205 data blocks: two extension blocks', placed.get('data/levels/BIG').blocks.length === 205);
  check('the blocks used: root, bitmap, 3 headers, 2 extensions, 3 folders, 7 + 1 + 205 data', r.free === 1758 - (2 + 3 + 2 + 3 + 213), `${r.free}`);
  check('a file\'s data blocks in one run after the root', placed.get('Game').blocks.every((b, i) => b === placed.get('Game').blocks[0] + i) && placed.get('Game').header > 881);
  // in place
  writeAdfFile(adf, 'Game', bytes(600, () => 9));
  writeAdfFile(adf, 'data/NEW', bytes(5, (i) => i + 1));
  let r2 = readAdf(adf);
  check('a file written over in place, another added', r2.problems.length === 0 && same(r2.files.get('Game'), bytes(600, () => 9)) && same(r2.files.get('data/NEW'), [1, 2, 3, 4, 5]) && r2.free === r.free + 7 - 2 - 2, `${r2.free} ${JSON.stringify(r2.problems)}`);
  check('a file taken off', deleteAdfFile(adf, 'data/levels/BIG') && !readAdf(adf).files.has('data/levels/BIG') && readAdf(adf).free === r2.free + 208 && !deleteAdfFile(adf, 'nothing'));
  const res = makeAdf({ files: { A: bytes(10, (i) => i) }, reserve: [2, 40] });
  check('reserved blocks kept out of the file system', readAdf(res.adf).free === 1758 - 40 - 2 - 2 && res.placed.get('A').blocks[0] > 881);
  let threw = false;
  try { makeAdf({ files: { X: new Uint8Array(901120) } }); } catch (e) { threw = /880K/.test(e.message); }
  check('too much for a disk', threw);
}

// ---------------------------------------------------------------- MFM tracks
{
  const { adf } = makeAdf({ files: { F: bytes(20000, (i) => i * 13) } });
  const t = encodeTrack(adf, 81);
  check('a track is 6,250 words', t.length === TRACK_WORDS);
  check('11 sectors from the index: $AAAA $AAAA $4489 $4489 each ($2AAA after a 1 bit)', [0, 1, 10].every((s) => (t[s * 544] & 0x7fff) === 0x2aaa && t[s * 544 + 1] === 0xaaaa && t[s * 544 + 2] === 0x4489 && t[s * 544 + 3] === 0x4489), hex(t[0]) + hex(t[2]));
  // no two 1 bits together, no more than three 0s (MFM), outside the sync words
  let ok = true;
  for (let i = 0; i < t.length && ok; i++) {
    if (t[i] === 0x4489) continue;
    const v = (t[i] << 16) | (i + 1 < t.length && t[i + 1] !== 0x4489 ? t[i + 1] : 0xaaaa);
    if ((v & (v >>> 1)) & 0x7fffffff) ok = false;
  }
  check('MFM: never two 1 bits together', ok);
  const back = decodeTrack(t);
  check('decoded: the 11 sectors, checksums right, the bytes the same', back.length === 11 && back.every((s) => s.ok && s.track === 81 && same(s.data, adf.subarray((81 * 11 + s.sector) * 512, (81 * 11 + s.sector) * 512 + 512))));
  const bad = t.slice();
  bad[544 * 3 + 100] ^= 0x0400;
  check('a changed bit: that sector\'s checksum wrong', decodeTrack(bad).filter((s) => !s.ok).map((s) => s.sector).join() === '3');
  // the info long: sectors to the gap
  const rot = new Uint16Array(t.length);
  for (let i = 0; i < t.length; i++) rot[i] = t[(i + 3000) % t.length];
  check('read from any place in its turn', decodeTrack(rot).length === 11 && decodeTrack(rot).every((s) => s.ok));
}

// ---------------------------------------------------------------- the drives on the CIAs
{
  const m = new Amiga();
  const { adf } = makeAdf({ files: { F: bytes(3000, (i) => i) } });
  m.insertDisk(adf);
  const prb = (v) => m.poke(0xbfd100, v);
  const pra = () => m.peek(0xbfe001);
  prb(0xff);
  m.poke(0xbfd300, 0xff); // DDRB: all outputs (after PRB, as Kickstart does: else a step)
  check('nothing selected: the lines high', (pra() & 0x3c) === 0x3c, hex(pra(), 2));
  prb(0x7f); prb(0x77); // MTR low, then SEL0 low: the motor latched on
  check('DF0: selected, the motor on', m.floppy.drives[0].sel && m.floppy.drives[0].motor);
  check('/RDY and /TK0 low, /WPRO high, /CHNG low (not stepped yet)', (pra() & 0x3c) === 0x08, hex(pra() & 0x3c, 2));
  // step in 3 (DIR low), then out 1
  for (let i = 0; i < 3; i++) { prb(0x74); prb(0x75); }
  check('three steps in: cylinder 3, /TK0 high, /CHNG high', m.floppy.drives[0].cyl === 3 && (pra() & 0x14) === 0x14, `${m.floppy.drives[0].cyl} ${hex(pra(), 2)}`);
  prb(0x76); prb(0x77);
  check('a step out: cylinder 2', m.floppy.drives[0].cyl === 2);
  for (let i = 0; i < 5; i++) { prb(0x76); prb(0x77); }
  check('no further out than 0', m.floppy.drives[0].cyl === 0 && !(pra() & 0x10));
  prb(0xff); prb(0xf7); prb(0xff); // MTR high latched: the motor off
  check('the motor off by a select with /MTR high', !m.floppy.drives[0].motor);
  m.insertDisk(adf, { writeProtected: true });
  prb(0x77);
  check('a write-protected disk: /WPRO low', !(pra() & 0x08));
  m.poke(0xbfd100, 0x6f); // SEL1 only: no drive
  check('DF1: not there: the lines high', (pra() & 0x3c) === 0x3c);
  // the index: CIA-B's FLAG once a turn (200 ms: 10 frames) while the motor turns
  prb(0x7f); prb(0x77);
  m.peek(0xbfdd00);
  let flags = 0;
  for (let f = 0; f < 50; f++) { m.runFrame(); if (m.ciaB.icr & 0x10) { flags++; m.ciaB.icr &= ~0x10; } }
  check('the index hole: a FLAG every 10 frames', flags >= 4 && flags <= 6, `${flags}`);
}

// ---------------------------------------------------------------- disk DMA
{
  const { adf } = makeAdf({ files: { F: bytes(30000, (i) => (i * 31) ^ (i >> 7)) } });
  const m = new Amiga();
  m.insertDisk(adf);
  const W = (reg, v) => m.pokeWord(0xdff000 + reg, v);
  m.poke(0xbfd100, 0xff); m.poke(0xbfd300, 0xff);
  m.poke(0xbfd100, 0x7f); m.poke(0xbfd100, 0x77); // DF0:, motor on, side 0, cylinder 0
  W(0x096, 0x8210); // DMAEN, DSKEN
  W(0x09a, 0x7fff); W(0x09c, 0x7fff);
  W(0x09e, 0x7f00); W(0x09e, 0x9500); // MFMPREC, WORDSYNC, FAST
  W(0x07e, 0x4489);
  const buf = 0x40000, len = 6400;
  W(0x020, buf >>> 16); W(0x022, buf & 0xffff);
  W(0x024, 0x8000 | len); W(0x024, 0x8000 | len);
  let frames = 0;
  while (!(m.agnus.intreq & 2) && frames < 30) { m.runFrame(); frames++; }
  check('a track read with WORDSYNC: DSKBLK', (m.agnus.intreq & 2) !== 0 && (m.agnus.intreq & 0x1000) !== 0, `${frames} frames ${hex(m.agnus.intreq)}`);
  check('it took about a turn (10-12 frames)', frames >= 10 && frames <= 12, `${frames}`);
  const words = new Uint16Array(len);
  for (let i = 0; i < len; i++) words[i] = m.peekWord(buf + i * 2);
  check('the buffer starts with the second sync word, then a header', words[0] === 0x4489 && words[1] !== 0x4489);
  const secs = decodeTrack(Uint16Array.from([0x4489, ...words]));
  check('all 11 sectors of track 0 in it, right', secs.length === 11 && secs.every((s) => s.ok && s.track === 0 && same(s.data, adf.subarray(s.sector * 512, s.sector * 512 + 512))), `${secs.length}`);
  check('DSKBYTR: DMA done (DMAON clear)', !(m.peekWord(0xdff01a) & 0x4000));
  // side 1 of cylinder 2: track 5, without WORDSYNC
  m.poke(0xbfd100, 0x74); m.poke(0xbfd100, 0x75); m.poke(0xbfd100, 0x74); m.poke(0xbfd100, 0x75);
  m.poke(0xbfd100, 0x71); // side 1 (/SIDE low)
  W(0x09e, 0x0400); // WORDSYNC off
  W(0x09c, 0x7fff);
  W(0x020, buf >>> 16); W(0x022, buf & 0xffff);
  W(0x024, 0x8000 | 6300); W(0x024, 0x8000 | 6300);
  m.runFrame();
  check('DSKBYTR while it reads: DMAON', (m.peekWord(0xdff01a) & 0x4000) !== 0);
  for (let f = 0; f < 15; f++) m.runFrame();
  const w2 = []; for (let i = 0; i < 6300; i++) w2.push(m.peekWord(buf + i * 2));
  const s2 = decodeTrack(Uint16Array.from(w2));
  check('a read without WORDSYNC from cylinder 2, side 1: track 5\'s sectors', s2.length >= 10 && s2.every((s) => s.ok && s.track === 5), `${s2.length} ${s2.map((s) => s.track)}`);
  // DMA off: a DSKLEN write without bit 15 stops it
  W(0x024, 0x8000 | 100); W(0x024, 0x8000 | 100); W(0x024, 0x0000);
  W(0x09c, 0x7fff);
  for (let f = 0; f < 3; f++) m.runFrame();
  check('DSKLEN without bit 15: the DMA stopped (no DSKBLK)', !(m.agnus.intreq & 2));
  // a one-write DSKLEN doesn't start it
  W(0x024, 0x0000); W(0x024, 0x8000 | 10);
  m.runFrame();
  check('DSKLEN written once: nothing', !(m.agnus.intreq & 2));

  // a write: track 5 written back with sector 4's data changed, then the .adf read back
  const mine = encodeTrack((() => { const a = adf.slice(); a.fill(0x5a, (5 * 11 + 4) * 512, (5 * 11 + 4) * 512 + 512); return a; })(), 5);
  const wbuf = 0x60000;
  for (let i = 0; i < 6000; i++) m.pokeWord(wbuf + i * 2, mine[i]);
  W(0x09c, 0x7fff);
  W(0x020, wbuf >>> 16); W(0x022, wbuf & 0xffff);
  W(0x024, 0xc000 | 6000); W(0x024, 0xc000 | 6000);
  for (let f = 0; f < 12; f++) m.runFrame();
  check('a track written: DSKBLK', (m.agnus.intreq & 2) !== 0);
  const after = m.diskImage();
  check('the .adf has the written sector', after.subarray((5 * 11 + 4) * 512, (5 * 11 + 4) * 512 + 512).every((v) => v === 0x5a) && same(after.subarray(0, 512), adf.subarray(0, 512)));
  // a save state with the disk in
  const st = m.saveState();
  const m2 = new Amiga();
  m2.loadState(st);
  check('a save state keeps the disk', same(m2.diskImage(), after) && m2.floppy.drives[0].cyl === 2);
}

// ---------------------------------------------------------------- booting
const SAVE = `
  .segment code
  movea.l 4.w,a6
  lea dosname(pc),a1
  moveq #0,d0
  jsr -552(a6)
  movea.l d0,a5
  movea.l d0,a6
  lea fname(pc),a0
  move.l a0,d1
  move.l #1006,d2
  jsr -30(a6)
  move.l d0,d4
  beq.s .x
  move.l d4,d1
  lea data(pc),a0
  move.l a0,d2
  moveq #4,d3
  jsr -48(a6)
  move.l d4,d1
  jsr -36(a6)
.x movea.l 4.w,a6
  movea.l a5,a1
  jsr -414(a6)
  moveq #0,d0
  rts
dosname: db "dos.library",0
fname: db "RESULT.BIN",0
  even
data: db $12,$34,$56,$78
`;
const saver = await program(SAVE);
const disk = makeAdf({ files: { Save: saver.bytes, 's/startup-sequence': new TextEncoder().encode('; a comment\nSave\n') }, label: 'Boot' }).adf;
for (const model of ['a500', 'a600', 'a1200']) {
  const m = new Amiga({ model });
  m.bootDisk(disk);
  let f = 0;
  for (; f < 100 && !m.exited; f++) m.runFrame();
  const r = readAdf(m.diskImage());
  check(`${model}: AmigaEmu's own boot: the boot block, AmigaDOS, the startup-sequence's program`, m.exited && !m.error && m.exitCheck === null, `${m.error} ${m.exitCheck}`);
  check(`${model}: its file written onto the disk`, same(r.files.get('RESULT.BIN'), [0x12, 0x34, 0x56, 0x78]) && r.problems.length === 0 && same(m.files.get('RESULT.BIN'), [0x12, 0x34, 0x56, 0x78]));
}
{
  // a disk with no startup-sequence: AmigaEmu ends where AmigaDOS's shell would wait
  const m = new Amiga();
  m.bootDisk(makeAdf({ files: { Readme: bytes(10, (i) => i) } }).adf);
  for (let f = 0; f < 20 && !m.exited; f++) m.runFrame();
  check('a disk with no startup-sequence: ends (0), the boot check clean', m.exited && m.exitCode === 0 && !m.error && m.bootCheck === null && /no s\/startup-sequence/.test(m.console), `${m.error} ${m.bootCheck}`);
}
{
  const m = new Amiga();
  let why = '';
  try { m.bootDisk(makeAdf({ boot: false }).adf); } catch (e) { why = e.message; }
  check('a disk with no boot block: said', /no boot block|checksum/.test(why), why);
  // a boot block of its own that loads a sector through trackdisk and never gives back
  const { adf } = makeAdf({ boot: false, files: {} });
  const code = await program(`
  .segment code
  movea.l a1,a2
  move.w #2,28(a2)          ; CMD_READ
  move.l #512,36(a2)
  move.l #$50000,40(a2)
  move.l #880*512,44(a2)    ; the root block
  movea.l a2,a1
  jsr -456(a6)              ; DoIO
  move.l d0,$50200
.l bra.s .l
`);
  // (a bare program: its hunk's code)
  const bb = makeBootBlock(code.bytes.subarray(32, 32 + 46));
  adf.set(bb, 0);
  m.bootDisk(adf);
  for (let f = 0; f < 3; f++) m.runFrame();
  check('a boot block of its own: trackdisk\'s DoIO reads the root block', m.peekLong(0x50000) === 2 && m.peekLong(0x50000 + 0x1fc) === 1 && m.peekLong(0x50200) === 0, hex(m.peekLong(0x50000), 8));
}

// AROS's Kickstart, when web/roms has it
const roms = fileURLToPath(new URL('../../web/roms/', import.meta.url));
if (fs.existsSync(roms + 'aros-rom.bin') && fs.existsSync(roms + 'aros-ext.bin') && !process.argv.includes('--quick')) {
  const kickstart = new Uint8Array(fs.readFileSync(roms + 'aros-rom.bin'));
  const ext = new Uint8Array(fs.readFileSync(roms + 'aros-ext.bin'));
  for (const model of ['a500', 'a600', 'a1200']) {
    const m = new Amiga({ model, kickstart, ext });
    m.bootDisk(disk);
    let f = 0, found = null;
    for (; f < 2000 && !same(found, [0x12, 0x34, 0x56, 0x78]); f++) {
      m.runFrame();
      if (f % 50 === 49) found = readAdf(m.diskImage()).files.get('RESULT.BIN');
    }
    check(`${model}: AROS boots the disk, runs the startup-sequence's program, its file on the disk`, same(found, [0x12, 0x34, 0x56, 0x78]), `${f} frames`);
  }
} else console.log('(AROS not in web/roms or --quick: its boots skipped)');

tidy('floppy');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
