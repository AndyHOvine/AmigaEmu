// The machine as Hewco BASIC's tools use it, in Node, with small 68000 programs written for these
// tests (asm.mjs assembles them with Hewco BASIC's own assembler and keeps them in
// tools/test/programs/): the hunk loader (relocations, chip hunks, BSS cleared, a header larger
// than its contents), a whole system takeover given back (and one that forgets something), the
// copper's raster colours by pixel, the bit-plane modes by pixel, the CPU's slots under bit-plane
// DMA, CIA timer interrupts at their rate, TOD, the keyboard and its handshake (and the time-out
// when there is none), the joystick and mouse, a file written and read back through dos.library,
// the Workbench start, crashes, and save states. GPL v2 or later, see LICENSE.

import { Amiga, JOY, KEYCODES, MODELS, PAL_HZ, FB_W, FB_LINES, STD_X, STD_Y } from '../../web/js/emu/amiga.js';
import { program, tidy } from './asm.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 8) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const rgb = (c) => { const r = (c >> 8) & 15, g = (c >> 4) & 15, b = c & 15; return (0xff000000 | (b * 17 << 16) | (g * 17 << 8) | (r * 17)) >>> 0; };

// a machine with a program in: { m, p, at(label), run(frames) }
async function start(src, { opts = {}, files = {}, args = '', workbench = false, prog = {} } = {}) {
  const p = await program(src, prog);
  const m = new Amiga(opts);
  for (const [k, v] of Object.entries(files)) m.files.set(k, v);
  const r = m.loadHunk(p.bytes, { name: 'TEST', args, workbench });
  const at = (label) => { const s = p.symbols[label.toLowerCase()]; return r.hunks[s.hunk].addr + s.offset; };
  const run = (frames) => { for (let i = 0; i < frames && !m.error; i++) m.runFrame(); };
  return { m, p, r, at, run };
}

// ---------------------------------------------------------------- the machines
{
  const m = new Amiga();
  check('a500: 512K chip, 512K slow, no fast', m.chipSize === 0x80000 && m.slowSize === 0x80000 && m.fastSize === 0);
  check('a500: a frame of 313 lines of 227 colour clocks', (() => { const c = m.cpu.cycles; m.runFrame(); const c2 = m.cpu.cycles; m.runFrame(); return m.cpu.cycles - c2 === 313 * 227 * 2 || Math.abs(m.cpu.cycles - c2 - 142102) < 40; })(), `${m.cpu.cycles}`);
  check('a500: the Workbench-blue screen', m.pixel(10, 10) === rgb(0x05a) && m.pixel(0, -10) === rgb(0x05a), hex(m.pixel(10, 10)));
  check('a500: exec 34, AttnFlags 0, ExecBase at 4 in chip RAM', m.peekLong(4) < 0x80000 && m.peekWord(m.peekLong(4) + 20) === 34 && m.peekWord(m.peekLong(4) + 296) === 0);
  const m6 = new Amiga({ model: 'a600' });
  check('a600: 1 MB chip, exec 37, ECS Agnus', m6.chipSize === 0x100000 && m6.slowSize === 0 && m6.peekWord(m6.peekLong(4) + 20) === 37 && (m6.peekWord(0xdff004) & 0x7f00) === 0x2000);
  const m12 = new Amiga({ model: 'a1200', fast: 4096 });
  check('a1200: 2 MB chip, 4 MB fast, 14 MHz, exec 39, AttnFlags 68020', m12.chipSize === 0x200000 && m12.fastSize === 0x400000 && m12.hz === PAL_HZ * 2 && m12.peekWord(m12.peekLong(4) + 20) === 39 && m12.peekWord(m12.peekLong(4) + 296) === 3);
  const c0 = m12.cpu.cycles; m12.runFrame(); m12.runFrame();
  const c1 = m12.cpu.cycles; m12.runFrame();
  check('a1200: a frame is 284204 of its clocks', Math.abs(m12.cpu.cycles - c1 - 284204) < 80, `${m12.cpu.cycles - c1}`);
  void c0;
  check('MODELS and keys exported', MODELS.a500 && KEYCODES.KeyA === 0x20 && KEYCODES.Space === 0x40 && JOY.FIRE2 === 32);
  check('frame buffer 800 x 287, standard window at 112, 18', FB_W === 800 && FB_LINES === 287 && STD_X === 112 && STD_Y === 18 && m.screenshot().width === 800 && m.screenshot().height === 287);
}

