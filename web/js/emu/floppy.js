// The Amiga's floppy drives and Paula's disk DMA for AmigaEmu, written for it in 2026. GPL v2
// or later, see LICENSE.
//
// The drives (DF0: to DF3:; DF0: is in every Amiga, the others are there when asked for) are
// worked by CIA-B's port B, as the Hardware Reference Manual describes them:
//
//   bit 7 /MTR    the motor, latched by a drive when its /SEL goes low
//   bits 6-3 /SEL3-/SEL0  a drive selected while its line is low
//   bit 2 /SIDE   the head: low the upper (side 1), high the lower (side 0)
//   bit 1 DIR     the way a step goes: high out (to cylinder 0), low in
//   bit 0 /STEP   a step on each high-to-low edge (a selected drive)
//
// and answer on CIA-A's port A (each line low while a selected drive pulls it): bit 5 /RDY (the
// motor up to speed; with the motor off, the drive's ID a bit at a time: a 3.5" double density
// drive's is all ones, so /RDY low), bit 4 /TK0 (the head on cylinder 0), bit 3 /WPRO (the disk
// write-protected) and bit 2 /CHNG (low from the disk being taken out, or from switching on,
// until a step with a disk in). The selected drive's index hole pulses CIA-B's FLAG (ICR bit 4)
// once a turn.
//
// A disk turns at 300 revolutions a minute: 200 ms a turn, the bits 2 microseconds apart (FAST in
// ADKCON: MFM), so a word passes the head every 113.5 colour clocks and a track holds 6,250 words
// (TRACK_WORDS). Every drive's disk is at the same place in its turn (one clock for them all).
// Paula's disk DMA (DSKPT, DSKLEN written twice with bit 15 set, DSKSYNC, ADKCON's WORDSYNC,
// DMACON's DSKEN) reads each word as it passes into chip RAM, or writes words from chip RAM onto
// the track. With WORDSYNC set a read waits for the sync word (not stored itself; the words after
// it are, a second sync word among them). DSKSYN (INTREQ bit 12) each time the sync word passes,
// DSKBLK (bit 1) when the length is done. DSKBYTR gives the last byte, DMAON, DISKWRITE and
// WORDEQUAL. The words go into chip RAM in Agnus's disk slots without holding up the CPU (they
// are odd slots), brought up to date at slot $09 of each line and whenever a disk register is
// read or written: so a word lands up to a line late, near enough for any loader.
//
// An .adf (880K: 80 cylinders, 2 sides, 11 sectors of 512 bytes) is made into MFM tracks as
// AmigaDOS writes them (each the 11 sectors from the index, then the gap): a sector is two zero
// bytes, two sync words ($4489), the header (format $FF, track, sector, sectors to the gap: odd
// bits then even bits), 16 bytes of label, the header's and the data's checksums (the XOR of
// their odd and even longs' data bits) and the 512 bytes (the 128 longs' odd bits, then their
// even bits), with the clock bits between. A written track is read back into the .adf (its
// sectors found by their sync words, each kept when its checksum is right): adf() gives it.

export const TRACK_WORDS = 6250;
export const WORD_CCK = 113.5;
export const CYLINDERS = 80;
export const SECTORS = 11;
export const ADF_SIZE = CYLINDERS * 2 * SECTORS * 512;
const SECTOR_WORDS = 544;
const SYNC = 0x4489;

// the clock bits put between a long's data bits (at $55555555), the bit before it given
function clocked(x, prev) {
  x &= 0x55555555;
  const clock = ~((x >>> 1) | (prev << 31) | (x << 1)) & 0xaaaaaaaa;
  return (x | clock) >>> 0;
}

