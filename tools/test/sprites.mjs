// The hardware sprites: DMA lists with one sprite and with several down the screen (the chain,
// and a sprite starting too soon after the one before), the pixels against a model, attached
// pairs, priorities against one and two playfields (BPLCON2), collisions (CLXDAT and CLXCON:
// groups, ENSP, the planes' match, cleared on read), manual mode (the CPU's SPRxDATA arming a
// sprite, SPRxCTL disarming it), hires, the DMA's slots and an early DDFSTRT taking the last
// sprites' slots, the copper reloading a pointer, and a save state part way down a sprite.
// GPL v2 or later, see LICENSE.

import { Amiga } from '../../web/js/emu/amiga.js';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 4) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const rgb = (c) => (0xff000000 | (((c & 15) * 17) << 16) | ((((c >> 4) & 15) * 17) << 8) | (((c >> 8) & 15) * 17)) >>> 0;

// a palette: 0-15 the playfield's, 16-31 the sprites'
const PAL = [0x000, 0xf00, 0x0f0, 0x00f, 0xff0, 0x0ff, 0xf0f, 0xfff, 0x111, 0x222, 0x333, 0x444, 0x555, 0x666, 0x777, 0x888,
  0x100, 0x201, 0x302, 0x403, 0x504, 0x605, 0x706, 0x807, 0x908, 0xa09, 0xb0a, 0xc0b, 0xd0c, 0xe0d, 0xf0e, 0x0f1];

const POS = (x, y) => ((y & 0xff) << 8) | ((x >> 1) & 0xff);
const CTL = (x, y, h, att = false) => (((y + h) & 0xff) << 8) | (att ? 0x80 : 0) | ((y >> 8) & 1) << 2 | (((y + h) >> 8) & 1) << 1 | (x & 1);

// a sprite list: [{ x, y, rows: [[a, b] ...], att }] (x, y: the window's pixels; HSTART $80 + x,
// VSTART $2C + y), the end words after
function list(sprites) {
  const w = [];
  for (const s of sprites) {
    const hx = 0x80 + s.x, vy = 0x2c + s.y;
    w.push(POS(hx, vy), CTL(hx, vy, s.rows.length, s.att));
    for (const [a, b] of s.rows) w.push(a, b);
  }
  w.push(0, 0);
  return w;
}

// a machine showing a screen: planes at $40000 (40 bytes a row, 256 rows each), sprite lists at
// $30000 + $800 x n, a copper list at $3F000 setting everything each frame
function screen({ bplcon0 = 0x1200, bplcon2 = 0x24, planes = [], sprites = [], hires = false, ddfstrt, clxcon = 0, model = 'a500', frames = 3, cpuSprites = null } = {}) {
  const m = new Amiga({ model });
  const row = hires ? 80 : 40;
  const size = row * 256;
  const pw = (a, v) => { m.chip[a] = (v >> 8) & 0xff; m.chip[a + 1] = v & 0xff; };
  planes.forEach((rows, p) => rows.forEach((words, y) => words.forEach((w, i) => pw(0x40000 + p * size + y * row + i * 2, w))));
  const cop = [];
  for (let p = 0; p < 6; p++) { const a = 0x40000 + p * size; cop.push(0xe0 + p * 4, a >>> 16, 0xe2 + p * 4, a & 0xffff); }
  cop.push(0x100, bplcon0, 0x102, 0, 0x104, bplcon2, 0x108, 0, 0x10a, 0, 0x098, clxcon);
  cop.push(0x8e, 0x2c81, 0x90, 0x2cc1, 0x92, ddfstrt ?? (hires ? 0x3c : 0x38), 0x94, hires ? 0xd4 : 0xd0);
  PAL.forEach((c, i) => cop.push(0x180 + i * 2, c));
  for (let n = 0; n < 8; n++) {
    const a = 0x30000 + n * 0x800;
    const ws = sprites[n] ? list(sprites[n]) : [0, 0];
    ws.forEach((w, i) => pw(a + i * 2, w));
    cop.push(0x120 + n * 4, a >>> 16, 0x122 + n * 4, a & 0xffff);
  }
  cop.push(0xffff, 0xfffe);
  cop.forEach((w, i) => pw(0x3f000 + i * 2, w));
  m.pokeWord(0xdff096, 0x7fff);
  m.pokeWord(0xdff080, 0x3);
  m.pokeWord(0xdff082, 0xf000);
  m.pokeWord(0xdff088, 0);
  m.pokeWord(0xdff096, cpuSprites ? 0x8380 : 0x83a0);
  if (cpuSprites) cpuSprites(m);
  for (let i = 0; i < frames; i++) m.runFrame();
  return m;
}

