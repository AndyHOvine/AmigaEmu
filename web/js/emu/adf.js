// Amiga disk images (.adf) with the original file system (OFS) for AmigaEmu, written for it in
// 2026. GPL v2 or later, see LICENSE.
//
// An .adf is the disk's 1,760 blocks of 512 bytes in order (80 cylinders, 2 sides, 11 sectors).
// The OFS laid out as AmigaDOS 1.x formats a double density disk (the Amiga ROM Kernel
// Reference Manual's and the ADF FAQ's descriptions):
//
//   blocks 0-1  the boot block: "DOS" and 0 (OFS), its checksum (the sum of its 256 longs with
//               each carry added back in, then inverted), the root block's number (880), and
//               code Kickstart's strap calls with ExecBase in a6 and trackdisk's IORequest in a1
//   block 880   the root block: type 2, a hash table of 72 entries, the bitmap's block (here
//               881), the dates, the disk's name, sub-type 1
//   a bitmap    a checksum, then a bit for each block from 2 (set: free)
//   a file      a header block (type 2, sub-type -3, the first 72 data blocks' numbers from the
//               end of its table backwards, the size, the name, its parent and the next entry
//               with the same hash), extension blocks (type 16) for more, and data blocks (type
//               8: the header's block, the block's number in the file from 1, the bytes in it,
//               the next data block, a checksum, then 488 bytes)
//   a folder    a header block of sub-type 2 with a hash table as the root's
//
// A name's hash: its length, then for each character hash = (hash * 13 + its upper case) & $7FF,
// and that modulo 72. Blocks are given out from the root upwards, then from the start (after the
// boot block) up to it, as AmigaDOS does; a file's data blocks in one run where they fit.
// makeAdf can keep blocks out of the file system (marked used in the bitmap, so AmigaDOS never
// writes over them): a track loader's program goes there.

export const BLOCKS = 1760;
export const ROOT = 880;
const HT = 72;
const T_HEADER = 2, T_DATA = 8, T_LIST = 16;
const ST_ROOT = 1, ST_USERDIR = 2, ST_FILE = -3;

// the boot block's code AmigaDOS's Install writes: dos.library found among the residents and its
// initialisation returned in a0 for the strap to call (d0 0), or d0 -1 if it isn't there
//   lea dosname(pc),a1 / jsr FindResident(a6) / tst.l d0 / beq.s fail / move.l d0,a0 /
//   move.l RT_INIT(a0),a0 / moveq #0,d0 / rts / fail: moveq #-1,d0 / bra.s back to the rts /
//   dosname: "dos.library" (byte for byte Kickstart 1.3's Install: its checksum is $C0200F19)
export const DOS_BOOT_CODE = Uint8Array.from([
  0x43, 0xfa, 0x00, 0x18, 0x4e, 0xae, 0xff, 0xa0, 0x4a, 0x80, 0x67, 0x0a, 0x20, 0x40, 0x20, 0x68,
  0x00, 0x16, 0x70, 0x00, 0x4e, 0x75, 0x70, 0xff, 0x60, 0xfa,
  ...[...'dos.library'].map((c) => c.charCodeAt(0)), 0,
]);

const rl = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const wl = (b, o, v) => { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; };

// the boot block's checksum (stored at 4): the longs added with the carries back in, inverted
export function bootChecksum(boot) {
  let sum = 0;
  for (let i = 0; i < 1024; i += 4) {
    if (i === 4) continue;
    sum += rl(boot, i);
    if (sum > 0xffffffff) sum = (sum + 1) % 0x100000000;
  }
  return (~sum) >>> 0;
}

// a boot block: "DOS" 0, the checksum, 880, and the code (AmigaDOS's when none is given)
export function makeBootBlock(code = DOS_BOOT_CODE, type = 0) {
  if (code.length > 1012) throw new Error(`A boot block holds 1012 bytes of code; this is ${code.length}`);
  const b = new Uint8Array(1024);
  b.set([0x44, 0x4f, 0x53, type]);
  wl(b, 8, ROOT);
  b.set(code, 12);
  wl(b, 4, bootChecksum(b));
  return b;
}

// a block's checksum (at the long `at`): the longs then add up to 0
function blockSum(blk, at = 20) {
  wl(blk, at, 0);
  let s = 0;
  for (let i = 0; i < 512; i += 4) s = (s + rl(blk, i)) >>> 0;
  wl(blk, at, (-s) >>> 0);
}