// an .adf's track (0-159) as MFM words, as AmigaDOS writes it
export function encodeTrack(adf, track) {
  const out = new Uint16Array(TRACK_WORDS);
  let at = 0;
  let prev = 0;
  const long = (v) => { const c = clocked(v, prev); prev = v & 1; out[at++] = c >>> 16; out[at++] = c & 0xffff; };
  const raw = (w) => { out[at++] = w; prev = w & 1; };
  const odd = (v) => (v >>> 1) & 0x55555555;
  const even = (v) => v & 0x55555555;
  const base = track * SECTORS * 512;
  for (let s = 0; s < SECTORS; s++) {
    long(0); // two zero bytes before the sync
    raw(SYNC); raw(SYNC);
    const info = ((0xff << 24) | (track << 16) | (s << 8) | (SECTORS - s)) >>> 0;
    const data = [];
    for (let i = 0; i < 128; i++) {
      const o = base + s * 512 + i * 4;
      data.push(adf && o + 3 < adf.length ? ((adf[o] << 24) | (adf[o + 1] << 16) | (adf[o + 2] << 8) | adf[o + 3]) >>> 0 : 0);
    }
    const header = [odd(info), even(info), 0, 0, 0, 0, 0, 0, 0, 0];
    let hsum = 0;
    for (const v of header) hsum ^= v;
    let dsum = 0;
    const dodd = data.map(odd), deven = data.map(even);
    for (const v of dodd) dsum ^= v;
    for (const v of deven) dsum ^= v;
    hsum >>>= 0; dsum >>>= 0;
    for (const v of header) long(v);
    long(odd(hsum)); long(even(hsum));
    long(odd(dsum)); long(even(dsum));
    for (const v of dodd) long(v);
    for (const v of deven) long(v);
  }
  while (at < TRACK_WORDS) {
    const c = clocked(0, prev); prev = 0;
    out[at++] = c >>> 16;
    if (at < TRACK_WORDS) out[at++] = c & 0xffff;
  }
  return out;
}