// ---------------------------------------------------------------- hunks
const HUNKS = `
	segment code
start:
	move.l	#data1,d1		; relocated into the data hunk
	move.l	codeptr,d2		; a long in data pointing back into code
	lea	chipdata,a0
	move.l	a0,d3
	lea	bss1,a1
	move.l	a1,d4
	move.l	(a1),d5			; 0: BSS cleared
	move.l	bss1+60,d6
	or.l	d6,d5
	move.l	tail,d7			; past the data hunk's contents: cleared
	moveq	#0,d0
	rts
	segment data
data1:	dc.l	$11223344
codeptr: dc.l	start
	ds.l	4
tail:	dc.l	$55555555
	segment chip
chipdata: dc.w	$1234
	even
	segment bss
bss1:	ds.l	16
`;
{
  // memory full of $AA first, so cleared means cleared
  const p = await program(HUNKS, { contentLongs: [undefined, 6] });
  const m = new Amiga({ model: 'a500', fast: 1024 });
  m.chip.fill(0xaa, 0xc000);
  m.slow.fill(0xaa);
  m.fast.fill(0xaa);
  const r = m.os.start(p.bytes, { name: 'HUNKS' });
  const run = () => { for (let i = 0; i < 2; i++) m.runFrame(); };
  run();
  const [code, data, chip, bss] = r.hunks;
  check('hunks: four, in fast RAM but the chip one', code.addr >= 0x200000 && data.addr >= 0x200000 && bss.addr >= 0x200000 && chip.chip && chip.addr < 0x80000 && !code.chip, JSON.stringify(r.hunks));
  check('hunks: sizes from the header', code.size >= 40 && data.size === 28 && chip.size === 4 && bss.size === 64, JSON.stringify(r.hunks.map((h) => h.size)));
  check('hunks: LoadSeg\'s size long and next BPTR before each', m.peekLong(code.addr - 8) === code.size + 8 && m.peekLong(code.addr - 4) === (data.addr - 4) >>> 2 && m.peekLong(bss.addr - 4) === 0);
  check('hunks: relocations both ways', m.cpu.d[1] >>> 0 === data.addr && m.cpu.d[2] >>> 0 === code.addr && m.peekLong(data.addr) === 0x11223344, `${hex(m.cpu.d[1])} ${hex(m.cpu.d[2])}`);
  check('hunks: chip data and BSS where they belong', m.cpu.d[3] >>> 0 === chip.addr && m.cpu.d[4] >>> 0 === bss.addr && m.peekWord(chip.addr) === 0x1234);
  check('hunks: BSS cleared, a header larger than the contents cleared after them', m.cpu.d[5] === 0 && m.cpu.d[7] === 0, `${hex(m.cpu.d[5])} ${hex(m.cpu.d[7])}`);
  check('hunks: the program returned 0, nothing left changed', m.exited && m.exitCode === 0 && m.exitCheck === null, `${m.exitCheck}`);
  // no fast RAM: the non-chip hunks go to slow RAM on an A500, chip RAM on an A600
  const m5 = new Amiga();
  const r5 = m5.loadHunk(p.bytes);
  check('hunks: slow RAM when there is no fast', r5.hunks[0].addr >= 0xc00000 && r5.hunks[2].addr < 0x80000);
  const m6 = new Amiga({ model: 'a600' });
  const r6 = m6.loadHunk(p.bytes);
  check('hunks: chip RAM when there is nothing else', r6.hunks.every((h) => h.chip));
  // CLI arguments
  const a = await start(`
	segment code
	move.l	d0,len
	move.l	a0,args
	move.l	4(sp),d1
	move.l	d1,stack
	moveq	#3,d0
	rts
	segment bss
len:	ds.l	1
args:	ds.l	1
stack:	ds.l	1
`, { args: 'one two' });
  a.run(2);
  const ap = a.m.peekLong(a.at('args'));
  check('start: d0 the argument length with its newline, a0 the arguments, 4(sp) the stack size', a.m.peekLong(a.at('len')) === 8 && String.fromCharCode(...Array.from({ length: 8 }, (_, i) => a.m.peek(ap + i))) === 'one two\n' && a.m.peekLong(a.at('stack')) === 8192);
  check('start: the exit code', a.m.exited && a.m.exitCode === 3);
  try { new Amiga().loadHunk(new Uint8Array([0, 0, 3, 0xf4])); check('hunks: not a hunk file refused', false); } catch (e) { check('hunks: not a hunk file refused', /HUNK_HEADER/.test(e.message)); }
}

// ---------------------------------------------------------------- the takeover and the exit check
const takeover = (forget) => `
	segment code
start:
	move.l	4.w,a6
	lea	gfxname(pc),a1
	moveq	#0,d0
	jsr	-552(a6)		; OpenLibrary
	move.l	d0,gfxbase
	beq	.fail
	move.l	d0,a6
	move.l	34(a6),oldview		; gb_ActiView
	sub.l	a1,a1
	jsr	-222(a6)		; LoadView(0)
	jsr	-270(a6)		; WaitTOF
	jsr	-270(a6)
	jsr	-456(a6)		; OwnBlitter
	jsr	-228(a6)		; WaitBlit
	move.l	4.w,a6
	jsr	-132(a6)		; Forbid
	lea	$dff000,a5
	move.w	2(a5),d0
	or.w	#$8000,d0
	move.w	d0,olddma
	move.w	$1c(a5),d0
	or.w	#$8000,d0
	move.w	d0,oldint
	move.w	$1e(a5),d0
	or.w	#$8000,d0
	move.w	d0,oldreq
	move.w	$10(a5),d0
	or.w	#$8000,d0
	move.w	d0,oldadk
	moveq	#0,d0
	btst	#0,297(a6)		; AttnFlags: a 68010 or later has VBR
	beq	.novbr
	lea	getvbr(pc),a5
	jsr	-30(a6)			; Supervisor
.novbr:	move.l	d0,vbr
	move.l	d0,a0
	move.l	$6c(a0),oldl3
	lea	$dff000,a5
	move.w	#$7fff,$9a(a5)
	move.w	#$7fff,$9c(a5)
	move.w	#$7fff,$96(a5)
	move.l	vbr,a0
	move.l	#level3,$6c(a0)
	move.l	#copper,$80(a5)
	move.w	d0,$88(a5)
	move.w	#$8380,$96(a5)		; DMA, copper, bit planes
	move.w	#$c020,$9a(a5)		; VERTB
.wait:	cmp.w	#10,count
	blo	.wait
	move.w	#$7fff,$9a(a5)
	move.w	#$7fff,$9c(a5)
	move.w	#$7fff,$96(a5)
	move.l	vbr,a0
	move.l	oldl3,$6c(a0)
	move.l	gfxbase,a6
	move.l	38(a6),$80(a5)		; gb_copinit
	move.w	d0,$88(a5)
	move.w	olddma,$96(a5)
	${forget ? '' : 'move.w	oldint,$9a(a5)'}
	move.w	oldreq,$9c(a5)
	move.w	oldadk,$9e(a5)
	move.l	oldview,a1
	jsr	-222(a6)		; LoadView
	jsr	-270(a6)
	${forget ? '' : 'jsr	-462(a6)		; DisownBlitter'}
	move.l	4.w,a6
	jsr	-138(a6)		; Permit
	move.l	gfxbase,a1
	jsr	-414(a6)		; CloseLibrary
	moveq	#0,d0
	rts
.fail:	moveq	#20,d0
	rts
getvbr:	dc.w	$4e7a,$0801		; movec vbr,d0
	rte
level3:	btst	#5,$dff01f
	beq	.x
	addq.w	#1,count
.x:	move.w	#$0070,$dff09c
	rte
gfxname: dc.b	'graphics.library',0
	even
	segment chip
copper:	dc.w	$0100,$0200,$0180,$0000
	dc.w	$5007,$fffe,$0180,$0f00
	dc.w	$6007,$fffe,$0180,$00f0
	dc.w	$7007,$fffe,$0180,$000f
	dc.w	$7061,$fffe,$0180,$0ff0
	dc.w	$8007,$fffe,$0180,$0fff
	dc.w	$ffff,$fffe
	segment bss
gfxbase: ds.l	1
oldview: ds.l	1
vbr:	ds.l	1
oldl3:	ds.l	1
olddma:	ds.w	1
oldint:	ds.w	1
oldreq:	ds.w	1
oldadk:	ds.w	1
count:	ds.w	1
`;
for (const model of ['a500', 'a600', 'a1200']) {
  const t = await start(takeover(false), { opts: { model } });
  // while it runs: the copper's colours
  let seen = null;
  for (let f = 0; f < 30 && !t.m.exited; f++) {
    t.m.runFrame();
    if (f === 5) seen = [t.m.pixel(10, 0x50 - 0x2c - 1), t.m.pixel(10, 0x50 - 0x2c), t.m.pixel(10, 0x60 - 0x2c), t.m.pixel(10, 0x70 - 0x2c), t.m.pixel(10, 0x80 - 0x2c)];
  }
  check(`takeover ${model}: given back, exitCheck null`, t.m.exited && t.m.exitCode === 0 && t.m.exitCheck === null && !t.m.error, `${t.m.exitCheck} ${t.m.error} code ${t.m.exitCode}`);
  check(`takeover ${model}: its VERTB counted 10`, t.m.peekWord(t.at('count')) === 10);
  check(`takeover ${model}: its copper's colours on their lines`, seen && seen[0] === rgb(0) && seen[1] === rgb(0xf00) && seen[2] === rgb(0x0f0) && seen[3] === rgb(0x00f) && seen[4] === rgb(0xfff), seen && seen.map((c) => hex(c)).join(' '));
  check(`takeover ${model}: the Workbench screen back`, (t.m.runFrame(), t.m.pixel(100, 100) === rgb(0x05a)));
  if (model === 'a1200') check('takeover a1200: VBR read through Supervisor and MOVEC', t.m.peekLong(t.at('vbr')) === 0);
}
{
  const t = await start(takeover(true));
  t.run(30);
  check('exit check: what was forgotten named', t.m.exited && typeof t.m.exitCheck === 'string' && /INTENA/.test(t.m.exitCheck) && /OwnBlitter/.test(t.m.exitCheck), `${t.m.exitCheck}`);
}

