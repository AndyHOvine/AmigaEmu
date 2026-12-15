// What a file is, for AmigaEmu (from STEmu's, by HEWCO). GPL v2 or later, see LICENSE.
//
// An AmigaDOS program (a hunk file: any file starting $000003F3, whatever its name), a ZIP
// holding a game's files (all of them go onto the program's drive, and the program to run is
// chosen among them), or any other file (a data file for the drive). Works in Node too (the
// build uses it).

export function isZip(bytes) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function isHunk(bytes) {
  return bytes.length >= 24 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 3 && bytes[3] === 0xf3;
}

// 'zip', 'program' or 'file'
export function detectType(name, bytes) {
  if (isZip(bytes)) return 'zip';
  if (isHunk(bytes)) return 'program';
  return 'file';
}

// the drive's name for a file: upper case, / between folders, no device
export function amigaName(name) {
  return String(name).replace(/\\/g, '/').replace(/^[^/:]*:/, '').replace(/^\/+/, '').toUpperCase();
}

export async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid ZIP file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const usize = dv.getUint32(p + 24, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflate(raw, crc, usize);
    else continue;
    files.push({ name: name.split('/').pop(), path: name, data });
  }
  return files;
}

// a ZIP's deflated file, wrapped as gzip (which every browser's DecompressionStream reads)
async function inflate(raw, crc, size) {
  const gz = new Uint8Array(raw.length + 18);
  gz.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
  gz.set(raw, 10);
  const t = raw.length + 10;
  for (let i = 0; i < 4; i++) {
    gz[t + i] = (crc >>> (8 * i)) & 0xff;
    gz[t + 4 + i] = (size >>> (8 * i)) & 0xff;
  }
  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// the files in a file (a ZIP's, with their folders, or itself), with their types
export async function expand(name, bytes) {
  const type = detectType(name, bytes);
  if (type !== 'zip') return [{ name: amigaName(name.split(/[\\/]/).pop()), type, data: bytes }];
  const out = [];
  for (const f of await unzip(bytes)) {
    const t = detectType(f.name, f.data);
    if (t !== 'zip') out.push({ name: amigaName(f.path), type: t, data: f.data });
  }
  // a ZIP holding one folder: its contents at the top of the drive
  const tops = new Set(out.map((f) => f.name.split('/')[0]));
  if (tops.size === 1 && out.every((f) => f.name.includes('/'))) for (const f of out) f.name = f.name.slice(f.name.indexOf('/') + 1);
  return out;
}

// what to run among a game's files: the one named, else the only program, else the first
// program in the top folder (one with no extension first, as AmigaDOS's commands are)
export function pickProgram(files, want) {
  const names = files.map((f) => f.name);
  if (want) {
    const w = amigaName(want);
    const hit = names.find((n) => n === w || n.split('/').pop() === w);
    if (hit) return hit;
  }
  const progs = files.filter((f) => f.type === 'program');
  const top = progs.filter((f) => !f.name.includes('/'));
  const list = top.length ? top : progs;
  if (!list.length) return null;
  const rank = (n) => (n.split('/').pop().includes('.') ? 1 : 0);
  return list.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))[0].name;
}