export function nameHash(name) {
  let h = name.length;
  for (const c of name.toUpperCase()) h = (h * 13 + c.charCodeAt(0)) & 0x7ff;
  return h % HT;
}

// AmigaDOS's date: days since 1 January 1978, minutes into the day, ticks (1/50 s) into the minute
function amigaDate(date) {
  const ms = date.getTime() - Date.UTC(1978, 0, 1);
  const days = Math.max(0, Math.floor(ms / 86400000));
  const rest = Math.max(0, ms - days * 86400000);
  return [days, Math.floor(rest / 60000), Math.floor((rest % 60000) / 20)];
}

function setName(blk, name) {
  const n = name.slice(0, 30);
  blk[0x1b0] = n.length;
  for (let i = 0; i < n.length; i++) blk[0x1b1 + i] = n.charCodeAt(i);
}

function getName(blk) {
  const n = Math.min(30, blk[0x1b0]);
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(blk[0x1b1 + i]);
  return s;
}

function checkName(name) {
  if (!name || name.length > 30 || /[:/\x00-\x1f]/.test(name)) throw new Error(`"${name}" isn't a name AmigaDOS takes (1-30 characters, no : or /)`);
}

// A disk image: files { 'path/name': Uint8Array } (folders by /), the boot block (1024 bytes, or
// code for one, or null for AmigaDOS's own, or false for a disk that doesn't boot), the label,
// the date, and blocks kept out of the file system: reserve: [first, count]. Gives { adf,
// placed: Map(path -> { header, blocks: [data blocks] }) }
export function makeAdf({ files = {}, boot = null, label = 'Empty', date = new Date(Date.UTC(2026, 0, 1)), reserve = null } = {}) {
  const adf = new Uint8Array(BLOCKS * 512);
  const blk = (n) => adf.subarray(n * 512, n * 512 + 512);
  const used = new Uint8Array(BLOCKS);
  used[0] = used[1] = 1;
  if (reserve) for (let i = 0; i < reserve[1]; i++) used[reserve[0] + i] = 1;
  const take = (n) => { if (used[n]) throw new Error(`block ${n} given twice`); used[n] = 1; return n; };
  // blocks from the root up, then from 2 up to the root
  const order = [];
  for (let n = ROOT + 1; n < BLOCKS; n++) order.push(n);
  for (let n = 2; n < ROOT; n++) order.push(n);
  const next = () => { const n = order.find((x) => !used[x]); if (n === undefined) throw new Error('The files are more than an 880K disk holds'); return take(n); };
  // a run of n free blocks in that order, else any
  const run = (n) => {
    for (let i = 0; i + n <= order.length; i++) {
      let ok = true;
      for (let k = 0; k < n && ok; k++) ok = !used[order[i + k]] && order[i + k] === order[i] + k;
      if (ok) return order.slice(i, i + n).map(take);
    }
    return Array.from({ length: n }, next);
  };
  const [days, mins, ticks] = amigaDate(date);
  const stamp = (b, at) => { wl(b, at, days); wl(b, at + 4, mins); wl(b, at + 8, ticks); };

  if (boot !== false) {
    const bb = boot instanceof Uint8Array && boot.length === 1024 ? Uint8Array.from(boot) : makeBootBlock(boot || DOS_BOOT_CODE);
    if (boot instanceof Uint8Array && boot.length === 1024) wl(bb, 4, bootChecksum(bb));
    adf.set(bb, 0);
  } else adf.set([0x44, 0x4f, 0x53, 0], 0);
  if (boot === false) wl(adf, 8, ROOT);

  take(ROOT);
  const bitmap = take(ROOT + 1);
  const root = blk(ROOT);
  wl(root, 0, T_HEADER);
  wl(root, 12, HT);
  wl(root, 0x138, 0xffffffff);
  wl(root, 0x13c, bitmap);
  stamp(root, 0x1a4);
  stamp(root, 0x1d8);
  stamp(root, 0x1e4);
  setName(root, label.replace(/[:/]/g, '').slice(0, 30) || 'Empty');
  wl(root, 0x1fc, ST_ROOT);

  // a name into a folder's hash table (the chain's end)
  const link = (dirBlock, name, n) => {
    const d = blk(dirBlock);
    const h = 24 + nameHash(name) * 4;
    let at = rl(d, h);
    if (!at) { wl(d, h, n); return; }
    for (;;) {
      const b = blk(at);
      if (getName(b).toUpperCase() === name.toUpperCase()) throw new Error(`"${name}" is on the disk twice`);
      const nx = rl(b, 0x1f0);
      if (!nx) { wl(b, 0x1f0, n); return; }
      at = nx;
    }
  };
  const dirs = new Map([['', ROOT]]);
  const folder = (p) => {
    if (dirs.has(p.toUpperCase())) return dirs.get(p.toUpperCase());
    const parts = p.split('/');
    const name = parts.pop();
    checkName(name);
    const parent = folder(parts.join('/'));
    const n = next();
    const b = blk(n);
    wl(b, 0, T_HEADER);
    wl(b, 4, n);
    stamp(b, 0x1a4);
    setName(b, name);
    wl(b, 0x1f4, parent);
    wl(b, 0x1fc, ST_USERDIR >>> 0);
    link(parent, name, n);
    dirs.set(p.toUpperCase(), n);
    return n;
  };
  const placed = new Map();
  const tidy = [];
  for (const [path, bytes] of Object.entries(files)) {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    const name = parts.pop();
    checkName(name);
    const parent = folder(parts.join('/'));
    const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const nData = Math.ceil(data.length / 488);
    const header = next();
    const exts = Math.max(0, Math.ceil(nData / HT) - 1);
    const extBlocks = Array.from({ length: exts }, next);
    const dataBlocks = run(nData);
    const h = blk(header);
    wl(h, 0, T_HEADER);
    wl(h, 4, header);
    wl(h, 16, dataBlocks[0] || 0);
    wl(h, 0x144, data.length);
    stamp(h, 0x1a4);
    setName(h, name);
    wl(h, 0x1f4, parent);
    wl(h, 0x1f8, extBlocks[0] || 0);
    wl(h, 0x1fc, ST_FILE >>> 0);
    // the data blocks' numbers, 72 to a block, from the table's end backwards
    const tables = [header, ...extBlocks];
    tables.forEach((t, i) => {
      const b = blk(t);
      const mine = dataBlocks.slice(i * HT, i * HT + HT);
      mine.forEach((d, k) => wl(b, 24 + (HT - 1 - k) * 4, d));
      wl(b, 8, mine.length);
      if (i > 0) {
        wl(b, 0, T_LIST);
        wl(b, 4, t);
        wl(b, 0x1f4, header);
        wl(b, 0x1f8, tables[i + 1] || 0);
        wl(b, 0x1fc, ST_FILE >>> 0);
        tidy.push(t);
      }
    });
    dataBlocks.forEach((d, i) => {
      const b = blk(d);
      const part = data.subarray(i * 488, i * 488 + 488);
      wl(b, 0, T_DATA);
      wl(b, 4, header);
      wl(b, 8, i + 1);
      wl(b, 12, part.length);
      wl(b, 16, dataBlocks[i + 1] || 0);
      b.set(part, 24);
      blockSum(b);
    });
    link(parent, name, header);
    tidy.push(header);
    placed.set(parts.concat(name).join('/'), { header, blocks: dataBlocks });
  }
  // the folders' and files' checksums once their tables are done, the root's, the bitmap
  for (const n of dirs.values()) if (n !== ROOT) tidy.push(n);
  for (const n of tidy) blockSum(blk(n));
  blockSum(root);
  const bm = blk(bitmap);
  for (let n = 2; n < BLOCKS; n++) if (!used[n]) { const i = n - 2; bm[4 + (i >> 5) * 4 + 3 - ((i & 31) >> 3)] |= 1 << (i & 7); }
  blockSum(bm, 0);
  return { adf, placed };
}