// the sectors found on an MFM track (by their sync words, wrapping round): [{ track, sector,
// data: Uint8Array(512), ok }] (ok: both checksums right)
export function decodeTrack(words) {
  const n = words.length;
  const w = (i) => words[((i % n) + n) % n];
  const L = (i) => ((w(i) << 16) | w(i + 1)) >>> 0;
  const both = (i, j) => ((((L(i) & 0x55555555) << 1) | (L(j) & 0x55555555)) >>> 0);
  const found = [];
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    if (w(i) !== SYNC || w(i + 1) === SYNC) continue;
    // i: the last sync word; the header's longs from i + 1
    const p = i + 1;
    const info = both(p, p + 2);
    if (info >>> 24 !== 0xff) continue;
    let hsum = 0;
    for (let k = 0; k < 10; k++) hsum ^= L(p + k * 2) & 0x55555555;
    const hs = both(p + 20, p + 22);
    let dsum = 0;
    for (let k = 0; k < 256; k++) dsum ^= L(p + 28 + k * 2) & 0x55555555;
    const ds = both(p + 24, p + 26);
    const data = new Uint8Array(512);
    for (let k = 0; k < 128; k++) {
      const v = both(p + 28 + k * 2, p + 28 + 256 + k * 2);
      data[k * 4] = v >>> 24; data[k * 4 + 1] = (v >>> 16) & 0xff; data[k * 4 + 2] = (v >>> 8) & 0xff; data[k * 4 + 3] = v & 0xff;
    }
    const track = (info >>> 16) & 0xff, sector = (info >>> 8) & 0xff;
    const key = `${track}/${sector}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ track, sector, data, ok: (hsum >>> 0) === hs && (dsum >>> 0) === ds });
  }
  return found;
}

class Drive {
  constructor(n) {
    this.n = n;
    this.connected = n === 0;
    this.adf = null;
    this.tracks = []; // MFM words of each track, made when first read
    this.dirty = new Set(); // tracks written by DMA, not yet read back into the .adf
    this.writeProtected = false;
    this.cyl = 0;
    this.motor = false;
    this.changed = true; // /CHNG low until a step with a disk in
    this.sel = false;
  }

  insert(adf, writeProtected = false) {
    if (adf.length !== ADF_SIZE) throw new Error(`An .adf is ${ADF_SIZE} bytes (880K); this one is ${adf.length}`);
    this.adf = Uint8Array.from(adf);
    this.tracks = [];
    this.dirty.clear();
    this.writeProtected = writeProtected;
    this.changed = true;
  }

  eject() {
    this.flush();
    this.adf = null;
    this.tracks = [];
    this.changed = true;
  }

  trackWords(t) {
    if (!this.tracks[t]) this.tracks[t] = encodeTrack(this.adf, t);
    return this.tracks[t];
  }

  // the written tracks' sectors back into the .adf
  flush() {
    if (!this.adf) return;
    for (const t of this.dirty) {
      for (const s of decodeTrack(this.tracks[t])) {
        if (s.ok && s.track === t && s.sector < SECTORS) this.adf.set(s.data, (t * SECTORS + s.sector) * 512);
      }
    }
    this.dirty.clear();
  }
}

export class Floppy {
  constructor(m) {
    this.m = m;
    this.drives = [0, 1, 2, 3].map((n) => new Drive(n));
    this.reset();
  }

  reset() {
    this.out = 0xff; // CIA-B port B as the drives see it
    this.side = 0;
    this.dir = 1;
    this.ptr = 0;
    this.len = 0;
    this.lastLen = 0;
    this.dma = 0; // 0 off, 1 reading, 2 writing
    this.waitSync = false;
    this.dsksync = SYNC;
    this.lastWord = -1; // the last word (counted from the machine's start) dealt with
    this.byte = 0;
    this.byteReady = false;
    this.equal = false;
    for (const d of this.drives) { d.motor = false; d.sel = false; d.cyl = 0; }
  }

  get drive0() { return this.drives[0]; }

  // a disk image (.adf) into a drive
  insert(adf, { drive = 0, writeProtected = false } = {}) {
    const d = this.drives[drive];
    d.connected = true;
    d.insert(adf, writeProtected);
  }

  eject(drive = 0) { this.drives[drive].eject(); }

  // the disk in a drive as it is now, its written tracks read back (null if none)
  adf(drive = 0) {
    const d = this.drives[drive];
    if (!d.adf) return null;
    d.flush();
    return d.adf;
  }

  // the selected drives (connected ones)
  selected() { return this.drives.filter((d) => d.connected && d.sel); }

  // CIA-B's port B changed (out: what the pins show)
  portB(out) {
    const was = this.out;
    this.sync();
    this.out = out;
    this.side = out & 4 ? 0 : 1;
    this.dir = out & 2 ? 1 : 0;
    for (const d of this.drives) {
      const bit = 8 << d.n;
      const sel = !(out & bit);
      // the motor's line latched as the drive is selected
      if (sel && (was & bit) && d.connected) d.motor = !(out & 0x80);
      d.sel = sel;
    }
    // a step on /STEP's falling edge
    if ((was & 1) && !(out & 1)) {
      for (const d of this.selected()) {
        if (this.dir) { if (d.cyl > 0) d.cyl--; } else if (d.cyl < CYLINDERS + 3) d.cyl++;
        if (d.adf) d.changed = false;
      }
    }
  }

  // CIA-A port A's bits 2-5 (the rest left set)
  inputs() {
    let v = 0x3c;
    for (const d of this.selected()) {
      v &= ~0x20; // /RDY: up to speed, or the ID's ones
      if (d.cyl === 0) v &= ~0x10;
      if (!d.adf || d.writeProtected) v &= ~0x08;
      if (d.changed || !d.adf) v &= ~0x04;
    }
    return v;
  }

  // the drive whose data reaches Paula: the first selected one with its motor on and a disk
  reading() {
    for (const d of this.drives) if (d.connected && d.sel && d.motor) return d;
    return null;
  }

  // ---------------------------------------------------------------- the registers
  write(reg, v) {
    this.sync();
    switch (reg) {
      case 0x020: this.ptr = ((v & 0x1f) << 16) | (this.ptr & 0xffff); break;
      case 0x022: this.ptr = (this.ptr & 0x1f0000) | (v & 0xfffe); break;
      case 0x024: {
        if (!(v & 0x8000)) { this.dma = 0; this.lastLen = v; break; }
        // DMA starts on the second write with bit 15 set
        if (this.lastLen & 0x8000) {
          this.len = v & 0x3fff;
          this.dma = this.len ? (v & 0x4000 ? 2 : 1) : 0;
          this.waitSync = this.dma === 1 && (this.m.agnus.adkcon & 0x400) !== 0;
        }
        this.lastLen = v;
        break;
      }
      case 0x07e: this.dsksync = v; break;
    }
  }

  // DSKBYTR (peek: for tools, BYTEREADY left as it is)
  dskbytr(peek = false) {
    this.sync();
    const v = (this.byteReady ? 0x8000 : 0) | (this.dma && this.dmaOn() ? 0x4000 : 0) | (this.dma === 2 ? 0x2000 : 0) | (this.equal ? 0x1000 : 0) | this.byte;
    if (!peek) this.byteReady = false;
    return v;
  }

  dmaOn() { return (this.m.agnus.dmacon & 0x210) === 0x210; }

  // ---------------------------------------------------------------- the disk turning
  // the words that have passed the head up to the chips' time now
  sync(cck = this.m.agnus.cck) {
    const now = Math.floor(cck / WORD_CCK);
    if (now <= this.lastWord) return;
    const d = this.reading();
    if (!d && !this.dma) { this.lastWord = now; this.equal = false; return; }
    // (a long time skipped with nothing to do: only the last turn's words matter)
    let w = this.lastWord + 1;
    if (now - w > TRACK_WORDS * 2 && !this.dma) w = now - TRACK_WORDS;
    for (; w <= now; w++) this.word(w, d);
    this.lastWord = now;
  }

  word(w, d) {
    const pos = w % TRACK_WORDS;
    if (pos === 0 && d) this.m.ciaB.flag(0x10); // the index hole
    const track = d ? d.cyl * 2 + this.side : 0;
    const words = d && d.adf && d.cyl < CYLINDERS ? d.trackWords(track) : null;
    if (this.dma === 2) {
      if (!this.dmaOn()) return;
      const m = this.m, a = this.ptr & m.chipMask;
      const v = (m.chip[a] << 8) | m.chip[a + 1];
      this.ptr = (this.ptr + 2) & 0x1ffffe;
      if (words && !d.writeProtected) { words[pos] = v; d.dirty.add(track); }
      if (--this.len <= 0) this.done();
      return;
    }
    const v = words ? words[pos] : 0;
    this.byte = v & 0xff;
    this.byteReady = true;
    this.equal = v === this.dsksync;
    if (this.equal) this.m.agnus.setIntreq(0x8000 | 0x1000);
    if (this.dma === 1 && this.dmaOn()) {
      if (this.waitSync) { if (this.equal) this.waitSync = false; return; }
      const m = this.m, a = this.ptr & m.chipMask;
      m.chip[a] = v >> 8; m.chip[a + 1] = v & 0xff;
      this.ptr = (this.ptr + 2) & 0x1ffffe;
      if (--this.len <= 0) this.done();
    }
  }

  done() {
    this.dma = 0;
    this.len = 0;
    this.m.agnus.setIntreq(0x8000 | 0x0002);
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      out: this.out, side: this.side, dir: this.dir, ptr: this.ptr, len: this.len, lastLen: this.lastLen, dma: this.dma, waitSync: this.waitSync,
      dsksync: this.dsksync, lastWord: this.lastWord, byte: this.byte, byteReady: this.byteReady, equal: this.equal,
      drives: this.drives.map((d) => { d.flush(); return { connected: d.connected, adf: d.adf ? d.adf.slice() : null, writeProtected: d.writeProtected, cyl: d.cyl, motor: d.motor, changed: d.changed, sel: d.sel }; }),
    };
  }

  loadState(s) {
    if (!s) return;
    const { drives, ...rest } = s;
    Object.assign(this, rest);
    drives.forEach((x, i) => {
      const d = this.drives[i];
      Object.assign(d, { connected: x.connected, writeProtected: x.writeProtected, cyl: x.cyl, motor: x.motor, changed: x.changed, sel: x.sel });
      d.adf = x.adf ? Uint8Array.from(x.adf) : null;
      d.tracks = [];
      d.dirty.clear();
    });
  }
}
