// The A1200's AGA (Alice and Lisa): Lisa's id, the colour registers read as 0, 256 colours of 24
// bits through BPLCON3's banks and LOCT, 8 planes (BPU3) in lores at each fetch width (FMODE 1x,
// 2x, 4x: the same picture, the bit planes' slots a line), hires and super-hires, Extra
// Half-Brite and KILLEHB, HAM8 and HAM6, dual playfield of 16 colours each (PF2OF), BPLCON4's
// BPLAM and the sprites' banks (ESPRM, OSPRM), BRDRBLNK and BRDSPRT, BPLCON1's AGA delays, sprites
// 32 and 64 pixels wide; and that the A500 and A600 don't take any of it. GPL v2 or later, see
// LICENSE.

import { Amiga, STD_X, STD_Y, FB_W } from '../../web/js/emu/amiga.js';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 6) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
// a frame pixel (0xAABBGGRR) as 0xRRGGBB
const rgbOf = (px) => ((px & 0xff) << 16) | (px & 0xff00) | ((px >> 16) & 0xff);
const nib = (c) => ((c >> 20 & 15) << 8) | ((c >> 12 & 15) << 4) | (c >> 4 & 15); // high nibbles
const lon = (c) => ((c >> 16 & 15) << 8) | ((c >> 8 & 15) << 4) | (c & 15); // low nibbles

// 256 colours of 24 bits, all different
const PAL = Array.from({ length: 256 }, (_, i) => ((i * 97 + 13) & 255) << 16 | ((i * 61 + 200) & 255) << 8 | ((255 - i) * 37 & 255));

// a machine showing a screen: `pix(x, y)` the colour of each pixel (w x h, `depth` planes, each
// plane's rows one after another at $40000 on), the copper list at $3F000 setting the display
// and `colours` (24-bit, through BPLCON3's banks: the high nibbles, then the low with LOCT), the
// sprites' lists at $30000 + $800 n
function screen({ model = 'a1200', w = 320, h = 200, depth = 8, pix = () => 0, con0, con1 = 0, con2 = 0x24, con3 = 0x0c00, con4 = 0x0011, fmode = 0, ddfstrt = 0x38, ddfstop = 0xd0, diwstrt = 0x2c81, diwstop = 0x2cc1, colours = PAL, sprites = [], frames = 3, extra = [] } = {}) {
  const m = new Amiga({ model });
  const rb = w >> 3, size = rb * h;
  const pw = (a, v) => { m.chip[a] = (v >> 8) & 0xff; m.chip[a + 1] = v & 0xff; };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = pix(x, y);
      for (let p = 0; p < depth; p++) if (v & (1 << p)) m.chip[0x40000 + p * size + y * rb + (x >> 3)] |= 0x80 >> (x & 7);
    }
  const cop = [];
  for (let p = 0; p < 8; p++) { const a = 0x40000 + p * size; cop.push(0xe0 + p * 4, a >>> 16, 0xe2 + p * 4, a & 0xffff); }
  cop.push(0x100, con0 ?? ((depth & 7) << 12 | (depth & 8 ? 0x10 : 0) | 0x200), 0x102, con1, 0x104, con2, 0x108, 0, 0x10a, 0, 0x10c, con4, 0x1fc, fmode);
  cop.push(0x8e, diwstrt, 0x90, diwstop, 0x92, ddfstrt, 0x94, ddfstop);
  for (let b = 0; b < 8; b++) {
    cop.push(0x106, (con3 & 0x1dff) | (b << 13));
    for (let i = 0; i < 32; i++) cop.push(0x180 + i * 2, nib(colours[b * 32 + i] ?? 0));
    cop.push(0x106, (con3 & 0x1dff) | (b << 13) | 0x200);
    for (let i = 0; i < 32; i++) cop.push(0x180 + i * 2, lon(colours[b * 32 + i] ?? 0));
  }
  cop.push(0x106, con3);
  for (let n = 0; n < 8; n++) {
    const a = 0x30000 + n * 0x800;
    (sprites[n] || [0, 0]).forEach((v, i) => pw(a + i * 2, v));
    cop.push(0x120 + n * 4, a >>> 16, 0x122 + n * 4, a & 0xffff);
  }
  cop.push(...extra, 0xffff, 0xfffe);
  cop.forEach((v, i) => pw(0x3f000 + i * 2, v));
  m.pokeWord(0xdff096, 0x7fff);
  m.pokeWord(0xdff080, 0x3);
  m.pokeWord(0xdff082, 0xf000);
  m.pokeWord(0xdff088, 0);
  m.pokeWord(0xdff096, 0x83a0);
  for (let i = 0; i < frames; i++) m.runFrame();
  return m;
}
// a lores pixel of the standard window, a hires one, a super-hires one: 0xRRGGBB
const lores = (m, x, y) => rgbOf(m.pixel(x, y));
const hires = (m, x, y) => rgbOf(m.pixelHires(x, y));
const shres = (m, x, y) => rgbOf(m.denise.fbS[(STD_Y + y) * FB_W * 2 + STD_X * 2 + x]);
// every pixel of a w x h area by `at` against `want`: the wrong ones' count and the first
function every(m, at, w, h, want) {
  let bad = 0, first = '';
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const g = at(m, x, y), e = want(x, y);
      if (g !== e) { if (!bad) first = ` (first at ${x}, ${y}: ${hex(g)}, not ${hex(e)})`; bad++; }
    }
  return { ok: !bad, detail: `${bad} wrong${first}` };
}