// A disk image read back: { label, bootable (the boot block's "DOS" and checksum), dos (the
// type byte), files: Map(path -> Uint8Array), folders: [paths], free (blocks), problems: [] }
export function readAdf(adf) {
  const problems = [];
  const blk = (n) => adf.subarray(n * 512, n * 512 + 512);
  const sumOk = (b) => { let s = 0; for (let i = 0; i < 512; i += 4) s = (s + rl(b, i)) >>> 0; return s === 0; };
  const bootable = adf[0] === 0x44 && adf[1] === 0x4f && adf[2] === 0x53 && bootChecksum(adf) === rl(adf, 4);
  const rootN = rl(adf, 8) || ROOT;
  const root = blk(rootN);
  const files = new Map();
  const folders = [];
  const seen = new Set();
  if (rl(root, 0) !== T_HEADER || (rl(root, 0x1fc) | 0) !== ST_ROOT) problems.push(`block ${rootN} isn't a root block`);
  else if (!sumOk(root)) problems.push('the root block\'s checksum is wrong');
  const walk = (dirN, prefix) => {
    const d = blk(dirN);
    for (let i = 0; i < HT; i++) {
      for (let n = rl(d, 24 + i * 4); n; ) {
        if (n >= BLOCKS || seen.has(n)) { problems.push(`a hash chain goes to block ${n} again or off the disk`); break; }
        seen.add(n);
        const b = blk(n);
        if (!sumOk(b)) problems.push(`block ${n}'s checksum is wrong`);
        const name = getName(b);
        if (nameHash(name) !== i) problems.push(`${prefix}${name} is in the wrong hash slot`);
        const st = rl(b, 0x1fc) | 0;
        if (st === ST_USERDIR) { folders.push(prefix + name); walk(n, `${prefix}${name}/`); }
        else if (st === ST_FILE) {
          const size = rl(b, 0x144);
          const out = new Uint8Array(size);
          let at = 0, seq = 1;
          for (let x = rl(b, 16); x && at < size; seq++) {
            const db = blk(x);
            if (rl(db, 0) !== T_DATA || rl(db, 4) !== n || rl(db, 8) !== seq) { problems.push(`${prefix}${name}: data block ${x} isn't its block ${seq}`); break; }
            if (!sumOk(db)) problems.push(`${prefix}${name}: data block ${x}'s checksum is wrong`);
            const len = Math.min(rl(db, 12), 488, size - at);
            out.set(db.subarray(24, 24 + len), at);
            at += len;
            x = rl(db, 16);
          }
          if (at !== size) problems.push(`${prefix}${name}: ${at} of its ${size} bytes found`);
          files.set(prefix + name, out);
        }
        n = rl(b, 0x1f0);
      }
    }
  };
  if (!problems.length) walk(rootN, '');
  let free = 0;
  const bmN = rl(root, 0x13c);
  if (bmN && bmN < BLOCKS) {
    const bm = blk(bmN);
    if (!sumOk(bm)) problems.push('the bitmap\'s checksum is wrong');
    for (let n = 2; n < BLOCKS; n++) { const i = n - 2; if (bm[4 + (i >> 5) * 4 + 3 - ((i & 31) >> 3)] & (1 << (i & 7))) free++; }
  }
  return { label: getName(root), bootable, dos: adf[3], files, folders, free, problems };
}