// ---------------------------------------------------------------- the copper
{
  // a colour changed part way along line $50: the copper waits for hpos $60, fetches its MOVE
  // in the next two even slots ($62, $64), and the colour shows from h = 2 x $64 + 3 = 203,
  // lores x 74 of the standard window
  const t = await start(`
	segment code
	lea	$dff000,a5
	move.l	#copper,$80(a5)
	move.w	d0,$88(a5)
.l:	bra	.l
	segment chip
copper:	dc.w	$0100,$0200,$0180,$0000
	dc.w	$5061,$fffe,$0180,$0f00
	dc.w	$5101,$fffe,$0180,$0000
	dc.w	$ffdf,$fffe,$1001,$fffe,$0180,$000f
	dc.w	$ffff,$fffe
`);
  t.run(3);
  const y = 0x50 - 0x2c;
  check('copper: colour changed at x 74 of line $50', t.m.pixel(73, y) === rgb(0) && t.m.pixel(74, y) === rgb(0xf00) && t.m.pixel(319, y) === rgb(0xf00), [73, 74, 319].map((x) => hex(t.m.pixel(x, y))).join(' '));
  check('copper: red on to the line\'s right border, black again from the next line\'s start', t.m.pixel(330, y) === rgb(0xf00) && t.m.pixel(-50, y + 1) === rgb(0) && t.m.pixel(0, y + 1) === rgb(0));
  check('copper: past line 255 with $FFDF', t.m.pixel(5, 0x110 - 0x2c) === rgb(0x00f) && t.m.pixel(5, 0x10f - 0x2c) === rgb(0));
}

