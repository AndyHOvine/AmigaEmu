// Paula's sound: a channel's DMA (the slot each channel's word comes in, one a line at most),
// its period and length, the block's restart and its interrupt (AUDxLC and AUDxLEN taken when it
// comes, so new ones are the next block's), LEN 1, periods too short for the DMA (words played
// again), DMA switched off part way, manual mode (AUDxDAT and the interrupt per word, back to
// idle when the interrupt is left pending), attach volume and period, the output (left and
// right, volume, pitch), the level 4 interrupt in a program, and a save state part way through
// a sound. GPL v2 or later, see LICENSE.

import { Amiga } from '../../web/js/emu/amiga.js';
import { program, tidy } from './asm.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 4) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const PAL_CCK = 3546895;

// a machine with the copper and bit planes off, the registers by offset, and a colour clock at a
// time with Paula brought along
function fresh(model = 'a500') {
  const m = new Amiga({ model });
  m.pokeWord(0xdff096, 0x07ff);
  m.pokeWord(0xdff09a, 0x7fff);
  m.pokeWord(0xdff09c, 0x7fff);
  m.pokeWord(0xdff096, 0x8200); // DMAEN only
  const W = (reg, v) => m.pokeWord(0xdff000 + reg, v);
  const L = (reg, v) => { W(reg, v >>> 16); W(reg + 2, v & 0xffff); };
  const step = () => { m.agnus.slot(false); m.agnus.advance(); m.paula.sync(m.agnus.cck); m.cpu.cycles = m.agnus.cck * m.k; };
  const steps = (n) => { for (let i = 0; i < n; i++) step(); };
  const put = (a, bytes) => bytes.forEach((b, i) => m.pokeRam(a + i, b & 0xff));
  // channel n set up: its sample, length in words, period, volume
  const chan = (n, { lc, len, per, vol = 64 }) => { const r = 0xa0 + n * 16; L(r, lc); W(r + 4, len); W(r + 6, per); W(r + 8, vol); };
  const dma = (bits, on = true) => W(0x96, (on ? 0x8000 : 0) | bits);
  // the channel's level each colour clock for n of them, with the colour clocks it changed at
  const levels = (n, ch = 0) => {
    const out = [];
    let last = null;
    for (let i = 0; i < n; i++) {
      step();
      const v = m.paula.ch[ch].level;
      if (v !== last) { out.push({ t: m.agnus.cck, v }); last = v; }
    }
    return out;
  };
  return { m, W, L, step, steps, put, chan, dma, levels };
}

const SAMPLE = [0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x7f]; // four words, all above 0
const signed = (b) => (b << 24) >> 24;

