// The tests' 68000 programs: assembled with Hewco BASIC's own assembler (its compiler's
// src/retro/asm/core.ts and cpu68k.ts, bundled here with the compiler's esbuild) and made into
// AmigaDOS hunk files. Each result is kept in tools/test/programs/, named by its source's hash,
// so the tests run where Hewco BASIC isn't: a program changed in a test needs it once (set
// HEWCO_BASIC to its folder if it isn't C:\src\basic). GPL v2 or later, see LICENSE.
//
// A program's segments become its hunks, in the order they first appear:
//   code    HUNK_CODE                 data    HUNK_DATA            bss     HUNK_BSS
//   chip    HUNK_DATA in chip memory  fast    HUNK_DATA in fast memory
//   chipbss HUNK_BSS in chip memory (its contents must be ds only)
// An address of a label written in 32 bits (dc.l label, move.l #label, jsr label) is relocated:
// the segments are assembled at $10000000 apart, so each long's segment is known.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROGRAMS = path.join(here, 'programs');
const OUT = path.join(here, 'out');
const BASIC = process.env.HEWCO_BASIC || 'C:\\src\\basic';
const SPACING = 0x10000000;
export const used = new Set();

let asm = null;
async function assembler() {
  if (asm) return asm;
  const src = path.join(BASIC, 'compiler', 'src', 'retro', 'asm');
  if (!fs.existsSync(path.join(src, 'core.ts'))) throw new Error(`Hewco BASIC's assembler isn't at ${src} (set HEWCO_BASIC): needed to make a changed test program`);
  fs.mkdirSync(OUT, { recursive: true });
  const entry = path.join(OUT, 'hewco-asm-entry.ts');
  const bundle = path.join(OUT, 'hewco-asm.mjs');
  const fwd = (p) => p.replace(/\\/g, '/');
  fs.writeFileSync(entry, `export { assemble } from '${fwd(path.join(src, 'core.ts'))}';\nexport { cpu68k, cpu68020 } from '${fwd(path.join(src, 'cpu68k.ts'))}';\n`);
  const esbuild = path.join(BASIC, 'compiler', 'node_modules', 'esbuild', 'bin', 'esbuild');
  execFileSync(process.execPath, [esbuild, entry, '--bundle', '--format=esm', '--platform=node', `--outfile=${bundle}`, '--log-level=error']);
  asm = await import(pathToFileURL(bundle).href);
  return asm;
}

const KINDS = {
  code: { type: 0x3e9, flags: 0 }, data: { type: 0x3ea, flags: 0 }, bss: { type: 0x3eb, flags: 0 },
  chip: { type: 0x3ea, flags: 1 }, fast: { type: 0x3ea, flags: 2 }, chipbss: { type: 0x3eb, flags: 1 },
};

// the source assembled: { hunks: [{ kind, bytes, size, relocs: Map(target -> offsets) }], symbols }
async function build(source, cpu) {
  const { assemble, cpu68k, cpu68020 } = await assembler();
  const order = [];
  for (const m of source.matchAll(/^\s*(?:\.)?(?:segment|section)\s+(\w+)/gim)) if (!order.includes(m[1].toLowerCase())) order.push(m[1].toLowerCase());
  if (!order.includes('code')) order.unshift('code');
  const layout = (sizes) => {
    const b = new Map();
    for (const s of sizes.keys()) b.set(s, (order.indexOf(s) < 0 ? order.length : order.indexOf(s)) * SPACING);
    return b;
  };
  const res = assemble(cpu === '68020' ? cpu68020 : cpu68k, [{ text: source, pos: null }], layout, () => { throw new Error('incbin not used'); });
  if (res.errors.length) throw new Error('Assembler: ' + res.errors.map((e) => `${e.pos ? 'line ' + e.pos.line + ': ' : ''}${e.message}`).join('; '));
  const segs = order.map((n) => res.segments.find((s) => s.name === n)).filter(Boolean);
  const hunks = segs.map((s) => {
    const kind = KINDS[s.name];
    if (!kind) throw new Error(`segment ${s.name}: not one asm.mjs knows`);
    return { name: s.name, kind, bytes: s.bytes.slice(), size: s.size, relocs: new Map() };
  });
  for (const r of res.relocs) {
    const hi = segs.findIndex((s) => s.name === r.seg);
    const hk = hunks[hi];
    const o = r.offset;
    const v = ((hk.bytes[o] << 24) | (hk.bytes[o + 1] << 16) | (hk.bytes[o + 2] << 8) | hk.bytes[o + 3]) >>> 0;
    const target = Math.floor(v / SPACING);
    const ti = order.indexOf(order[target]);
    const t = segs.findIndex((s) => s.name === order[target]);
    if (t < 0) throw new Error(`a relocation to segment ${ti}`);
    const rel = v - target * SPACING;
    hk.bytes[o] = rel >>> 24; hk.bytes[o + 1] = (rel >>> 16) & 0xff; hk.bytes[o + 2] = (rel >>> 8) & 0xff; hk.bytes[o + 3] = rel & 0xff;
    if (!hk.relocs.has(t)) hk.relocs.set(t, []);
    hk.relocs.get(t).push(o);
  }
  const symbols = {};
  for (const [k, v] of res.symbols) {
    const seg = Math.floor(v / SPACING);
    symbols[k] = seg > 0 && seg < order.length ? { hunk: segs.findIndex((s) => s.name === order[seg]), offset: v - seg * SPACING } : { hunk: 0, offset: v };
  }
  return { hunks, symbols };
}