// the model: a sprite's pixel (0-3) at the window's x, y, or 0
function model(s, x, y) {
  const r = y - s.y, c = x - s.x;
  if (r < 0 || r >= s.rows.length || c < 0 || c > 15) return 0;
  const [a, b] = s.rows[r];
  return ((a >> (15 - c)) & 1) | (((b >> (15 - c)) & 1) << 1);
}

const ROWS = [[0x8001, 0x0000], [0x4002, 0x4002], [0x2004, 0xffff], [0x0000, 0x1008]];

// ---------------------------------------------------------------- one sprite, by pixel
{
  const s = { x: 40, y: 20, rows: ROWS };
  const m = screen({ sprites: [[s]] });
  let bad = 0, where = '';
  for (let y = 18; y < 26; y++) for (let x = 36; x < 60; x++) {
    const v = model(s, x, y);
    const want = v ? rgb(PAL[16 + v]) : rgb(0);
    if (m.pixel(x, y) !== want) { bad++; if (!where) where = `${x},${y}: ${hex(m.pixel(x, y), 8)} not ${hex(want, 8)}`; }
  }
  check('sprite 0: its pixels against the model, colours 17-19', bad === 0, where);
  check('HSTART $80 + x shows at window x (HSTART $80: the first pixel at DIWSTRT $81)', m.pixel(40, 20) === rgb(PAL[17]) && m.pixel(39, 20) === rgb(0));
}
{
  // each sprite pair's colours
  const sprites = [];
  for (let n = 0; n < 8; n++) sprites[n] = [{ x: 20 * n, y: 10, rows: [[0xffff, 0xffff], [0xffff, 0], [0, 0xffff]] }];
  const m = screen({ sprites });
  const got = [], want = [];
  for (let n = 0; n < 8; n++) {
    const q = n >> 1;
    got.push(m.pixel(20 * n + 2, 10), m.pixel(20 * n + 2, 11), m.pixel(20 * n + 2, 12));
    want.push(rgb(PAL[19 + q * 4]), rgb(PAL[17 + q * 4]), rgb(PAL[18 + q * 4]));
  }
  check('all 8 sprites: pair n in colours 17-19 + 4n', got.every((v, i) => v === want[i]), got.map((v) => hex(v, 8)).join(' '));
}

// ---------------------------------------------------------------- the chain: one sprite used again
{
  const a = { x: 10, y: 10, rows: ROWS }, b = { x: 100, y: 15, rows: ROWS }, c = { x: 200, y: 100, rows: ROWS };
  const m = screen({ sprites: [[a, b, c]] });
  const at = (s) => m.pixel(s.x, s.y) === rgb(PAL[17]) && m.pixel(s.x + 2, s.y + 2) === rgb(PAL[19]);
  check('the chain: three sprites from one list, the second a line after the first ends', at(a) && at(b) && at(c), [a, b, c].map((s) => hex(m.pixel(s.x, s.y), 8)).join(' '));
  check('the chain: nothing between them', m.pixel(10, 14) === rgb(0) && m.pixel(100, 14) === rgb(0) && m.pixel(100, 19) === rgb(0));
  const d = { x: 10, y: 10, rows: ROWS }, e = { x: 100, y: 14, rows: ROWS };
  const m2 = screen({ sprites: [[d, e]] });
  check('the chain: a sprite starting on the line the one before ends (no line between) isn\'t shown', m2.pixel(10, 10) === rgb(PAL[17]) && m2.pixel(100, 14) === rgb(0) && m2.pixel(103, 16) === rgb(0), hex(m2.pixel(100, 14), 8));
  // dozens down the screen on all 8
  const sprites = [];
  for (let n = 0; n < 8; n++) { sprites[n] = []; for (let k = 0; k < 40; k++) sprites[n].push({ x: n * 36 + (k & 1) * 8, y: k * 6, rows: [[0xc000, 0], [0xc000, 0], [0xc000, 0], [0xc000, 0], [0xc000, 0]] }); }
  const m3 = screen({ sprites });
  let ok = 0;
  for (let n = 0; n < 8; n++) for (let k = 0; k < 40; k++) if (m3.pixel(n * 36 + (k & 1) * 8, k * 6 + 2) === rgb(PAL[17 + (n >> 1) * 4])) ok++;
  check('320 sprites on the screen: 40 on each of the 8, 6 lines apart', ok === 320, `${ok}`);
}