// ---------------------------------------------------------------- DMA, period, length, restart
{
  const t = fresh();
  t.put(0x20000, SAMPLE);
  t.chan(0, { lc: 0x20000, len: 4, per: 300 });
  // the fetches' horizontal positions
  const at = [];
  const slot = t.m.paula.dmaSlot.bind(t.m.paula);
  t.m.paula.dmaSlot = (n, cck) => { const r = slot(n, cck); if (r) at.push([n, t.m.agnus.hpos]); return r; };
  t.dma(0x0001);
  const lv = t.levels(300 * 8 * 3 + 1000);
  const vals = lv.map((x) => x.v).filter((v) => v !== 0);
  const want = [];
  for (let r = 0; r < 3; r++) for (const b of SAMPLE) want.push(b * 64);
  check('the sample played byte by byte, then again from its start (three blocks)', want.every((v, i) => vals[i] === v), vals.slice(0, 24).map((v) => v / 64).join(' '));
  // (from the second byte on: the first's start is seen a colour clock late here)
  const gaps = lv.slice(1, 20).map((x, i) => x.t - lv[i].t).slice(2);
  check('each byte lasts the period (300 colour clocks)', gaps.every((g) => g === 300), gaps.join(' '));
  check('channel 0\'s words come in its slot, $0F', at.every(([n, h]) => n === 0 && h === 0x0f), at.slice(0, 4).map(([, h]) => hex(h, 2)).join(' '));
  const st = t.m.paula.ch[0];
  check('one interrupt a block (the first as DMA starts)', st.irqs === st.blocks && st.blocks >= 3, `${st.irqs} irqs, ${st.blocks} blocks`);
  check('AUD0 asked in INTREQ (level 4)', (t.m.agnus.intreq & 0x80) !== 0);
}
{
  // each channel in its own slot
  const t = fresh();
  t.put(0x20000, SAMPLE);
  const at = new Map();
  const slot = t.m.paula.dmaSlot.bind(t.m.paula);
  t.m.paula.dmaSlot = (n, cck) => { const r = slot(n, cck); if (r) at.set(n, t.m.agnus.hpos); return r; };
  for (let n = 0; n < 4; n++) t.chan(n, { lc: 0x20000, len: 4, per: 400 });
  t.dma(0x000f);
  t.steps(3000);
  check('channels 0-3 fetch in slots $0F, $11, $13, $15', [0, 1, 2, 3].every((n) => at.get(n) === 0x0f + n * 2), [...at].map(([n, h]) => `${n}:${hex(h, 2)}`).join(' '));
}
{
  // the interrupt's meaning: AUDxLC and AUDxLEN taken; new ones are for the block after
  const t = fresh();
  t.put(0x20000, SAMPLE);
  t.put(0x20100, [0x01, 0x02, 0x03, 0x04]);
  t.chan(0, { lc: 0x20000, len: 4, per: 250 });
  t.dma(0x0001);
  let n = 0;
  while (!(t.m.agnus.intreq & 0x80) && n++ < 2000) t.step();
  t.W(0x9c, 0x0080);
  t.L(0xa0, 0x20100);
  t.W(0xa4, 2);
  const vals = t.levels(250 * 16 + 1000).map((x) => x.v / 64).filter((v) => v !== 0);
  check('new AUD0LC and AUD0LEN written at the first interrupt: the first block plays on, then the new one', vals.slice(0, 12).join(' ') === '16 32 48 64 80 96 112 127 1 2 3 4', vals.slice(0, 12).join(' '));
}
{
  // LEN 1: one word over and over
  const t = fresh();
  t.put(0x20000, [0x11, 0x22, 0x33]);
  t.chan(0, { lc: 0x20000, len: 1, per: 200 });
  t.dma(0x0001);
  const vals = t.levels(200 * 10 + 500).map((x) => x.v / 64).filter((v) => v !== 0);
  check('LEN 1: the one word again and again', vals.slice(0, 8).join(' ') === '17 34 17 34 17 34 17 34', vals.slice(0, 8).join(' '));
  check('LEN 1: an interrupt each word', t.m.paula.ch[0].irqs >= 5, `${t.m.paula.ch[0].irqs}`);
}
{
  // periods too short for one word a line: a word is played again until the next comes
  const t = fresh();
  const bytes = [];
  for (let i = 0; i < 64; i++) bytes.push(i + 1);
  t.put(0x20000, bytes);
  t.chan(0, { lc: 0x20000, len: 32, per: 60 });
  t.dma(0x0001);
  t.steps(227 * 40);
  const c = t.m.paula.ch[0];
  check('period 60: at most one word fetched a line', c.fetches <= 41, `${c.fetches} fetches in 40 lines`);
  check('period 60: more words played than fetched (some twice)', c.words > c.fetches + 20, `${c.words} words played, ${c.fetches} fetched`);
  const u = fresh();
  u.put(0x20000, bytes);
  u.chan(0, { lc: 0x20000, len: 32, per: 124 });
  u.dma(0x0001);
  u.steps(227 * 40);
  const d = u.m.paula.ch[0];
  check('period 124 (the HRM\'s least): every word played once', Math.abs(d.words - d.fetches) <= 2, `${d.words} played, ${d.fetches} fetched`);
}
{
  // DMA switched off part way: the word playing ends, then idle
  const t = fresh();
  t.put(0x20000, SAMPLE);
  t.chan(0, { lc: 0x20000, len: 4, per: 300 });
  t.dma(0x0001);
  t.steps(1500);
  t.dma(0x0001, false);
  t.steps(1300);
  check('DMA off: back to idle within a word, silent', t.m.paula.ch[0].state === 0 && t.m.paula.ch[0].level === 0, `state ${t.m.paula.ch[0].state}`);
  const f = t.m.paula.ch[0].fetches;
  t.steps(3000);
  check('DMA off: no more fetches', t.m.paula.ch[0].fetches === f);
}