// ---------------------------------------------------------------- bit planes (set up from JavaScript)
// a screen: planes at $40000 (each 40 x 256 bytes lores, 80 hires), a copper list at $3F000
// setting the pointers each frame
function screen(m, { bplcon0, bplcon1 = 0, bplcon2 = 0, colours = [], planes = [], hires = false, mod = 0 }) {
  const row = hires ? 80 : 40;
  const size = (row + mod) * 256;
  const base = 0x40000;
  planes.forEach((rows, p) => rows.forEach((words, y) => words.forEach((w, i) => { const a = base + p * size + y * (row + mod) + i * 2; m.chip[a] = w >> 8; m.chip[a + 1] = w & 0xff; })));
  const cop = [];
  for (let p = 0; p < 6; p++) { const a = base + p * size; cop.push(0xe0 + p * 4, a >>> 16, 0xe2 + p * 4, a & 0xffff); }
  cop.push(0x100, bplcon0, 0x102, bplcon1, 0x104, bplcon2, 0x108, mod, 0x10a, mod);
  cop.push(0x8e, 0x2c81, 0x90, 0x2cc1, 0x92, hires ? 0x3c : 0x38, 0x94, hires ? 0xd4 : 0xd0);
  colours.forEach((c, i) => cop.push(0x180 + i * 2, c));
  cop.push(0xffff, 0xfffe);
  cop.forEach((w, i) => { m.chip[0x3f000 + i * 2] = w >> 8; m.chip[0x3f001 + i * 2] = w & 0xff; });
  m.pokeWord(0xdff080, 0x3);
  m.pokeWord(0xdff082, 0xf000);
  m.pokeWord(0xdff088, 0);
  m.runFrame(); m.runFrame(); m.runFrame();
}
{
  const pal = [0x000, 0xf00, 0x0f0, 0x00f, 0xff0, 0x0ff, 0xf0f, 0xfff, 0x111, 0x222, 0x333, 0x444, 0x555, 0x666, 0x777, 0x888, 0x999, 0xaaa, 0xbbb, 0xccc, 0xddd, 0xeee, 0x123, 0x234, 0x345, 0x456, 0x567, 0x678, 0x789, 0x89a, 0x9ab, 0xabc];
  {
    const m = new Amiga();
    screen(m, { bplcon0: 0x1200, colours: pal, planes: [[[0x8001]]] });
    check('planes: 1 plane, lores', m.pixel(0, 0) === rgb(0xf00) && m.pixel(1, 0) === rgb(0) && m.pixel(15, 0) === rgb(0xf00) && m.pixel(0, 1) === rgb(0) && m.pixel(-1, 0) === rgb(0), [0, 1, 15].map((x) => hex(m.pixel(x, 0))).join(' '));
    check('planes: the window ends at x 320, y 256', m.pixel(320, 0) === rgb(0) && m.pixel(0, 256) === rgb(0));
  }
  {
    const m = new Amiga();
    // pixel 0: colour 21 (planes 1, 3, 5), pixel 1: 10 (planes 2 and 4)
    screen(m, { bplcon0: 0x5200, colours: pal, planes: [[[0x8000]], [[0x4000]], [[0x8000]], [[0x4000]], [[0x8000]]] });
    check('planes: 5 planes, 32 colours', m.pixel(0, 0) === rgb(pal[21]) && m.pixel(1, 0) === rgb(pal[10]) && m.pixel(2, 0) === rgb(0), [0, 1].map((x) => hex(m.pixel(x, 0))).join(' '));
  }
  {
    const m = new Amiga();
    // Extra Half-Brite: pixel 0 colour 33 (half of colour 1), pixel 1 colour 39 (half of 7)
    screen(m, { bplcon0: 0x6200, colours: pal, planes: [[[0xc000]], [[0x4000]], [[0x4000]], [[0]], [[0]], [[0xc000]]] });
    check('planes: Extra Half-Brite', m.pixel(0, 0) === rgb(0x700) && m.pixel(1, 0) === rgb(0x777) && m.pixel(2, 0) === rgb(0), [0, 1].map((x) => hex(m.pixel(x, 0))).join(' '));
  }
  {
    const m = new Amiga();
    // HAM6: pixel 0 colour 1 ($F00), 1 blue = $F, 2 green = 8, 3 red = 0, 4 colour 2
    // planes 1-4 the value, 5-6 the control (01 blue, 10 red, 11 green)
    const px = [[1, 0], [15, 1], [8, 3], [0, 2], [2, 0]];
    const planes = [0, 1, 2, 3, 4, 5].map((p) => [[px.reduce((w, [v, c], x) => w | ((((p < 4 ? v >> p : c >> (p - 4)) & 1)) << (15 - x)), 0)]]);
    screen(m, { bplcon0: 0x6a00, colours: pal, planes });
    const got = [0, 1, 2, 3, 4].map((x) => m.pixel(x, 0));
    check('planes: HAM6', got[0] === rgb(0xf00) && got[1] === rgb(0xf0f) && got[2] === rgb(0xf8f) && got[3] === rgb(0x08f) && got[4] === rgb(0x0f0), got.map((c) => hex(c)).join(' '));
  }
  {
    const m = new Amiga();
    screen(m, { bplcon0: 0xa200, colours: pal, hires: true, planes: [[[0xa000]], [[0x6000]]] });
    const got = [0, 1, 2, 3].map((x) => m.pixelHires(x, 0));
    check('planes: hires, 2 planes', got[0] === rgb(pal[1]) && got[1] === rgb(pal[2]) && got[2] === rgb(pal[3]) && got[3] === rgb(0) && m.pixelHires(639, 0) === rgb(0) && m.pixelHires(640, 0) === rgb(0), got.map((c) => hex(c)).join(' '));
  }
  {
    // dual playfield: playfield 1 (plane 1) at pixels 0-1, playfield 2 (plane 2) at 1-2
    for (const pri of [0, 0x40]) {
      const m = new Amiga();
      screen(m, { bplcon0: 0x2600, bplcon2: pri, colours: pal, planes: [[[0xc000]], [[0x6000]]] });
      const got = [0, 1, 2, 3].map((x) => m.pixel(x, 0));
      const mid = pri ? pal[9] : pal[1];
      check(`planes: dual playfield, playfield ${pri ? 2 : 1} in front`, got[0] === rgb(pal[1]) && got[1] === rgb(mid) && got[2] === rgb(pal[9]) && got[3] === rgb(0), got.map((c) => hex(c)).join(' '));
    }
  }
  {
    // fine scroll: odd planes 3 pixels on, even planes 5
    const m = new Amiga();
    screen(m, { bplcon0: 0x2200, bplcon1: 0x53, colours: pal, planes: [[[0x8000]], [[0x8000]]] });
    const got = [2, 3, 4, 5, 6].map((x) => m.pixel(x, 0));
    check('planes: BPLCON1 scrolls each playfield', got[0] === rgb(0) && got[1] === rgb(pal[1]) && got[2] === rgb(0) && got[3] === rgb(pal[2]) && got[4] === rgb(0), got.map((c) => hex(c)).join(' '));
  }
  {
    // a modulo of 40: line 1 from byte 80, not 40
    const m = new Amiga();
    screen(m, { bplcon0: 0x1200, mod: 40, colours: pal, planes: [[[0x8000]]] });
    m.chip[0x40000 + 40] = 0x80; m.chip[0x40000 + 80] = 0x40;
    m.runFrame();
    check('planes: the modulo added after each line', m.pixel(0, 0) === rgb(pal[1]) && m.pixel(0, 1) === rgb(0) && m.pixel(1, 1) === rgb(pal[1]), [hex(m.pixel(0, 1)), hex(m.pixel(1, 1))].join(' '));
  }
  {
    // interlace: the frame twice as tall, long and short frames' lines on even and odd rows
    const m = new Amiga();
    screen(m, { bplcon0: 0x1204, colours: pal, planes: [[[0x8000], [0]]] });
    m.runFrame();
    const lofs = [];
    for (let i = 0; i < 4; i++) { m.runFrame(); lofs.push(m.agnus.lof); }
    check('interlace: 574 rows, LOF taking turns', m.screenshot().height === 574 && lofs.join('') !== '1111' && new Set(lofs).size === 2, lofs.join(''));
  }
}