// ---------------------------------------------------------------- attached pairs
{
  const even = { x: 50, y: 30, rows: [[0xaaaa, 0xcccc]] }, odd = { x: 50, y: 30, rows: [[0xf0f0, 0xff00]], att: true };
  const m = screen({ sprites: [[even], [odd]] });
  let ok = true, s = [];
  for (let c = 0; c < 16; c++) {
    const v = model(even, 50 + c, 30) | (model(odd, 50 + c, 30) << 2);
    const want = v ? rgb(PAL[16 + v]) : rgb(0);
    if (m.pixel(50 + c, 30) !== want) { ok = false; s.push(`${c}: ${hex(m.pixel(50 + c, 30), 8)} not ${hex(want, 8)}`); }
  }
  check('attached sprites 0 and 1: 15 colours from 17-31', ok, s.join(', '));
  const odd2 = { ...odd, att: false };
  const m2 = screen({ sprites: [[even], [odd2]] });
  check('not attached: sprite 0 in front of sprite 1, both in pair 0\'s colours', m2.pixel(50, 30) === rgb(PAL[19]) && m2.pixel(52, 30) === rgb(PAL[17]) && m2.pixel(53, 30) === rgb(PAL[19]), [50, 52, 53].map((x) => hex(m2.pixel(x, 30), 8)).join(' '));
  const e3 = { x: 80, y: 30, rows: [[0x0000, 0x0000]] }, o3 = { x: 80, y: 30, rows: [[0x8000, 0x0000]], att: true };
  const m3 = screen({ sprites: [[e3], [o3]] });
  check('attached: the odd sprite alone is colour 20', m3.pixel(80, 30) === rgb(PAL[20]), hex(m3.pixel(80, 30), 8));
  // attached on pair 2 (sprites 4 and 5), the odd sprite clear under half the even one: the
  // even sprite's pens are still colours 17-19 there (an attached pair is one 4-bit sprite)
  const e5 = { x: 120, y: 30, rows: [[0xffff, 0xff00]] }, o5 = { x: 120, y: 30, rows: [[0x00ff, 0x0000]], att: true };
  const m5 = screen({ sprites: [[], [], [], [], [e5], [o5]] });
  let ok5 = true; const s5 = [];
  for (let c = 0; c < 16; c++) {
    const v = model(e5, 120 + c, 30) | (model(o5, 120 + c, 30) << 2);
    const want = v ? rgb(PAL[16 + v]) : rgb(0);
    if (m5.pixel(120 + c, 30) !== want) { ok5 = false; s5.push(`${c}: ${hex(m5.pixel(120 + c, 30), 8)} not ${hex(want, 8)}`); }
  }
  check('attached sprites 4 and 5: colours 17-31, the even sprite alone in 17-19', ok5, s5.join(', '));
  // two pairs in front of each other: pair 0 in front of pair 1
  const m4 = screen({ sprites: [[{ x: 60, y: 40, rows: [[0x8000, 0]] }], [], [{ x: 60, y: 40, rows: [[0xc000, 0]] }]] });
  check('sprite 0 in front of sprite 2', m4.pixel(60, 40) === rgb(PAL[17]) && m4.pixel(61, 40) === rgb(PAL[21]));
}

// ---------------------------------------------------------------- priorities (BPLCON2)
{
  // plane 1 set at x 0-15 of rows 0-63: colour 1
  const planes = [Array.from({ length: 64 }, () => [0xffff])];
  const spr = [[{ x: 8, y: 5, rows: [[0xffff, 0]] }], [], [{ x: 8, y: 7, rows: [[0xffff, 0]] }]];
  const front = (con2) => { const m = screen({ planes, sprites: spr, bplcon2: con2 }); return [m.pixel(9, 5) === rgb(PAL[17]), m.pixel(9, 7) === rgb(PAL[21])]; };
  const r = [0, 1, 2, 4].map((v) => front(v << 3));
  check('one playfield, PF2P 0: the playfield in front of every sprite', !r[0][0] && !r[0][1]);
  check('one playfield, PF2P 1: pair 0 in front, pair 1 behind', r[1][0] && !r[1][1]);
  check('one playfield, PF2P 2 and 4: pairs 0 and 1 in front', r[2][0] && r[2][1] && r[3][0] && r[3][1]);
  check('one playfield: PF1P doesn\'t count', front(4)[0] === false);
  const m = screen({ planes, sprites: spr, bplcon2: 0 });
  check('a sprite behind the playfield shows where the playfield is colour 0', m.pixel(17, 5) === rgb(PAL[17]) && m.pixel(15, 5) === rgb(PAL[1]));
  // dual playfield: plane 1 (PF1) at x 0-15, plane 2 (PF2) at x 16-31; a sprite across both
  const dual = [Array.from({ length: 64 }, () => [0xffff, 0]), Array.from({ length: 64 }, () => [0, 0xffff])];
  const s2 = [[{ x: 8, y: 5, rows: [[0xffff, 0]] }]];
  const d = (con2) => { const mm = screen({ planes: dual, bplcon0: 0x2600, sprites: s2, bplcon2: con2 }); return [mm.pixel(9, 5) === rgb(PAL[17]), mm.pixel(17, 5) === rgb(PAL[17])]; };
  const a = d(0x01), b = d(0x08), c = d(0x24), e = d(0);
  check('dual playfield: PF1P 1 puts pair 0 in front of playfield 1 only', a[0] && !a[1]);
  check('dual playfield: PF2P 1 puts pair 0 in front of playfield 2 only', !b[0] && b[1]);
  check('dual playfield: $24 in front of both, 0 behind both', c[0] && c[1] && !e[0] && !e[1]);
}

