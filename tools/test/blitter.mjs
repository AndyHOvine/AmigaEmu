// The blitter, by pixel and by cycles: area mode (copies with modulos, A's shift and masks in
// both directions and the bits carried from row to row, the minterms, inclusive and exclusive
// fill with FCI, BZERO, ECS's BLTSIZV/BLTSIZH and BLTCON0L, DOFF), line mode in all eight
// octants against Bresenham's line (with ONEDOT and XOR), the cycles each channel combination
// takes (the HRM's Table 6-2), refresh and the bit planes taking cycles from it, BLTEN off, the
// CPU starved with BLTPRI and not without, the BLIT interrupt and WaitBlit from a program, and
// a save state part way through a blit. GPL v2 or later, see LICENSE.

import { Amiga } from '../../web/js/emu/amiga.js';
import { program, tidy } from './asm.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 4) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const words = (m, a, n) => Array.from({ length: n }, (_, i) => m.peekWord(a + i * 2));
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const show = (a) => a.map((v) => hex(v)).join(' ');

// a machine with the copper and bit planes off, and its registers by offset
function fresh(model = 'a500') {
  const m = new Amiga({ model });
  m.pokeWord(0xdff096, 0x0180);
  const W = (reg, v) => m.pokeWord(0xdff000 + reg, v);
  const L = (reg, v) => { W(reg, v >>> 16); W(reg + 2, v & 0xffff); };
  const step = () => { m.agnus.slot(false); m.agnus.advance(); };
  // to a colour clock of the line
  const toH = (h) => { while (m.agnus.hpos !== h) step(); };
  // the blit to its end, a colour clock at a time: how many it took
  const run = (limit = 5e6) => {
    let n = 0;
    while (m.blitter.busy && n < limit) { step(); n++; }
    m.cpu.cycles = Math.max(m.cpu.cycles, m.agnus.cck * m.k);
    return n;
  };
  const put = (a, ws) => ws.forEach((w, i) => m.pokeWord(a + i * 2, w));
  // the usual set-up: masks all through, no modulos, no shifts
  const setup = ({ con0, con1 = 0, a = 0, b = 0, c = 0, d = 0, amod = 0, bmod = 0, cmod = 0, dmod = 0, afwm = 0xffff, alwm = 0xffff }) => {
    W(0x40, con0); W(0x42, con1); W(0x44, afwm); W(0x46, alwm);
    L(0x50, a); L(0x4c, b); L(0x48, c); L(0x54, d);
    W(0x64, amod); W(0x62, bmod); W(0x60, cmod); W(0x66, dmod);
  };
  return { m, W, L, step, toH, run, put, setup };
}
const size = (h, w) => ((h & 0x3ff) << 6) | (w & 0x3f);