// the hunks as an AmigaDOS executable
export function hunkFile(hunks, { extra = null } = {}) {
  const out = [];
  const L = (v) => out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  L(0x3f3); L(0); L(hunks.length); L(0); L(hunks.length - 1);
  for (const h of hunks) {
    const longs = h.headerLongs ?? ((h.size + 3) >> 2);
    L((longs | (h.kind.flags << 30)) >>> 0);
  }
  hunks.forEach((h) => {
    const longs = (h.size + 3) >> 2;
    L(h.kind.type);
    if (h.kind.type === 0x3eb) L(longs);
    else {
      const n = h.contentLongs ?? longs;
      L(n);
      for (let i = 0; i < n * 4; i++) out.push(h.bytes[i] || 0);
    }
    if (h.relocs.size) {
      L(0x3ec);
      for (const [t, offs] of h.relocs) { L(offs.length); L(t); offs.forEach(L); }
      L(0);
    }
    if (extra) extra(h, L, out);
    L(0x3f2);
  });
  return new Uint8Array(out);
}

// the source assembled into an executable (cached): { bytes, symbols, hunks }. opts.cpu '68020':
// assembled for the 68020 (the A1200's instructions and addressing modes)
export async function program(source, opts = {}) {
  const key = crypto.createHash('sha256').update(JSON.stringify([source, opts.headerLongs || null, opts.contentLongs || null, ...(opts.cpu ? [opts.cpu] : [])])).digest('hex').slice(0, 16);
  const file = path.join(PROGRAMS, `prog-${key}.json`);
  used.add(path.basename(file));
  if (fs.existsSync(file)) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { bytes: Uint8Array.from(Buffer.from(j.bytes, 'base64')), symbols: j.symbols };
  }
  const { hunks, symbols } = await build(source, opts.cpu);
  if (opts.headerLongs) opts.headerLongs.forEach((n, i) => { if (n !== undefined) hunks[i].headerLongs = n; });
  if (opts.contentLongs) opts.contentLongs.forEach((n, i) => { if (n !== undefined) hunks[i].contentLongs = n; });
  const bytes = hunkFile(hunks);
  fs.mkdirSync(PROGRAMS, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ bytes: Buffer.from(bytes).toString('base64'), symbols }) + '\n');
  return { bytes, symbols };
}

// the programs no test used in a whole run, removed
// the programs no test uses any more removed: each test file (owner) lists the ones it used in
// programs/<owner>.txt, and a program in no list goes
export function tidy(owner) {
  if (!fs.existsSync(PROGRAMS)) return;
  fs.writeFileSync(path.join(PROGRAMS, `${owner}.txt`), [...used].sort().join('\n') + '\n');
  const keep = new Set();
  for (const f of fs.readdirSync(PROGRAMS)) if (f.endsWith('.txt')) for (const n of fs.readFileSync(path.join(PROGRAMS, f), 'utf8').split(/\r?\n/)) if (n) keep.add(n);
  for (const f of fs.readdirSync(PROGRAMS)) if (f.startsWith('prog-') && !keep.has(f)) fs.rmSync(path.join(PROGRAMS, f));
}