// ---------------------------------------------------------------- collisions
{
  const clx = (m) => m.peekWord(0xdff00e) & 0x7fff;
  const over = screen({ sprites: [[{ x: 20, y: 20, rows: [[0x0180, 0]] }], [], [{ x: 28, y: 20, rows: [[0x8000, 0]] }]], frames: 2, clxcon: 0x0fc0 });
  check('CLXDAT: sprite 0 touches sprite 2 (bit 9)', (clx(over) & 0x0200) !== 0, hex(clx(over)));
  const apart = screen({ sprites: [[{ x: 20, y: 20, rows: [[0x0180, 0]] }], [], [{ x: 29, y: 20, rows: [[0x8000, 0]] }]], frames: 2, clxcon: 0x0fc0 });
  check('CLXDAT: sprites a pixel apart don\'t', (clx(apart) & 0x7e00) === 0, hex(clx(apart)));
  const v = over.peekWord(0xdff00e);
  const r1 = over.read16(0xdff00e), r2 = over.read16(0xdff00e);
  check('CLXDAT is cleared when read', (r1 & 0x0200) !== 0 && (r2 & 0x7fff) === 0, `${hex(v)} ${hex(r1)} ${hex(r2)}`);
  const s1s2 = [[], [{ x: 20, y: 20, rows: [[0x8000, 0]] }], [{ x: 20, y: 20, rows: [[0x8000, 0]] }]];
  const noEnsp = screen({ sprites: s1s2, frames: 2, clxcon: 0x0fc0 }), ensp = screen({ sprites: s1s2, frames: 2, clxcon: 0x1fc0 });
  check('an odd sprite collides only with ENSP1 set', (clx(noEnsp) & 0x0200) === 0 && (clx(ensp) & 0x0200) !== 0, `${hex(clx(noEnsp))} ${hex(clx(ensp))}`);
  // the playfield: plane 1 set at x 0-15; CLXCON enables plane 1, matching 1
  const planes = [Array.from({ length: 64 }, () => [0xffff])];
  const on = screen({ planes, sprites: [[{ x: 10, y: 5, rows: [[0x8000, 0]] }], [], [], [], [], [], [{ x: 40, y: 5, rows: [[0x8000, 0]] }]], frames: 2, clxcon: 0x0041 });
  check('CLXDAT: sprite 0 over plane 1 (odd planes, bit 1), sprite 6 over nothing', (clx(on) & 0x001e) === 0x0002, hex(clx(on)));
  const match0 = screen({ planes, sprites: [[{ x: 10, y: 5, rows: [[0x8000, 0]] }], [], [], [], [], [], [{ x: 40, y: 5, rows: [[0x8000, 0]] }]], frames: 2, clxcon: 0x0040 });
  check('CLXDAT: matching plane 1 = 0 finds sprite 6 instead', (clx(match0) & 0x001e) === 0x0010, hex(clx(match0)));
  const none = screen({ planes, sprites: [[{ x: 40, y: 5, rows: [[0x8000, 0]] }]], frames: 2, clxcon: 0 });
  check('CLXDAT: with no planes enabled every sprite pixel touches both playfields', (clx(none) & 0x0023) === 0x0023, hex(clx(none)));
  const pp = screen({ planes: [Array.from({ length: 4 }, () => [0x8000]), Array.from({ length: 4 }, () => [0x8000])], bplcon0: 0x2200, frames: 2, clxcon: 0x00c3 });
  check('CLXDAT bit 0: the odd planes against the even ones', (clx(pp) & 1) === 1, hex(clx(pp)));
}