// ---------------------------------------------------------------- the CPU's slots
// 1000 chip accesses' worth of code in chip RAM (each MOVE.W (a0),d1: its prefetch and its read)
// timed from line $40 with VHPOSR, under 4 and 6 lores planes and 4 hires: 114 even slots a
// line, minus the planes' in the 160 colour clocks of the fetch ($38-$D7): 57, 37 and 17
// instructions a line
const timing = (bplcon0) => `
	segment code
	lea	$dff000,a5
	move.w	#$7fff,$96(a5)
	move.w	#${bplcon0},$100(a5)
	move.w	#$2c81,$8e(a5)
	move.w	#$2cc1,$90(a5)
	move.w	#$38,$92(a5)
	move.w	#$d0,$94(a5)
	lea	$70000,a0
	move.w	#$8300,$96(a5)
.w:	move.l	4(a5),d0
	and.l	#$1ff00,d0
	cmp.l	#$4000,d0
	bne	.w
	move.w	6(a5),d6
${'	move.w	(a0),d1\n'.repeat(1000)}	move.w	6(a5),d7
	move.w	d6,t0
	move.w	d7,t1
.l:	bra	.l
	segment bss
t0:	ds.w	1
t1:	ds.w	1
`;
for (const [con, want, what] of [['$4200', 57, '4 lores planes'], ['$6200', 37, '6 lores planes'], ['$c200', 17, '4 hires planes']]) {
  const t = await start(timing(con), { opts: { slow: 0 } });
  t.run(3);
  const a = t.m.peekWord(t.at('t0')), b = t.m.peekWord(t.at('t1'));
  const cck = ((b >> 8) - (a >> 8)) * 227 + ((b & 0xff) - (a & 0xff));
  const perLine = 1000 / (cck / 227);
  check(`slots: ${what}, ${want} chip-RAM instructions a line`, Math.abs(perLine - want) < 1.5, `${perLine.toFixed(2)} (${cck} colour clocks)`);
}

// ---------------------------------------------------------------- the CIAs
{
  // CIA-B timer A every 7094 E clocks (100 Hz), counted by a level 6 handler, for 100 frames
  const t = await start(`
	segment code
	lea	$dff000,a5
	move.l	#level6,$78.w
	move.b	#$96,$bfd400		; latch 7094 - 1 = $1BB5
	move.b	#$1b,$bfd500
	move.b	#$b5,$bfd400
	move.b	#$11,$bfde00		; continuous, loaded, started
	move.b	#$81,$bfdd00		; timer A's interrupt on
.l:	bra	.l
level6:	move.b	$bfdd00,d0
	btst	#0,d0
	beq	.x
	addq.l	#1,count
.x:	move.w	#$2000,$dff09c
	rte
	segment bss
count:	ds.l	1
`);
  const c0 = t.m.cpu.cycles;
  t.run(100);
  const n = t.m.peekLong(t.at('count'));
  const want = (t.m.cpu.cycles - c0) / 10 / 7094;
  check('CIA-B timer A: interrupts at its rate', Math.abs(n - want) <= 1.5, `${n}, want ${want.toFixed(1)}`);
  // TOD: CIA-A counts frames, CIA-B lines
  const todA = t.m.ciaA.tod, todB = t.m.ciaB.tod;
  t.run(10);
  check('TOD: CIA-A a frame, CIA-B a line', t.m.ciaA.tod - todA === 10 && t.m.ciaB.tod - todB === 3130, `${t.m.ciaA.tod - todA} ${t.m.ciaB.tod - todB}`);
}
{
  // one-shot timer B, polled: started by writing its high byte, stopped after one underflow
  const t = await start(`
	segment code
	move.b	#$08,$bfdf00		; CRB one-shot
	move.b	#100,$bfd600
	move.b	#0,$bfd700		; starts it
.w:	btst	#0,$bfdf00
	bne	.w
	move.b	$bfdd00,d0
	move.b	d0,icr
	move.b	$bfdf00,crb
	moveq	#0,d0
	rts
	segment bss
icr:	ds.b	1
crb:	ds.b	1
`);
  t.run(2);
  check('CIA-B timer B one-shot: started by its high byte, stopped, ICR bit 1', t.m.peek(t.at('icr')) === 0x02 && (t.m.peek(t.at('crb')) & 1) === 0, `${hex(t.m.peek(t.at('icr')), 2)} ${hex(t.m.peek(t.at('crb')), 2)}`);
}