// ---------------------------------------------------------------- area mode by pixel
{
  const t = fresh();
  t.put(0x20000, [0x1111, 0x2222, 0x3333, 0x9999, 0x4444, 0x5555, 0x6666, 0x9999]);
  t.setup({ con0: 0x09f0, a: 0x20000, d: 0x30000, amod: 2, dmod: 4 });
  t.W(0x58, size(2, 3));
  t.run();
  check('copy A to D, two rows of three words with modulos', same(words(t.m, 0x30000, 10), [0x1111, 0x2222, 0x3333, 0, 0, 0x4444, 0x5555, 0x6666, 0, 0]), show(words(t.m, 0x30000, 10)));
  check('the pointers after: past the last row and its modulo', t.m.blitter.apt === 0x20010 && t.m.blitter.dpt === 0x30014, `${hex(t.m.blitter.apt, 6)} ${hex(t.m.blitter.dpt, 6)}`);
  check('BBUSY clear, BZERO clear (D wasn\'t all zero), BLIT in INTREQ', (t.m.peekWord(0xdff002) & 0x6000) === 0 && (t.m.agnus.intreq & 0x40) !== 0, hex(t.m.peekWord(0xdff002)));
}
{
  const t = fresh();
  t.put(0x20000, [0x1234, 0x5678, 0x9abc, 0x1111, 0x2222, 0x3333]);
  t.setup({ con0: 0x49f0, a: 0x20000, d: 0x30000 });
  t.W(0x58, size(2, 3));
  t.run();
  check('A shifted right 4, zeros into the first word, a row\'s last bits into the next row', same(words(t.m, 0x30000, 6), [0x0123, 0x4567, 0x89ab, 0xc111, 0x1222, 0x2333]), show(words(t.m, 0x30000, 6)));
}
{
  const t = fresh();
  t.put(0x20000, [0x1234, 0x5678, 0x9abc]);
  t.setup({ con0: 0x49f0, a: 0x20000, d: 0x30000, afwm: 0x0fff, alwm: 0xff00 });
  t.W(0x58, size(1, 3));
  t.run();
  check('the first and last word masks, before the shift', same(words(t.m, 0x30000, 3), [0x0023, 0x4567, 0x89a0]), show(words(t.m, 0x30000, 3)));
  const u = fresh();
  u.put(0x20000, [0xffff]);
  u.setup({ con0: 0x09f0, a: 0x20000, d: 0x30000, afwm: 0x0ff0, alwm: 0x3c3c });
  u.W(0x58, size(1, 1));
  u.run();
  check('a one-word row: both masks', u.m.peekWord(0x30000) === 0x0c30, hex(u.m.peekWord(0x30000)));
}
{
  const t = fresh();
  t.put(0x20000, [0x1234, 0x5678]);
  t.setup({ con0: 0x49f0, con1: 0x0002, a: 0x20002, d: 0x30002 });
  t.W(0x58, size(1, 2));
  t.run();
  check('descending: from the end, A shifted left', same(words(t.m, 0x30000, 2), [0x2345, 0x6780]), show(words(t.m, 0x30000, 2)));
  check('descending: the pointers count down', t.m.blitter.apt === 0x1fffe && t.m.blitter.dpt === 0x2fffe, `${hex(t.m.blitter.apt, 6)} ${hex(t.m.blitter.dpt, 6)}`);
}
{
  // a cookie cut: D = AB + aC, the mask A, the shape B shifted with BSH, the background C
  const t = fresh();
  t.put(0x20000, [0xff00, 0xf0f0]);
  t.put(0x20010, [0x1234, 0x5678]);
  t.put(0x20020, [0xabcd, 0xabcd]);
  t.setup({ con0: 0x0fca, a: 0x20000, b: 0x20010, c: 0x20020, d: 0x30000 });
  t.W(0x58, size(1, 2));
  t.run();
  check('the cookie cut minterm $CA (A B C D)', same(words(t.m, 0x30000, 2), [0x12cd, 0x5b7d]), show(words(t.m, 0x30000, 2)));
  const u = fresh();
  u.put(0x20000, [0xf0f0]);
  u.W(0x72, 0xcccc); u.W(0x70, 0xaaaa);
  u.setup({ con0: 0x0996, a: 0x20000, d: 0x30000 });
  u.W(0x58, size(1, 1));
  u.run();
  // $96: A xor B xor C
  check('B and C from BLTBDAT and BLTCDAT when their channels are off', u.m.peekWord(0x30000) === (0xf0f0 ^ 0xcccc ^ 0xaaaa), hex(u.m.peekWord(0x30000)));
}
{
  const t = fresh();
  t.put(0x30000, [0x1234, 0x5678, 0x9abc]);
  t.setup({ con0: 0x0100, d: 0x30000 });
  t.W(0x58, size(1, 3));
  t.run();
  check('a clear (D only, minterm 0): zeros, BZERO set', same(words(t.m, 0x30000, 3), [0, 0, 0]) && (t.m.peekWord(0xdff002) & 0x6000) === 0x2000);
  const u = fresh();
  u.put(0x20000, [0x0001]);
  u.setup({ con0: 0x0800 | 0xf0, a: 0x20000 });
  u.W(0x58, size(1, 1));
  u.run();
  check('no D: BZERO from the logic alone (A = 1: clear)', (u.m.peekWord(0xdff002) & 0x2000) === 0 && u.m.peekWord(0) === 0);
}
{
  const fill = (con1, ws = [0x0800, 0x0010]) => {
    const t = fresh();
    t.put(0x20000, ws);
    t.setup({ con0: 0x09f0, con1: 0x0002 | con1, a: 0x20002, d: 0x30002 });
    t.W(0x58, size(1, ws.length));
    t.run();
    return words(t.m, 0x30000, ws.length);
  };
  let r = fill(0x08);
  check('inclusive fill: from x 4 to x 27, both edges', same(r, [0x0fff, 0xfff0]), show(r));
  r = fill(0x10);
  check('exclusive fill: the left edge left out', same(r, [0x07ff, 0xfff0]), show(r));
  r = fill(0x08 | 0x04);
  check('inclusive fill with FCI: outside the edges', same(r, [0xf800, 0x001f]), show(r));
  const t = fresh();
  t.put(0x20000, [0x0100, 0x0080, 0x0100, 0x0080]);
  t.setup({ con0: 0x09f0, con1: 0x000a, a: 0x20006, d: 0x30006 });
  t.W(0x58, size(2, 2));
  t.run();
  check('fill: the carry starts again each row', same(words(t.m, 0x30000, 4), [0x01ff, 0xff80, 0x01ff, 0xff80]), show(words(t.m, 0x30000, 4)));
}
{
  // ECS: BLTSIZV and BLTSIZH, BLTCON0L, DOFF
  const t = fresh('a600');
  const n = 1000;
  for (let i = 0; i < n + 2; i++) t.m.pokeWord(0x30000 + i * 2, 0xffff);
  t.setup({ con0: 0x0100, d: 0x30000 });
  t.W(0x5c, 1); t.W(0x5e, n);
  t.run();
  check('ECS: BLTSIZH 1000 words wide (more than BLTSIZE can say)', words(t.m, 0x30000, n).every((v) => v === 0) && t.m.peekWord(0x30000 + n * 2) === 0xffff);
  const o = fresh('a500');
  for (let i = 0; i < 4; i++) o.m.pokeWord(0x30000 + i * 2, 0xffff);
  o.setup({ con0: 0x0100, d: 0x30000 });
  o.W(0x5c, 1); o.W(0x5e, 2);
  check('OCS: no BLTSIZV and BLTSIZH (nothing starts)', !o.m.blitter.busy && o.m.peekWord(0x30000) === 0xffff);
  const c = fresh('a600');
  c.setup({ con0: 0x0100, d: 0x30000 });
  c.W(0x5a, 0xff);
  c.W(0x58, size(1, 1));
  c.run();
  check('ECS: BLTCON0L sets the minterm alone', c.m.blitter.con0 === 0x01ff && c.m.peekWord(0x30000) === 0xffff);
  const d = fresh('a600');
  d.put(0x20000, [0x1234]);
  d.setup({ con0: 0x09f0, con1: 0x80, a: 0x20000, d: 0x30000 });
  d.W(0x58, size(1, 1));
  d.run();
  check('ECS: DOFF, nothing written', d.m.peekWord(0x30000) === 0 && (d.m.peekWord(0xdff002) & 0x2000) === 0);
}