// ---------------------------------------------------------------- manual mode
{
  const t = fresh();
  t.W(0xa6, 200); t.W(0xa8, 64);
  t.W(0xaa, 0x1020);
  check('manual: AUD0DAT with DMA off starts the word at once, the interrupt asked', t.m.paula.ch[0].state === 2 && (t.m.agnus.intreq & 0x80) !== 0 && t.m.paula.ch[0].level === 0x10 * 64);
  // the CPU's handler: clears the interrupt and writes the next word each time
  const seq = [0x3040, 0x5060, 0x7070];
  let k = 0;
  const vals = [];
  let last = null;
  for (let i = 0; i < 200 * 10; i++) {
    t.step();
    if ((t.m.agnus.intreq & 0x80) && k < seq.length) { t.W(0x9c, 0x0080); t.W(0xaa, seq[k++]); }
    const v = t.m.paula.ch[0].level;
    if (v !== last) { vals.push(v / 64); last = v; }
  }
  check('manual: each word written in time is played, then idle with the interrupt left pending', vals.filter((v) => v).join(' ') === '16 32 48 64 80 96 112' && t.m.paula.ch[0].state === 0, vals.join(' '));
}

// ---------------------------------------------------------------- attach
{
  const t = fresh();
  t.put(0x20000, [0x00, 0x10, 0x00, 0x20, 0x00, 0x30]); // volumes 16, 32, 48
  t.put(0x20100, [0x40, 0x40, 0x40, 0x40]);
  t.W(0x9e, 0x8001); // USE0V1
  t.chan(0, { lc: 0x20000, len: 3, per: 400 });
  t.chan(1, { lc: 0x20100, len: 2, per: 200, vol: 64 });
  t.dma(0x0003);
  const seen = new Set();
  for (let i = 0; i < 400 * 8; i++) { t.step(); seen.add(t.m.paula.ch[1].vol); }
  check('attach volume: channel 0\'s words become channel 1\'s volume, channel 0 silent', seen.has(16) && seen.has(32) && seen.has(48) && t.m.paula.ch[0].level === 0, [...seen].join(' '));
  check('ADKCONR reads the attach bits back', t.m.peekWord(0xdff010) === 0x0001, hex(t.m.peekWord(0xdff010)));
  const u = fresh();
  u.put(0x20000, [0x01, 0x00, 0x00, 0xc8]); // periods 256, 200
  u.put(0x20100, [0x40, 0x40]);
  u.W(0x9e, 0x8010); // USE0P1
  u.chan(0, { lc: 0x20000, len: 2, per: 500 });
  u.chan(1, { lc: 0x20100, len: 1, per: 300 });
  u.dma(0x0003);
  const pers = new Set();
  for (let i = 0; i < 500 * 8; i++) { u.step(); pers.add(u.m.paula.ch[1].per); }
  check('attach period: channel 0\'s words become channel 1\'s period', pers.has(256) && pers.has(200), [...pers].join(' '));
}