// ---------------------------------------------------------------- the keyboard
const keyboardProg = (wait) => `
	segment code
	move.l	#level2,$68.w
	move.w	#$c008,$dff09a
.l:	bra	.l
level2:	movem.l	d0-d1/a0,-(sp)
	move.b	$bfed01,d0
	btst	#3,d0
	beq	.x
	move.b	$bfec01,d0
	not.b	d0
	ror.b	#1,d0
	move.w	n,d1
	lea	keys,a0
	move.b	d0,(a0,d1.w)
	addq.w	#1,n
	bset	#6,$bfee01		; KDAT low
	move.w	#${wait},d1
.w:	dbf	d1,.w
	bclr	#6,$bfee01
.x:	move.w	#$0008,$dff09c
	movem.l	(sp)+,d0-d1/a0
	rte
	segment bss
n:	ds.w	1
keys:	ds.b	32
`;
{
  const t = await start(keyboardProg(80));
  t.run(1);
  t.m.key('KeyA', true); t.m.key('KeyA', false); t.m.key('Space', true);
  t.run(5);
  const n = t.m.peekWord(t.at('n'));
  const keys = Array.from({ length: n }, (_, i) => t.m.peek(t.at('keys') + i));
  check('keyboard: raw codes down and up, after each handshake', keys.join(',') === [0x20, 0xa0, 0x40].join(','), keys.map((k) => hex(k, 2)).join(' '));
  check('keyboard: the handshake long enough', t.m.keyboard.handshakes === 3 && t.m.keyboard.lastHandshakeUs >= 85, `${t.m.keyboard.lastHandshakeUs.toFixed(1)} us`);
}
{
  // a handshake too short: not seen; 143 ms later the keyboard is out of step, sends 1 bits
  // until a handshake comes (the next SDR byte decodes as $FF), then $F9 and the code again
  const t = await start(keyboardProg(2));
  t.run(1);
  t.m.key('KeyB', true);
  t.run(5);
  const n1 = t.m.peekWord(t.at('n'));
  t.run(60);
  const n = t.m.peekWord(t.at('n'));
  const keys = Array.from({ length: n }, (_, i) => t.m.peek(t.at('keys') + i));
  check('keyboard: a short handshake not seen', n1 === 1 && t.m.keyboard.lastHandshakeUs < 85, `${n1} ${t.m.keyboard.lastHandshakeUs}`);
  check('keyboard: out of step after 143 ms, $FF', keys[0] === 0x35 && keys[1] === 0xff, keys.map((k) => hex(k, 2)).join(' '));
}
{
  // the system's own handler answers the keyboard while a program doesn't take it over
  const t = await start(`
	segment code
.l:	bra	.l
`);
  for (let i = 0; i < 5; i++) { t.m.key('KeyC', true); t.m.key('KeyC', false); }
  t.run(10);
  check('keyboard: the system\'s handler hands shakes', t.m.keyboard.sent === 10 && t.m.keyboard.handshakes === 10, `${t.m.keyboard.sent} ${t.m.keyboard.handshakes}`);
}

// ---------------------------------------------------------------- the joystick and mouse
{
  const t = await start(`
	segment code
.l:	move.w	$dff00c,joy1
	move.w	$dff00a,joy0
	move.b	$bfe001,pra
	move.w	$dff016,pot
	bra	.l
	segment bss
joy1:	ds.w	1
joy0:	ds.w	1
pra:	ds.b	1
	even
pot:	ds.w	1
`);
  const read = () => { t.run(1); return { j1: t.m.peekWord(t.at('joy1')), j0: t.m.peekWord(t.at('joy0')), pra: t.m.peek(t.at('pra')), pot: t.m.peekWord(t.at('pot')) }; };
  const dirs = (v) => { const r = (v >> 1) & 1, l = (v >> 9) & 1; return { right: r, left: l, down: r ^ (v & 1), up: l ^ ((v >> 8) & 1) }; };
  let s = read();
  check('joystick: nothing pressed', (s.j1 & 0x0303) === 0 && (s.pra & 0xc0) === 0xc0 && (s.pot & 0x5500) === 0x5500, `${hex(s.j1, 4)} ${hex(s.pra, 2)} ${hex(s.pot, 4)}`);
  const want = [[JOY.UP, 'up'], [JOY.DOWN, 'down'], [JOY.LEFT, 'left'], [JOY.RIGHT, 'right']];
  let ok = true;
  for (const [b, name] of want) {
    t.m.setJoystick(b);
    const d = dirs(read().j1);
    for (const k of ['up', 'down', 'left', 'right']) if (d[k] !== (k === name ? 1 : 0)) ok = false;
  }
  t.m.setJoystick(JOY.UP | JOY.RIGHT);
  const d = dirs(read().j1);
  check('joystick: each direction by the HRM\'s bits, and diagonals', ok && d.up && d.right && !d.down && !d.left);
  t.m.setJoystick(JOY.FIRE1 | JOY.FIRE2);
  s = read();
  check('joystick: fire on CIA-A bit 7, the second button on POTGOR bit 14', (s.pra & 0x80) === 0 && (s.pra & 0x40) === 0x40 && (s.pot & 0x4000) === 0, `${hex(s.pra, 2)} ${hex(s.pot, 4)}`);
  t.m.setJoystick(0);
  t.m.moveMouse(5, -3, 1);
  s = read();
  check('mouse: counters moved, the left button on bit 6', (s.j0 & 0xff) === 5 && (s.j0 >> 8) === 0xfd && (s.pra & 0x40) === 0, `${hex(s.j0, 4)} ${hex(s.pra, 2)}`);
  t.m.setMouse(10, 10, 2);
  t.m.setMouse(12, 9, 2);
  s = read();
  check('mouse: setMouse moves by the difference, the right button on POTGOR bit 10', (s.j0 & 0xff) === 7 && (s.j0 >> 8) === 0xfc && (s.pot & 0x0400) === 0, `${hex(s.j0, 4)} ${hex(s.pot, 4)}`);
}