// ---------------------------------------------------------------- line mode
// a line as a program sets the blitter up for it (the HRM's way), on a 320-pixel-wide plane
const LINE_PLANE = 0x40000, ROW = 40;
function octantBits(x1, y1, x2, y2) {
  const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
  const sud = dx >= dy ? 1 : 0;
  const aul = sud ? (x2 < x1 ? 1 : 0) : (y2 < y1 ? 1 : 0);
  const sul = sud ? (y2 < y1 ? 1 : 0) : (x2 < x1 ? 1 : 0);
  return (sud << 4) | (sul << 3) | (aul << 2);
}
function drawLine(t, x1, y1, x2, y2, { minterm = 0xca, onedot = false, texture = 0xffff } = {}) {
  const dx = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)), dy = Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1));
  const e = 4 * dy - 2 * dx;
  const addr = LINE_PLANE + y1 * ROW + (x1 >> 4) * 2;
  t.W(0x40, ((x1 & 15) << 12) | 0x0b00 | minterm);
  t.W(0x42, octantBits(x1, y1, x2, y2) | (e < 0 ? 0x40 : 0) | (onedot ? 2 : 0) | 1);
  t.W(0x44, 0xffff); t.W(0x46, 0xffff);
  t.L(0x48, addr); t.L(0x54, addr);
  t.L(0x50, e & 0xffff);
  t.W(0x64, (4 * (dy - dx)) & 0xffff); t.W(0x62, 4 * dy);
  t.W(0x60, ROW); t.W(0x66, ROW);
  t.W(0x74, 0x8000); t.W(0x72, texture);
  t.W(0x58, ((dx + 1) << 6) | 2);
  return t.run();
}
// Bresenham's line, the same rule (a minor step when the error is not negative)
function bresenham(x1, y1, x2, y2) {
  const ax = Math.abs(x2 - x1), ay = Math.abs(y2 - y1), sx = Math.sign(x2 - x1), sy = Math.sign(y2 - y1);
  const xmajor = ax >= ay, dmaj = Math.max(ax, ay), dmin = Math.min(ax, ay);
  const pts = [];
  let x = x1, y = y1, e = 2 * dmin - dmaj;
  for (let i = 0; i <= dmaj; i++) {
    pts.push([x, y]);
    if (e >= 0) { if (xmajor) y += sy; else x += sx; e += 2 * (dmin - dmaj); } else e += 2 * dmin;
    if (xmajor) x += sx; else y += sy;
  }
  return pts;
}
const lit = (m, x, y) => (m.peekWord(LINE_PLANE + y * ROW + (x >> 4) * 2) >> (15 - (x & 15))) & 1;
function plane(m) {
  const set = [];
  for (let y = 0; y < 100; y++) for (let x = 0; x < 320; x++) if (lit(m, x, y)) set.push(`${x},${y}`);
  return set;
}
{
  const ends = [[150, 40], [130, 10], [100, 5], [70, 15], [60, 60], [80, 90], [110, 98], [140, 70], [170, 50], [60, 40], [100, 50], [101, 52]];
  const HRM_OCTANTS = [6, 1, 3, 7, 5, 2, 0, 4]; // bits 4-2 for octants 0-7 (the HRM's Table 6-3)
  const seen = new Set();
  let all = true, bad = '';
  for (const [x2, y2] of ends) {
    const t = fresh();
    const x1 = 100, y1 = 50;
    drawLine(t, x1, y1, x2, y2);
    const want = bresenham(x1, y1, x2, y2).map(([x, y]) => `${x},${y}`).sort();
    const got = plane(t.m).sort();
    seen.add(octantBits(x1, y1, x2, y2) >> 2);
    if (!same(got, want)) { all = false; bad += ` to ${x2},${y2}: ${got.length} pixels, ${want.length} wanted`; }
  }
  check('line mode: lines in every octant as Bresenham draws them', all, bad);
  check('line mode: every octant of the HRM\'s table used', HRM_OCTANTS.every((o) => seen.has(o)), [...seen].join(','));
  const t = fresh();
  drawLine(t, 10, 10, 60, 20, { onedot: true });
  const rows = new Map();
  for (const p of plane(t.m)) { const y = p.split(',')[1]; rows.set(y, (rows.get(y) || 0) + 1); }
  check('line mode: ONEDOT, one pixel a row', rows.size === 11 && [...rows.values()].every((n) => n === 1), JSON.stringify([...rows]));
  const x = fresh();
  drawLine(x, 20, 20, 40, 30, { minterm: 0x4a });
  drawLine(x, 20, 20, 40, 30, { minterm: 0x4a });
  check('line mode: drawn twice with XOR ($4A), gone', plane(x.m).length === 0);
  const p = fresh();
  drawLine(p, 0, 0, 15, 0, { texture: 0xf0f0 });
  check('line mode: the texture from BLTBDAT', p.m.peekWord(LINE_PLANE) === 0xf0f0, hex(p.m.peekWord(LINE_PLANE)));
  const n = fresh();
  n.toH(20);
  const cycles = drawLine(n, 0, 0, 9, 3);
  check('line mode: 4 cycles a pixel', cycles === 40, `${cycles}`);
}