// ---------------------------------------------------------------- the chip's id, colour reads
{
  const ids = {};
  for (const model of ['a500', 'a600', 'a1200']) { const m = new Amiga({ model }); ids[model] = m.read16(0xdff07c) & 0xff; }
  check("DENISEID: Lisa's $F8 on the A1200", ids.a1200 === 0xf8, hex(ids.a1200, 2));
  check("DENISEID: ECS Denise's $FC on the A600", ids.a600 === 0xfc, hex(ids.a600, 2));
  const m = screen({ depth: 1, h: 8 });
  check('COLOR00-31 read 0 (write-only, as the hardware)', [0x180, 0x1a2, 0x1be].every((r) => m.read16(0xdff000 + r) === 0));
}

// ---------------------------------------------------------------- the palette: banks and LOCT
{
  const m = screen({ depth: 8, w: 320, h: 16, pix: (x) => x & 255 });
  const pal = m.denise.pal24;
  check('256 colours of 24 bits through the banks and LOCT', PAL.every((c, i) => pal[i] === c), PAL.map((c, i) => pal[i] === c ? '' : `${i}: ${hex(pal[i])} not ${hex(c)}`).filter(Boolean).slice(0, 3).join(', '));
  const r = every(m, lores, 256, 16, (x) => PAL[x]);
  check('8 planes lores: every colour shown at its pixels', r.ok, r.detail);
  // LOCT clear copies the nibbles; set, only the low ones change
  const d = m.denise;
  d.write(0x106, 0x0c00, 0);
  d.write(0x180 + 5 * 2, 0x0fa5, 0);
  const copied = d.pal24[5];
  d.write(0x106, 0x0e00, 0);
  d.write(0x180 + 5 * 2, 0x0123, 0);
  check('LOCT clear: $FA5 is $FFAA55; LOCT set: the low nibbles only ($F1A253)', copied === 0xffaa55 && d.pal24[5] === 0xf1a253, `${hex(copied)}, ${hex(d.pal24[5])}`);
  d.write(0x106, 0x6c00, 0);
  d.write(0x180 + 2, 0x0abc, 0);
  check("a bank's write reaches colour bank x 32 + n (bank 3, colour 1 is 97)", d.pal24[97] === 0xaabbcc, hex(d.pal24[97]));
}