// ---------------------------------------------------------------- dos.library
{
  const t = await start(`
	segment code
	move.l	4.w,a6
	lea	dosname(pc),a1
	moveq	#33,d0
	jsr	-552(a6)
	move.l	d0,a6
	jsr	-60(a6)			; Output
	move.l	d0,d1
	move.l	#hello,d2
	moveq	#6,d3
	jsr	-48(a6)			; Write
	move.l	#fname,d1
	move.l	#1006,d2
	jsr	-30(a6)			; Open new
	move.l	d0,d7
	beq	.fail
	move.l	d7,d1
	move.l	#hello,d2
	moveq	#10,d3
	jsr	-48(a6)
	move.l	d7,d1
	jsr	-36(a6)			; Close
	move.l	#fname,d1
	move.l	#1005,d2
	jsr	-30(a6)			; Open old
	move.l	d0,d7
	beq	.fail
	move.l	d7,d1
	moveq	#4,d2
	moveq	#-1,d3
	jsr	-66(a6)			; Seek to 4
	move.l	d7,d1
	move.l	#buf,d2
	moveq	#20,d3
	jsr	-42(a6)			; Read
	move.l	d0,got
	move.l	d7,d1
	jsr	-36(a6)
	move.l	#nofile,d1
	move.l	#1005,d2
	jsr	-30(a6)
	move.l	d0,missing
	jsr	-132(a6)		; IoErr
	move.l	d0,err
	move.l	#infile,d1
	moveq	#-2,d2
	jsr	-84(a6)			; Lock
	move.l	d0,d1
	beq	.fail
	jsr	-90(a6)			; UnLock
	move.l	#infile,d1
	jsr	-72(a6)			; DeleteFile
	moveq	#1,d1
	jsr	-198(a6)		; Delay 1
	move.l	a6,a1
	move.l	4.w,a6
	jsr	-414(a6)
	moveq	#0,d0
	rts
.fail:	moveq	#10,d0
	rts
dosname: dc.b	'dos.library',0
hello:	dc.b	'hello',10,'abcd'
fname:	dc.b	'RAM:dir/Out.dat',0
nofile:	dc.b	'nothing',0
infile:	dc.b	'DH0:in.txt',0
	even
	segment bss
got:	ds.l	1
missing: ds.l	1
err:	ds.l	1
buf:	ds.b	20
`, { files: { 'IN.TXT': new Uint8Array([1, 2, 3]) } });
  let written = [];
  t.m.onFileWrite = (n) => written.push(n);
  let out = '';
  t.m.onConsole = (s) => { out += s; };
  t.run(5);
  const f = t.m.files.get('DIR/OUT.DAT');
  const buf = String.fromCharCode(...Array.from({ length: 6 }, (_, i) => t.m.peek(t.at('buf') + i)));
  check('dos: the program ended well', t.m.exited && t.m.exitCode === 0 && t.m.exitCheck === null, `${t.m.exitCode} ${t.m.exitCheck} ${t.m.error}`);
  check('dos: Write to Output() on the console', out === 'hello\n' && t.m.console === 'hello\n', JSON.stringify(out));
  check('dos: a file written', f && f.length === 10 && String.fromCharCode(...f) === 'hello\nabcd' && written.includes('DIR/OUT.DAT'));
  check('dos: read back after a Seek', t.m.peekLong(t.at('got')) === 6 && buf === 'o\nabcd', JSON.stringify(buf));
  check('dos: a missing file, IoErr 205', t.m.peekLong(t.at('missing')) === 0 && t.m.peekLong(t.at('err')) === 205);
  check('dos: Lock, UnLock, DeleteFile', !t.m.files.has('IN.TXT') && written.includes('IN.TXT'));
}