// ---------------------------------------------------------------- cycles
{
  // the HRM's Table 6-2, on a line with no other DMA: cycles for a blit of one row
  const cases = [
    ['D', 0x0100, 50, 100], ['A D', 0x0900, 50, 102], ['A B C D', 0x0f00, 20, 81], ['A B C', 0x0e00, 20, 60],
    ['A B D', 0x0d00, 20, 62], ['A C D', 0x0b00, 20, 62], ['B C D', 0x0700, 20, 82], ['B D', 0x0500, 20, 61],
    ['C D', 0x0300, 20, 61], ['A', 0x0800, 20, 40], ['B', 0x0400, 20, 60], ['none', 0x0000, 20, 40],
  ];
  for (const [name, use, w, want] of cases) {
    const t = fresh();
    t.setup({ con0: use | 0xf0, a: 0x20000, b: 0x20000, c: 0x20000, d: 0x30000 });
    t.toH(20);
    t.W(0x58, size(1, w));
    const n = t.run();
    check(`cycles: ${name}, ${w} words: ${want}`, n === want, `${n}`);
  }
  const t = fresh();
  t.setup({ con0: 0x01f0, d: 0x30000 });
  t.toH(220);
  t.W(0x58, size(1, 10));
  const n = t.run();
  check('cycles: refresh at the line\'s start takes one from a D-only blit (21, not 20)', n === 21, `${n}`);
  // 6 lores planes fetching: the blit gets 2 cycles in 8
  const b = fresh();
  b.m.pokeWord(0xdff100, 0x6200); b.m.pokeWord(0xdff092, 0x38); b.m.pokeWord(0xdff094, 0xd0);
  b.m.pokeWord(0xdff08e, 0x2c81); b.m.pokeWord(0xdff090, 0x2cc1);
  b.m.pokeWord(0xdff096, 0x8100);
  while (b.m.agnus.vpos !== 0x60) b.step();
  b.toH(0x40);
  b.setup({ con0: 0x01f0, d: 0x30000 });
  b.W(0x58, size(1, 20));
  const nb = b.run();
  check('cycles: 6 lores planes leave the blitter fewer cycles (a D-only blit of 20 words)', nb > 40 && nb <= 4 * 40, `${nb}`);
  // BLTEN off: it waits
  const o = fresh();
  o.m.pokeWord(0xdff096, 0x0040);
  o.setup({ con0: 0x01f0, d: 0x30000 });
  o.m.pokeWord(0x30000, 0x1234);
  o.W(0x58, size(1, 1));
  o.run(1000);
  const waiting = o.m.blitter.busy && o.m.peekWord(0x30000) === 0x1234 && (o.m.peekWord(0xdff002) & 0x4000) !== 0;
  o.m.pokeWord(0xdff096, 0x8040);
  o.run();
  check('BLTEN off: busy, nothing done until it is on', waiting && o.m.peekWord(0x30000) === 0 && !o.m.blitter.busy);
}