// ---------------------------------------------------------------- the fetch widths
{
  // 8 planes lores, 320 wide, at 1x, 2x and 4x: the same picture; the planes' even slots a line
  const pix = (x, y) => (x * 3 + y * 7) & 255;
  const runs = [[0, 0xd0, 80], [1, 0xc8, 40], [3, 0xa0, 20], [3, 0xb8, 20]];
  for (const [fmode, stop, slots] of runs) {
    const m = screen({ depth: 8, w: 320, h: 64, pix, fmode, ddfstop: stop, frames: 2 });
    const ag = m.agnus, f = ag.fetchAga.bind(ag);
    let even = 0, line = -1;
    ag.fetchAga = (h) => { const r = f(h); if (r && !(h & 1) && ag.vpos === 0x2c + 20) even++; return r; };
    m.runFrame();
    line = even;
    const r = every(m, lores, 320, 64, (x, y) => PAL[pix(x, y)]);
    check(`8 planes lores at FMODE ${fmode} (DDFSTOP ${hex(stop, 2)}): every pixel`, r.ok, r.detail);
    check(`8 planes lores at FMODE ${fmode}: ${slots} even slots a line for the planes`, line === slots, `${line}`);
  }
  // hires 8 planes at 2x and 4x, 640 wide
  const hp = (x, y) => (x + y * 5) & 255;
  for (const [fmode, stop] of [[1, 0xd0], [3, 0xc8]]) {
    const m = screen({ depth: 8, w: 640, h: 32, pix: hp, con0: 0x8210, fmode, ddfstop: stop });
    const r = every(m, hires, 640, 32, (x, y) => PAL[hp(x, y)]);
    check(`8 planes hires at FMODE ${fmode}: every pixel`, r.ok, r.detail);
  }
  // super-hires: 8 planes at 4x (1280 wide: DDFSTRT $38 shows from $81 as lores); 2 at 1x
  // (DDFSTRT $3C: plane 1's first fetch at $3D shows from lores $7D, 16 pixels before the window)
  const sp = (x, y) => (x * 5 + y) & 255;
  {
    const m = screen({ depth: 8, w: 1280, h: 16, pix: sp, con0: 0x0250, fmode: 3, ddfstop: 0xd0 });
    const r = every(m, shres, 1280, 16, (x, y) => PAL[sp(x, y)]);
    check('8 planes super-hires at FMODE 3: every pixel (fbS)', r.ok, r.detail);
    const a = m.pixelHires(0, 0), want = PAL[sp(0, 0)], want2 = PAL[sp(1, 0)];
    const mean = (((want >> 16) + (want2 >> 16)) >> 1) << 16 | ((((want >> 8) & 255) + ((want2 >> 8) & 255)) >> 1) << 8 | (((want & 255) + (want2 & 255)) >> 1);
    check('super-hires: each frame pixel the mean of its two', rgbOf(a) === mean, `${hex(rgbOf(a))}, not ${hex(mean)}`);
  }
  {
    const m = screen({ depth: 2, w: 1280, h: 16, pix: (x) => x & 3, con0: 0x2240, fmode: 0, ddfstrt: 0x3c, ddfstop: 0xd4, diwstrt: 0x2c7d });
    const r = every(m, (mm, x, y) => rgbOf(mm.denise.fbS[(STD_Y + y) * FB_W * 2 + (STD_X - 8) * 2 + x]), 1280, 16, (x) => PAL[x & 3]);
    check('2 planes super-hires at 1x: every pixel', r.ok, r.detail);
  }
}