// ---------------------------------------------------------------- the floppy's motor, strictDos
// A Lock on the floppy starts its motor (CIA-B's PRB bit 7 low); the system stops it 2 seconds
// later from its frame interrupt, but only while multitasking runs: under Forbid it runs on.
// With strictDos, a dos call made in the supervisor's mode stops the run, naming why.
const motorProg = (forbid) => `
	segment code
	move.l	4.w,a6
	lea	dosname(pc),a1
	moveq	#0,d0
	jsr	-552(a6)
	move.l	d0,a5
	exg	a5,a6
	move.l	#fname,d1
	moveq	#-2,d2
	jsr	-84(a6)			; Lock (the floppy)
	move.l	d0,d1
	jsr	-90(a6)			; UnLock
	move.b	$bfd100,on
	exg	a5,a6
	${forbid ? 'jsr	-132(a6)		; Forbid' : ''}
	exg	a5,a6
	move.l	#150,d1
	jsr	-198(a6)		; Delay 3 seconds
	move.b	$bfd100,off
	exg	a5,a6
	${forbid ? 'jsr	-138(a6)		; Permit' : ''}
	move.l	a5,a1
	jsr	-414(a6)		; CloseLibrary
	moveq	#0,d0
	rts
dosname: dc.b	'dos.library',0
fname:	dc.b	'game.dat',0
	even
	segment bss
on:	ds.b	1
off:	ds.b	1
`;
{
  const t = await start(motorProg(false));
  t.run(200);
  check('motor: on after a Lock on the floppy, off 2 seconds later', t.m.exited && !(t.m.peek(t.at('on')) & 0x80) && (t.m.peek(t.at('off')) & 0x80) && t.m.exitCheck === null, `${hex(t.m.peek(t.at('on')), 2)} ${hex(t.m.peek(t.at('off')), 2)} ${t.m.exitCheck} ${t.m.error}`);
  const f = await start(motorProg(true));
  f.run(200);
  check('motor: runs on while multitasking is stopped (Forbid)', f.m.exited && !(f.m.peek(f.at('off')) & 0x80), `${hex(f.m.peek(f.at('off')), 2)} ${f.m.error}`);
  const s = await start(motorProg(true));
  s.m.os.strictDos = true;
  s.run(200);
  check('strictDos: Delay under Forbid stops the run, naming it', /dos\.library Delay called with the system stopped: multitasking stopped \(Forbid\)/.test(String(s.m.error)), String(s.m.error));
  const u = await start(`
	segment code
	move.l	4.w,a6
	jsr	-150(a6)		; SuperState
	move.l	d0,d7
	lea	dosname(pc),a1
	moveq	#0,d0
	jsr	-552(a6)
	move.l	d0,a6
	move.l	#fname,d1
	moveq	#-2,d2
	jsr	-84(a6)			; Lock, in the supervisor's mode
	rts
dosname: dc.b	'dos.library',0
fname:	dc.b	'RAM:x',0
	even
`);
  u.m.os.strictDos = true;
  u.run(5);
  check("strictDos: a call in the supervisor's mode stops the run", /dos\.library Lock called with the system stopped: in the supervisor's mode/.test(String(u.m.error)), String(u.m.error));
}

// ---------------------------------------------------------------- the Workbench start
const wbProg = (reply) => `
	segment code
	move.l	4.w,a6
	sub.l	a1,a1
	jsr	-294(a6)		; FindTask(0)
	move.l	d0,a4
	tst.l	172(a4)			; pr_CLI
	bne	.cli
	lea	92(a4),a0
	jsr	-384(a6)		; WaitPort
	lea	92(a4),a0
	jsr	-306-66(a6)		; GetMsg
	move.l	d0,msg
	move.l	d0,a0
	move.l	36(a0),a1		; sm_ArgList
	move.l	4(a1),name
	jsr	-132(a6)		; Forbid
	${reply ? 'move.l	msg,a1\n	jsr	-378(a6)		; ReplyMsg' : ''}
	moveq	#0,d0
	rts
.cli:	moveq	#5,d0
	rts
	segment bss
msg:	ds.l	1
name:	ds.l	1
`;
{
  const t = await start(wbProg(true), { workbench: true });
  t.run(2);
  const name = t.m.peekLong(t.at('name'));
  check('workbench: pr_CLI 0, WBStartup at pr_MsgPort with the name, replied', t.m.exited && t.m.exitCode === 0 && t.m.exitCheck === null && t.m.peekLong(t.at('msg')) !== 0 && String.fromCharCode(...[0, 1, 2, 3].map((i) => t.m.peek(name + i))) === 'TEST', `${t.m.exitCode} ${t.m.exitCheck}`);
  const t2 = await start(wbProg(false), { workbench: true });
  t2.run(2);
  check('workbench: not replied, the exit check says so', /WBStartup/.test(t2.m.exitCheck || '') && /Forbid/.test(t2.m.exitCheck || ''), `${t2.m.exitCheck}`);
  const t3 = await start(wbProg(true));
  t3.run(2);
  check('workbench: started from the Shell, pr_CLI set', t3.m.exitCode === 5);
}

// ---------------------------------------------------------------- crashes, calls AmigaEmu hasn't
{
  const t = await start(`
	segment code
	nop
	dc.w	$4afc
`);
  t.run(2);
  check('crash: illegal instruction stops the run with its PC', /illegal instruction at \$[0-9A-F]{6}/.test(t.m.error || '') && t.m.exited && t.m.cpu.halted, `${t.m.error}`);
  const t2 = await start(`
	segment code
	move.l	1(sp),d0
	move.w	1(sp),d0
`);
  t2.run(2);
  check('crash: address error', /address error/.test(t2.m.error || ''), `${t2.m.error}`);
  const t3 = await start(`
	segment code
	move.l	4.w,a6
	jsr	-90(a6)			; Alert: not done
`);
  t3.run(2);
  check('crash: a function AmigaEmu doesn\'t do named', /exec\.library function \(offset -90\) isn't one AmigaEmu does/.test(t3.m.error || ''), `${t3.m.error}`);
  const t4 = await start(`
	segment code
	move.l	4.w,a6
	jsr	-636(a6)		; CacheClearU on 1.3
`);
  t4.run(2);
  check('crash: CacheClearU needs version 37', /CacheClearU.*needs version 37/.test(t4.m.error || ''), `${t4.m.error}`);
}

// ---------------------------------------------------------------- exec's other calls
{
  const t = await start(`
	segment code
	move.l	4.w,a6
	move.l	#1000,d0
	move.l	#$10002,d1		; MEMF_CHIP | MEMF_CLEAR
	jsr	-198(a6)
	move.l	d0,chipmem
	moveq	#2,d1
	jsr	-216(a6)		; AvailMem(CHIP)
	move.l	d0,avail1
	move.l	chipmem,a1
	move.l	#1000,d0
	jsr	-210(a6)		; FreeMem
	moveq	#2,d1
	jsr	-216(a6)
	move.l	d0,avail2
	jsr	-150(a6)		; SuperState
	move.l	d0,d7
	move.w	sr,d1
	move.w	d1,srs
	move.l	d7,d0
	jsr	-156(a6)		; UserState
	move.w	sr,d1
	move.w	d1,sru
	jsr	-120(a6)		; Disable
	move.w	$dff01c,ints
	jsr	-126(a6)		; Enable
	moveq	#0,d0
	rts
	segment bss
chipmem: ds.l	1
avail1:	ds.l	1
avail2:	ds.l	1
srs:	ds.w	1
sru:	ds.w	1
ints:	ds.w	1
`, { opts: { model: 'a600' } });
  t.run(2);
  const cm = t.m.peekLong(t.at('chipmem'));
  check('exec: AllocMem chip, AvailMem, FreeMem', cm > 0 && cm < 0x100000 && t.m.peekLong(t.at('avail2')) - t.m.peekLong(t.at('avail1')) === 1000, `${hex(cm)} ${t.m.peekLong(t.at('avail1'))} ${t.m.peekLong(t.at('avail2'))}`);
  check('exec: SuperState and UserState', (t.m.peekWord(t.at('srs')) & 0x2000) !== 0 && (t.m.peekWord(t.at('sru')) & 0x2000) === 0);
  check('exec: Disable turns INTEN off, Enable on, the exit clean', (t.m.peekWord(t.at('ints')) & 0x4000) === 0 && (t.m.agnus.intena & 0x4000) !== 0 && t.m.exitCheck === null, `${t.m.exitCheck}`);
}

// ---------------------------------------------------------------- save states
{
  const t = await start(takeover(false));
  t.run(4);
  const s = t.m.saveState();
  t.run(3);
  const shot = t.m.screenshot().rgba;
  const c = t.m.cpu.cycles;
  const m2 = new Amiga();
  m2.loadState(s);
  for (let i = 0; i < 3; i++) m2.runFrame();
  check('save states: the same picture and time after loading', m2.cpu.cycles === c && Buffer.compare(Buffer.from(shot), Buffer.from(m2.screenshot().rgba)) === 0);
  let threw = false;
  try { new Amiga({ model: 'a1200' }).loadState(s); } catch { threw = true; }
  check('save states: another model refused', threw);
}

tidy('api');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