// ---------------------------------------------------------------- manual mode
{
  const m = screen({
    frames: 2, cpuSprites: (mm) => {
      mm.pokeWord(0xdff140, POS(0x80 + 30, 0)); mm.pokeWord(0xdff142, 0); mm.pokeWord(0xdff146, 0x0000); mm.pokeWord(0xdff144, 0xf000);
    },
  });
  check('manual mode: SPRxDATA written by the CPU shows on every line of the window', m.pixel(30, 0) === rgb(PAL[17]) && m.pixel(33, 100) === rgb(PAL[17]) && m.pixel(34, 100) === rgb(0) && m.pixel(30, 255) === rgb(PAL[17]));
  check('manual mode: not outside the window', m.pixel(30, -2) === rgb(0) && m.pixel(30, 256) === rgb(0));
  m.pokeWord(0xdff142, 0);
  m.runFrame(); m.runFrame();
  check('manual mode: SPRxCTL disarms it', m.pixel(30, 100) === rgb(0));
}

// ---------------------------------------------------------------- hires, slots, the copper
{
  const m = screen({ hires: true, bplcon0: 0x9200, sprites: [[{ x: 10, y: 5, rows: [[0xa000, 0]] }]] });
  check('hires: a sprite pixel is two hires pixels', m.pixelHires(20, 5) === rgb(PAL[17]) && m.pixelHires(21, 5) === rgb(PAL[17]) && m.pixelHires(22, 5) === rgb(0) && m.pixelHires(24, 5) === rgb(PAL[17]));
  // the DMA's slots: the colour clocks at which each pointer moves on a line with data
  const t = screen({ sprites: Array.from({ length: 8 }, () => [{ x: 0, y: 10, rows: [[1, 1], [1, 1], [1, 1]] }]), frames: 1 });
  const ag = t.agnus;
  while (!(ag.vpos === 0x2c + 11 && ag.hpos === 0)) { ag.slot(false); ag.advance(); }
  const seen = [];
  let last = Array.from(t.sprites.pt);
  for (let h = 0; h < 0x40; h++) {
    ag.slot(false); ag.advance();
    t.sprites.pt.forEach((p, n) => { if (p !== last[n]) seen.push(`${n}@${h.toString(16)}`); });
    last = Array.from(t.sprites.pt);
  }
  const want = [];
  for (let n = 0; n < 8; n++) want.push(`${n}@${(0x17 + 4 * n).toString(16)}`, `${n}@${(0x19 + 4 * n).toString(16)}`);
  check('the DMA: sprite n at colour clocks $17 + 4n and $19 + 4n', seen.join(' ') === want.join(' '), seen.join(' '));
  // an early fetch (DDFSTRT $30, 4 planes) takes sprite 6's and 7's slots
  const e = screen({ planes: [[[0]], [[0]], [[0]], [[0]]], bplcon0: 0x4200, ddfstrt: 0x30, sprites: Array.from({ length: 8 }, (_, n) => [{ x: n * 30, y: 10, rows: [[0x8000, 0]] }]) });
  check('DDFSTRT $30 with 4 planes: sprites 0-5 shown, 7 not', [0, 1, 2, 3, 4, 5].every((n) => e.pixel(n * 30, 10) === rgb(PAL[17 + (n >> 1) * 4])) && e.pixel(210, 10) === rgb(0), [0, 5, 6, 7].map((n) => hex(e.pixel(n * 30, 10), 8)).join(' '));
}
{
  // a save state part way down a tall sprite
  const rows = Array.from({ length: 100 }, (_, i) => [i & 1 ? 0xff00 : 0x00ff, 0]);
  const m = screen({ sprites: [[{ x: 100, y: 50, rows }]], frames: 1 });
  while (m.agnus.vpos !== 0x2c + 80) m.runLine();
  const s = m.saveState();
  const m2 = new Amiga();
  m2.loadState(s);
  m.runFrame(); m2.runFrame(); m.runFrame(); m2.runFrame();
  let same = true;
  for (let y = 40; y < 160 && same; y++) for (let x = 95; x < 120; x++) if (m.pixel(x, y) !== m2.pixel(x, y)) { same = false; break; }
  check('a save state part way down a sprite: the same pictures after', same && m2.pixel(100, 51) === rgb(PAL[17]));
}

console.log(`sprites: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