// ---------------------------------------------------------------- with the CPU
const busyLoop = (nasty) => `
	segment code
start:	lea	$dff000,a5
	move.w	#${nasty ? '$8400' : '$0400'},$96(a5)
	move.w	#$0180,$96(a5)
	move.l	#$ffffffff,$44(a5)
	move.w	#$0ff0,$40(a5)
	move.w	#0,$42(a5)
	move.l	#$20000,$50(a5)
	move.l	#$20000,$4c(a5)
	move.l	#$20000,$48(a5)
	move.l	#$30000,$54(a5)
	move.l	#0,$64(a5)
	move.l	#0,$60(a5)
	moveq	#0,d7
	move.w	#(100<<6)|32,$58(a5)
.l:	addq.l	#1,d7
	btst	#6,2(a5)
	bne	.l
	move.l	d7,count
	move.w	#$0400,$96(a5)
	move.w	#$8180,$96(a5)
	moveq	#0,d0
	rts
	segment bss
count:	ds.l	1
`;
{
  const counts = [];
  for (const nasty of [false, true]) {
    const p = await program(busyLoop(nasty));
    const m = new Amiga({ model: 'a500' });
    const r = m.loadHunk(p.bytes, { name: 'BLIT' });
    for (let i = 0; i < 20 && !m.exited; i++) m.runFrame();
    const s = p.symbols.count;
    counts.push(m.exited && !m.error ? m.peekLong(r.hunks[s.hunk].addr + s.offset) : -1);
  }
  check('the CPU from slow RAM with the blitter busy: a share of the bus without BLTPRI, almost nothing with it', counts[0] > 100 && counts[1] >= 0 && counts[1] < counts[0] / 10, counts.join(' and '));
}
const waitBlit = `
	segment code
start:	move.l	4.w,a6
	lea	gfxname(pc),a1
	moveq	#0,d0
	jsr	-552(a6)		; OpenLibrary
	move.l	d0,a6
	jsr	-456(a6)		; OwnBlitter
	lea	$dff000,a5
	move.l	$6c.w,oldl3
	move.l	#level3,$6c.w
	move.w	#$c040,$9a(a5)		; BLIT
	move.l	#$ffffffff,$44(a5)
	move.w	#$0100,$40(a5)
	move.w	#0,$42(a5)
	move.l	#dest,$54(a5)
	move.w	#0,$66(a5)
	move.w	#(64<<6)|20,$58(a5)
	move.w	2(a5),before
	jsr	-228(a6)		; WaitBlit
	move.w	2(a5),after
.w:	tst.w	blits
	beq	.w
	move.w	#$0040,$9a(a5)
	move.l	oldl3,$6c.w
	jsr	-462(a6)		; DisownBlitter
	move.l	a6,a1
	move.l	4.w,a6
	jsr	-414(a6)		; CloseLibrary
	moveq	#0,d0
	rts
level3:	btst	#6,$dff01f
	beq	.x
	addq.w	#1,blits
.x:	move.w	#$0070,$dff09c
	rte
gfxname: dc.b	'graphics.library',0
	even
	segment bss
oldl3:	ds.l	1
before:	ds.w	1
after:	ds.w	1
blits:	ds.w	1
	segment chipbss
dest:	ds.w	1280
`;
{
  const p = await program(waitBlit);
  const m = new Amiga({ model: 'a500' });
  const r = m.loadHunk(p.bytes, { name: 'WAITBLIT' });
  const at = (l) => { const s = p.symbols[l]; return r.hunks[s.hunk].addr + s.offset; };
  for (let i = 0; i < 1280; i++) m.pokeWord(at('dest') + i * 2, 0xffff);
  for (let i = 0; i < 10 && !m.exited; i++) m.runFrame();
  check('a program: BBUSY set as the blit starts', (m.peekWord(at('before')) & 0x4000) !== 0, hex(m.peekWord(at('before'))));
  check('a program: WaitBlit returns with the blit done, BZERO set', (m.peekWord(at('after')) & 0x6000) === 0x2000 && words(m, at('dest'), 1280).every((v) => v === 0), hex(m.peekWord(at('after'))));
  check('a program: one BLIT interrupt, everything given back', m.peekWord(at('blits')) === 1 && m.exited && m.exitCode === 0 && m.exitCheck === null && !m.error, `${m.peekWord(at('blits'))} ${m.exitCheck} ${m.error}`);
}

// ---------------------------------------------------------------- save states
{
  const t = fresh();
  for (let i = 0; i < 4000; i++) t.m.pokeWord(0x20000 + i * 2, (i * 7919) & 0xffff);
  t.setup({ con0: 0x39f0, a: 0x20000, d: 0x30000 });
  t.W(0x58, size(100, 40));
  for (let i = 0; i < 3000; i++) t.step();
  const state = t.m.saveState();
  t.run();
  const want = words(t.m, 0x30000, 4000);
  const u = fresh();
  u.m.loadState(structuredClone(state));
  const mid = u.m.blitter.busy;
  u.run();
  check('a save state part way through a blit: the same result after it', mid && same(words(u.m, 0x30000, 4000), want));
}

tidy('blitter');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