// ---------------------------------------------------------------- changing a disk in place
// (as AmigaDOS would: the file's old blocks freed, the new ones taken from the root upwards)

function bitmapOf(adf) {
  const root = adf.subarray(ROOT * 512, ROOT * 512 + 512);
  const bmN = rl(root, 0x13c);
  const bm = adf.subarray(bmN * 512, bmN * 512 + 512);
  const bit = (n) => { const i = n - 2; return [4 + (i >> 5) * 4 + 3 - ((i & 31) >> 3), 1 << (i & 7)]; };
  return {
    bm,
    free: (n) => { const [o, b] = bit(n); return (bm[o] & b) !== 0; },
    set: (n, isFree) => { const [o, b] = bit(n); if (isFree) bm[o] |= b; else bm[o] &= ~b; },
  };
}

// a folder's block and the entry for name in it: { dir, block, prev } (block 0 if not there)
function findEntry(adf, path) {
  const blk = (n) => adf.subarray(n * 512, n * 512 + 512);
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  const name = parts.pop();
  let dir = ROOT;
  for (const p of parts) {
    const e = findIn(blk, dir, p);
    if (!e.block || (rl(blk(e.block), 0x1fc) | 0) !== ST_USERDIR) throw new Error(`There's no folder ${parts.join('/')} on the disk`);
    dir = e.block;
  }
  return { ...findIn(blk, dir, name), dir, name };
}