// ---------------------------------------------------------------- the output
function square(t, ch, per, vol, ms) {
  t.put(0x20000, [100, 100, -100, -100]);
  t.chan(ch, { lc: 0x20000, len: 2, per, vol });
  t.dma(1 << ch);
  t.m.paula.take();
  t.steps(Math.round(PAL_CCK * ms / 1000));
  const s = t.m.paula.take();
  const n = s.length >> 1;
  const skip = n >> 2; // after the filters settle
  let l = 0, r = 0, cross = 0, prev = 0;
  for (let i = skip; i < n; i++) {
    const a = s[i * 2], b = s[i * 2 + 1];
    l += a * a; r += b * b;
    const x = ch === 0 || ch === 3 ? a : b;
    if (prev <= 0 && x > 0) cross++;
    prev = x;
  }
  const secs = (n - skip) / t.m.paula.sampleRate;
  return { l: Math.sqrt(l / (n - skip)), r: Math.sqrt(r / (n - skip)), hz: cross / secs, n };
}
{
  const a = square(fresh(), 0, 400, 64, 200);
  const b = square(fresh(), 1, 400, 64, 200);
  const c = square(fresh(), 2, 400, 64, 200);
  const d = square(fresh(), 3, 400, 64, 200);
  check('stereo: channels 0 and 3 on the left, 1 and 2 on the right', a.l > 0.05 && a.r < 1e-6 && d.l > 0.05 && d.r < 1e-6 && b.r > 0.05 && b.l < 1e-6 && c.r > 0.05 && c.l < 1e-6, `${a.l.toFixed(3)}/${a.r.toFixed(3)} ${b.l.toFixed(3)}/${b.r.toFixed(3)}`);
  const want = PAL_CCK / (400 * 4);
  check('the pitch: 3546895 / (period x 4 bytes) for a four-byte wave', Math.abs(a.hz - want) / want < 0.02, `${a.hz.toFixed(1)} Hz, want ${want.toFixed(1)}`);
  check('48000 samples a second made', Math.abs(a.n - 9600) < 50, `${a.n}`);
  const h = square(fresh(), 0, 400, 32, 200);
  check('volume 32 is half volume 64', Math.abs(h.l / a.l - 0.5) < 0.02, (h.l / a.l).toFixed(3));
  // the LED filter: CIA-A PRA bit 1 low (an output: the power light bright, as the system
  // leaves it) quietens a high note; high switches it off
  const t = fresh();
  t.m.poke(0xbfe001, 0x02);
  const hi = square(t, 0, 140, 64, 100);
  const u = fresh();
  u.m.poke(0xbfe201, 0x03);
  u.m.poke(0xbfe001, 0x00);
  const lo = square(u, 0, 140, 64, 100);
  check('the LED filter on (power light bright) quietens a 6 kHz note', lo.l < hi.l * 0.6, `${hi.l.toFixed(3)} -> ${lo.l.toFixed(3)}`);
}

// ---------------------------------------------------------------- a program: level 4
const level4 = `
start:	move.l	4.w,a6
	jsr	-120(a6)		; Disable
	lea	$dff000,a5
	move.l	$70.w,oldl4
	move.l	#level4,$70.w
	move.l	#sample,$a0(a5)
	move.w	#4,$a4(a5)
	move.w	#200,$a6(a5)
	move.w	#64,$a8(a5)
	move.w	#$7fff,$9c(a5)
	move.w	#$c080,$9a(a5)		; INTEN, AUD0
	move.w	#$8201,$96(a5)		; DMAEN, AUD0EN
	jsr	-126(a6)		; Enable
.w:	cmp.w	#20,irqs
	bcs	.w
	move.w	#$0001,$96(a5)
	move.w	#$0080,$9a(a5)
	move.w	#$0080,$9c(a5)
	move.l	oldl4,$70.w
	moveq	#0,d0
	rts
level4:	move.w	#$0080,$dff09c
	addq.w	#1,irqs
	rte
	segment bss
oldl4:	ds.l	1
irqs:	ds.w	1
	segment chip
sample:	dc.b	10,20,30,40,50,60,70,80
`;
{
  const p = await program(level4);
  const m = new Amiga({ model: 'a500' });
  const r = m.loadHunk(p.bytes, { name: 'LEVEL4' });
  const at = (l) => { const s = p.symbols[l]; return r.hunks[s.hunk].addr + s.offset; };
  let f = 0;
  while (!m.exited && f++ < 20) m.runFrame();
  // 20 blocks of 8 bytes at period 200: 32000 colour clocks, about 9 ms
  check('a program: 20 AUD0 interrupts on level 4, everything given back', m.peekWord(at('irqs')) === 20 && m.exited && m.exitCode === 0 && !m.error && m.exitCheck === null, `${m.peekWord(at('irqs'))} ${m.exitCheck} ${m.error}`);
  check('a program: it took about the 20 blocks\' time', f <= 2, `${f} frames`);
}

// ---------------------------------------------------------------- save states
{
  const t = fresh();
  t.put(0x20000, SAMPLE);
  t.chan(0, { lc: 0x20000, len: 4, per: 300 });
  t.dma(0x0001);
  t.steps(1777);
  const state = t.m.saveState();
  const a = t.levels(5000).map((x) => x.v).join(' ');
  const u = fresh();
  u.m.loadState(structuredClone(state));
  const b = u.levels(5000).map((x) => x.v).join(' ');
  check('a save state part way through a sound: the same sound after it', a === b && a.length > 20);
}

tidy('paula');
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