// ---------------------------------------------------------------- modes
{
  const e = (x) => x & 63;
  let m = screen({ depth: 6, h: 8, pix: e });
  let r = every(m, lores, 64, 8, (x) => (x < 32 ? PAL[x] : (PAL[x - 32] >> 1) & 0x7f7f7f));
  check('6 planes: Extra Half-Brite (half the 24-bit colour)', r.ok, r.detail);
  m = screen({ depth: 6, h: 8, pix: e, con2: 0x0224 });
  r = every(m, lores, 64, 8, (x) => PAL[x]);
  check('6 planes with KILLEHB: 64 colours', r.ok, r.detail);
  m = screen({ depth: 7, h: 8, pix: (x) => x & 127 });
  r = every(m, lores, 128, 8, (x) => PAL[x]);
  check('7 planes: 128 colours', r.ok, r.detail);
  // HAM8: a base colour, then blue, red and green each set to their top 6 bits, the low 2 kept
  const row = [5 << 2, (40 << 2) | 1, (63 << 2) | 2, (1 << 2) | 3, (7 << 2) | 1];
  m = screen({ depth: 8, h: 4, pix: (x) => row[x] ?? 0, con0: 0x0a10 });
  const b = PAL[5];
  const h1 = (b & 0xffff03) | (40 << 2), h2 = (h1 & 0x03ffff) | (63 << 18), h3 = (h2 & 0xff03ff) | (1 << 10), h4 = (h3 & 0xffff03) | (7 << 2);
  r = every(m, lores, 5, 4, (x) => [b, h1, h2, h3, h4][x]);
  check('HAM8: base colours 0-63 and 6-bit changes keeping the low 2 bits', r.ok, r.detail);
  // HAM6 on AGA: the 4-bit value in both nibbles (as OCS)
  const row6 = [3, 0x10 | 9, 0x20 | 2, 0x30 | 15];
  m = screen({ depth: 6, h: 4, pix: (x) => row6[x] ?? 0, con0: 0x6a00 });
  const c0 = PAL[3], c1 = (c0 & 0xffff00) | 0x99, c2 = (c1 & 0x00ffff) | 0x220000, c3 = (c2 & 0xff00ff) | 0xff00;
  r = every(m, lores, 4, 4, (x) => [c0, c1, c2, c3][x]);
  check('HAM6 on the A1200: 4-bit changes in both nibbles', r.ok, r.detail);
  // dual playfield, 4 planes each: the second playfield's colours from PF2OF (16)
  const dp = (x) => { const p1 = x & 15, p2 = (x >> 4) & 15; let v = 0; for (let i = 0; i < 4; i++) v |= ((p1 >> i) & 1) << (i * 2) | ((p2 >> i) & 1) << (i * 2 + 1); return v; };
  m = screen({ depth: 8, h: 4, pix: (x) => dp(x), con0: 0x0610, con3: 0x1000 });
  r = every(m, lores, 256, 4, (x) => ((x & 15) ? PAL[x & 15] : (x >> 4) ? PAL[16 + (x >> 4)] : PAL[0]));
  check('dual playfield 16 colours each: the first in front, the second at PF2OF 16', r.ok, r.detail);
  m = screen({ depth: 8, h: 4, pix: (x) => dp(x), con0: 0x0610, con2: 0x64, con3: 0x1400 });
  r = every(m, lores, 256, 4, (x) => ((x >> 4) ? PAL[32 + (x >> 4)] : (x & 15) ? PAL[x & 15] : PAL[0]));
  check('dual playfield: PF2PRI the second in front, PF2OF 32', r.ok, r.detail);
  // BPLAM: the pixel's colour XORed
  m = screen({ depth: 8, h: 4, pix: (x) => x & 255, con4: 0xa511 });
  r = every(m, lores, 256, 4, (x) => PAL[x ^ 0xa5]);
  check("BPLCON4's BPLAM XORs the colour", r.ok, r.detail);
  // BPLCON1's AGA delay: 20 lores pixels (PF1H2-5 = 4, PF1H6 = 1, bit 10), the even planes 0
  m = screen({ depth: 1, h: 4, pix: (x) => (x === 40 ? 1 : 0), con1: 0x0404, ddfstrt: 0x30 });
  const at = [...Array(320).keys()].filter((x) => lores(m, x, 0) === PAL[1]);
  check("BPLCON1's AGA bits: a delay of 20 lores pixels (16 from PF1H6)", at.length === 1 && at[0] === 40 - 16 + 20, at.join(','));
  // BRDRBLNK: the border black (with ECSENA); without ECSENA colour 0
  m = screen({ depth: 1, h: 4, con0: 0x1201, con3: 0x0c20 });
  const left = rgbOf(m.denise.fb[(STD_Y + 1) * FB_W + STD_X - 4]);
  m = screen({ depth: 1, h: 4, con0: 0x1200, con3: 0x0c20 });
  const left2 = rgbOf(m.denise.fb[(STD_Y + 1) * FB_W + STD_X - 4]);
  check('BRDRBLNK (with ECSENA): the border black; without ECSENA colour 0', left === 0 && left2 === PAL[0], `${hex(left)}, ${hex(left2)}`);
}