function findIn(blk, dir, name) {
  let prev = 0;
  for (let n = rl(blk(dir), 24 + nameHash(name) * 4); n; n = rl(blk(n), 0x1f0)) {
    if (getName(blk(n)).toUpperCase() === name.toUpperCase()) return { block: n, prev };
    prev = n;
  }
  return { block: 0, prev };
}

// a file taken off the disk: true if it was there
export function deleteAdfFile(adf, path) {
  const blk = (n) => adf.subarray(n * 512, n * 512 + 512);
  const e = findEntry(adf, path);
  if (!e.block) return false;
  const h = blk(e.block);
  const bmp = bitmapOf(adf);
  // its data and extension blocks freed
  for (let t = e.block; t; ) {
    const b = blk(t);
    const n = rl(b, 8);
    for (let k = 0; k < n; k++) bmp.set(rl(b, 24 + (HT - 1 - k) * 4), true);
    bmp.set(t, true);
    t = rl(b, 0x1f8);
  }
  const next = rl(h, 0x1f0);
  if (e.prev) { const p = blk(e.prev); wl(p, 0x1f0, next); blockSum(p); } else { const d = blk(e.dir); wl(d, 24 + nameHash(e.name) * 4, next); blockSum(d); }
  blockSum(bmp.bm, 0);
  return true;
}

// a file written onto the disk (in place of one of that name), its folder already there
export function writeAdfFile(adf, path, bytes, date = new Date()) {
  const blk = (n) => adf.subarray(n * 512, n * 512 + 512);
  deleteAdfFile(adf, path);
  const e = findEntry(adf, path);
  checkName(e.name);
  const bmp = bitmapOf(adf);
  const order = [];
  for (let n = ROOT + 1; n < BLOCKS; n++) order.push(n);
  for (let n = 2; n < ROOT; n++) order.push(n);
  const taken = [];
  const next = () => {
    const n = order.find((x) => bmp.free(x));
    if (n === undefined) { for (const t of taken) bmp.set(t, true); throw Object.assign(new Error('The disk is full'), { diskFull: true }); }
    bmp.set(n, false);
    taken.push(n);
    return n;
  };
  const nData = Math.ceil(bytes.length / 488);
  const header = next();
  const exts = Array.from({ length: Math.max(0, Math.ceil(nData / HT) - 1) }, next);
  const data = Array.from({ length: nData }, next);
  const [days, mins, ticks] = amigaDate(date);
  const h = blk(header);
  h.fill(0);
  wl(h, 0, T_HEADER); wl(h, 4, header); wl(h, 16, data[0] || 0); wl(h, 0x144, bytes.length);
  wl(h, 0x1a4, days); wl(h, 0x1a8, mins); wl(h, 0x1ac, ticks);
  setName(h, e.name);
  wl(h, 0x1f4, e.dir); wl(h, 0x1f8, exts[0] || 0); wl(h, 0x1fc, ST_FILE >>> 0);
  const tables = [header, ...exts];
  tables.forEach((t, i) => {
    const b = blk(t);
    if (i > 0) { b.fill(0); wl(b, 0, T_LIST); wl(b, 4, t); wl(b, 0x1f4, header); wl(b, 0x1f8, tables[i + 1] || 0); wl(b, 0x1fc, ST_FILE >>> 0); }
    const mine = data.slice(i * HT, i * HT + HT);
    mine.forEach((d, k) => wl(b, 24 + (HT - 1 - k) * 4, d));
    wl(b, 8, mine.length);
  });
  data.forEach((d, i) => {
    const b = blk(d);
    b.fill(0);
    const part = bytes.subarray(i * 488, i * 488 + 488);
    wl(b, 0, T_DATA); wl(b, 4, header); wl(b, 8, i + 1); wl(b, 12, part.length); wl(b, 16, data[i + 1] || 0);
    b.set(part, 24);
    blockSum(b);
  });
  for (const t of tables) blockSum(blk(t));
  // at the end of its hash chain
  if (e.prev) { const p = blk(e.prev); wl(p, 0x1f0, header); blockSum(p); } else { const d = blk(e.dir); wl(d, 24 + nameHash(e.name) * 4, header); blockSum(d); }
  blockSum(bmp.bm, 0);
  return taken;
}