// ---------------------------------------------------------------- sprites
{
  const POS = (x, y) => ((y & 0xff) << 8) | ((x >> 1) & 0xff);
  const CTL = (x, y, hh, att = false) => (((y + hh) & 0xff) << 8) | (att ? 0x80 : 0) | (((y >> 8) & 1) << 2) | ((((y + hh) >> 8) & 1) << 1) | (x & 1);
  // a sprite `nw` words wide: control words each the first of a fetch, then rows of DATA, DATB
  const list = (x, y, rows, nw, att = false) => {
    const w = [];
    const fetch = (v) => { w.push(v); for (let k = 1; k < nw; k++) w.push(0); };
    fetch(POS(0x80 + x, 0x2c + y)); fetch(CTL(0x80 + x, 0x2c + y, rows.length, att));
    for (const [a, b] of rows) { w.push(...a); w.push(...b); }
    for (let k = 0; k < nw * 2; k++) w.push(0);
    return w;
  };
  const model = (x0, y0, rows, nw) => (x, y) => {
    const r = rows[y - y0], c = x - x0;
    if (!r || c < 0 || c >= nw * 16) return 0;
    const [a, b] = r;
    const wa = a[c >> 4], wb = b[c >> 4], bit = 15 - (c & 15);
    return ((wa >> bit) & 1) | (((wb >> bit) & 1) << 1);
  };
  for (const [fmode, nw] of [[0x4, 2], [0xc, 4]]) {
    const rows = Array.from({ length: 6 }, (_, r) => [Array.from({ length: nw }, (_, k) => (0x8001 >>> r) ^ (k * 0x1111)), Array.from({ length: nw }, (_, k) => ((0xf00f << r) & 0xffff) ^ (k * 0x0f0f))]);
    const m = screen({ depth: 1, h: 32, fmode, sprites: [list(10, 4, rows, nw)] });
    const md = model(10, 4, rows, nw);
    const r = every(m, lores, 120, 16, (x, y) => { const v = md(x, y); return v ? PAL[16 + v] : PAL[0]; });
    check(`sprites ${nw * 16} wide (FMODE ${hex(fmode, 1)}): every pixel`, r.ok, r.detail);
  }
  // the colour banks: even sprite 2 in ESPRM's bank 3 (48 + 4 + pen), odd sprite 3 in OSPRM's 5
  const one = [[[0xffff], [0x0000]], [[0x0000], [0xffff]], [[0xffff], [0xffff]]];
  {
    const m = screen({ depth: 1, h: 32, con4: 0x0035, sprites: [null, null, list(0, 2, one, 1), list(30, 2, one, 1)] });
    const okE = [1, 2, 3].every((pen) => lores(m, 4, 1 + pen) === PAL[48 + 4 + pen]);
    const okO = [1, 2, 3].every((pen) => lores(m, 34, 1 + pen) === PAL[80 + 4 + pen]);
    check("BPLCON4's ESPRM and OSPRM: the even and odd sprites' banks", okE && okO, `${hex(lores(m, 4, 2))} ${hex(lores(m, 34, 2))}`);
  }
  // BRDSPRT: a sprite left of the window shows in the border
  {
    const m = screen({ depth: 1, h: 32, con0: 0x1201, con3: 0x0c02, diwstrt: 0x2c91, sprites: [list(0, 2, one, 1)] });
    const inBorder = lores(m, 4, 2);
    const m2 = screen({ depth: 1, h: 32, con0: 0x1201, con3: 0x0c00, diwstrt: 0x2c91, sprites: [list(0, 2, one, 1)] });
    check('BRDSPRT: sprites in the border (with ECSENA); without it not', inBorder === PAL[17] && lores(m2, 4, 2) === PAL[0], `${hex(inBorder)}, ${hex(lores(m2, 4, 2))}`);
  }
}

// ---------------------------------------------------------------- the A500 and A600 as before
for (const model of ['a500', 'a600']) {
  // FMODE, BPLCON4 and the banks not there: the same screen at FMODE 3 shows OCS's 16-pixel fetch
  // of 4 planes, each colour the last of the eight banks' writes to it (bank 7's low nibbles)
  const pix = (x, y) => (x + y) & 15;
  const ocsPal = PAL.map((_, i) => { const c = lon(PAL[224 + (i & 31)]); return ((c >> 8) * 17) << 16 | (((c >> 4) & 15) * 17) << 8 | ((c & 15) * 17); });
  const m = screen({ model, depth: 4, h: 16, pix, fmode: 3, con4: 0xff00 });
  const r = every(m, lores, 320, 16, (x, y) => ocsPal[pix(x, y)]);
  check(`${model}: FMODE, BPLCON4 and the colours' low nibbles not there`, r.ok && !m.denise.pal24 && m.agnus.fmode === 0, r.detail);
}

// ---------------------------------------------------------------- the system and a save state
{
  const m = new Amiga({ model: 'a1200' });
  check('the A1200 as the system leaves it: FMODE 0, BPLCON3 $0C00, BPLCON4 $0011', m.agnus.fmode === 0 && m.denise.bplcon3 === 0x0c00 && m.denise.bplcon4 === 0x0011, `${m.agnus.fmode} ${hex(m.denise.bplcon3, 4)} ${hex(m.denise.bplcon4, 4)}`);
  const a = screen({ depth: 8, h: 32, pix: (x, y) => (x ^ y) & 255, fmode: 3, ddfstop: 0xa0, frames: 1 });
  for (let i = 0; i < 100; i++) a.runLine();
  const s = a.saveState();
  const b = new Amiga({ model: 'a1200' });
  b.loadState(s);
  a.runFrame(); b.runFrame();
  let same = true;
  for (let i = 0; i < a.denise.fb.length && same; i++) if (a.denise.fb[i] !== b.denise.fb[i]) same = false;
  check('a save state part way down an 8-plane 4x screen: the same frame after', same);
}

console.log(`aga: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
