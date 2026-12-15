// Denise (and Lisa's OCS/ECS part) for AmigaEmu: the picture, written for it in 2026. GPL v2 or
// later, see LICENSE.
//
// Each line keeps a log, in the order they happen, of the words Agnus fetches into BPL1DAT-
// BPL6DAT (plane 1's loading all six into the shift registers) and of what is written to the
// colour registers, BPLCON0-2 and the display window, with the colour clock (hpos) of each. At
// the line's end the line is drawn from the log:
//
//   - A load at colour clock c shows its first pixel at lores position h = 2c + 3, plus the
//     playfield's BPLCON1 delay (odd planes bits 3-0, even planes bits 7-4, in lores pixels:
//     two hires pixels a step). So DDFSTRT $38's first word shows at DIWSTRT's $81, as the
//     HRM's formula has it (DDFSTRT = DIWSTRT / 2 - 8.5). A word is 16 pixels, lores or hires
//     as BPLCON0 says at its load; a later load replaces what the earlier one had left.
//   - A register written at colour clock c changes the picture from h = 2c + 3 on (the same
//     place as a word loaded then): a colour changed by the copper part way along a line shows
//     from there, in the border too. (Unchecked against a real machine: the delay is AmigaEmu's
//     choice, the same for the CPU and the copper.)
//   - The display window: horizontally from DIWSTRT's h (H8 = 0) to DIWSTOP's (H8 = 1), with
//     ECS's DIWHIGH when written after them; vertically Agnus's comparators (agnus.js). Outside
//     it the border, colour 0.
//   - The modes: 1-6 planes in lores, 1-4 in hires, Extra Half-Brite (6 planes, not HAM or dual
//     playfield: colours 32-63 are 0-31 at half brightness), HAM6 (the hold register starting
//     each line at colour 0 where the window opens), dual playfield (planes 1, 3, 5 colours
//     0-7, planes 2, 4, 6 colours 8-15, BPLCON2's PF2PRI putting playfield 2 in front).
//
// The frame (fb, 0xAABBGGRR) is 800 x 287 pixels: hires pixels across (a lores pixel is two),
// lores positions h $49 to $1D9 (400 lores pixels), and lines (vpos) 26 to 312. The standard
// 320 x 256 window (DIWSTRT $2C81, DIWSTOP $2CC1) is at x 112-751 (lores 56-375) and y 18-273.
// While interlace is on the frame is 800 x 574: the long frame's lines on even rows, the short
// frame's on odd. The sprites are sprites.js's, mixed in by draw().
//
// The A1200's Lisa (AGA) is drawAga(): the same log, the loads kept apart (each plane's 1, 2 or 4
// words as FMODE fetched them, agnus.js), and:
//   - 256 colour registers of 24 bits (pal24, 0xRRGGBB): COLOR00-31 reach bank BPLCON3 bits
//     15-13; a write with LOCT (bit 9) clear sets the high nibbles and the low ones the same
//     ($0RGB as $RRGGBB, so OCS programs look the same), with LOCT set only the low nibbles.
//     Reading a colour register gives 0 (amiga.js), as the hardware.
//   - 1-8 planes (BPLCON0's BPU3, bit 4, the 8th), lores, hires and super-hires (BPLCON0 bit 6:
//     a line with super-hires pixels is drawn at twice the frame's width into fbS, 1600 across,
//     and each fb pixel is the mean of its two); 7 and 8 planes and 6 with KILLEHB (BPLCON2 bit 9)
//     index the colours straight, 6 without it Extra Half-Brite (half of the 24-bit colour,
//     0xFF to 0x7F); BPLCON4's BPLAM (bits 15-8) XORed into a pixel's colour.
//   - HAM8 (8 planes, HAM: planes 1-2 the control, 3-8 the value: a base colour 0-63, or the
//     top 6 bits of blue, red or green with the low 2 kept) and HAM6 in any resolution (its
//     4-bit value given to both nibbles of the gun, as on OCS: unchecked, WinUAE as remembered
//     clears the low nibble).
//   - Dual playfield of up to 4 planes each: the first (odd planes) colours 0-15, the second
//     (even planes) PF2OF's offset (BPLCON3 bits 12-10: 0, 2, 4, 8, 16, 32, 64, 128) on.
//   - BPLCON1's AGA bits: each playfield's delay in quarter lores pixels, 0-255 (PF1H0-1 in bits
//     8-9, PF1H2-5 in 0-3, PF1H6-7 in 10-11; the second playfield's in 12-13, 4-7, 14-15); a
//     quarter pixel is only seen on a super-hires line, a half one from hires lines on.
//   - With ECSENA (BPLCON0 bit 0): BRDRBLNK (BPLCON3 bit 5) the border black, BRDSPRT (bit 1)
//     the sprites shown in the border too.
//   - The sprites' colours from BPLCON4's ESPRM (bits 7-4, the even sprites' bank of 16) and
//     OSPRM (3-0, the odd ones' and attached pairs'): sprites.js.
// Unchecked against a real A1200: where each fetch width's first pixel shows (the same place as
// OCS's for a fetch starting at the same DDFSTRT), HAM6's low nibble, the attached pairs' bank.

export const FB_W = 800;
export const FB_LINES = 287;
export const FB_H0 = 0x49; // the lores position of the frame's first pixel
export const FB_V0 = 26; // the line on its first row
export const STD_X = (0x81 - FB_H0) * 2; // where the standard window's first pixel is
export const STD_Y = 0x2c - FB_V0;
const DELAY = 3; // h = 2c + DELAY
const PF2OF = [0, 2, 4, 8, 16, 32, 64, 128]; // BPLCON3's PF2OF: the second playfield's colours from
// the planes BPLCON0 has (BPU3, bit 4, the 8th on AGA)
const bpuAga = (con0) => { const n = ((con0 >> 12) & 7) | (con0 & 0x10 ? 8 : 0); return n > 8 ? 8 : n; };
// a 24-bit colour (0xRRGGBB) as the frame's pixel (0xAABBGGRR)
const abgr = (c) => (0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)) >>> 0;

// log kinds
const L_LOAD = 1, L_REG = 2;

export class Denise {
  constructor(m) {
    this.m = m;
    this.fb = new Uint32Array(FB_W * FB_LINES * 2);
    this.width = FB_W;
    this.height = FB_LINES;
    this.palette = new Uint16Array(32);
    this.dat = new Uint16Array(7);
    this.log = []; // [kind, h, ...]
    this.pix = new Uint8Array(FB_W);
    this.rgb = new Uint32Array(4096);
    for (let c = 0; c < 4096; c++) this.rgb[c] = (0xff000000 | (((c & 15) * 17) << 16) | ((((c >> 4) & 15) * 17) << 8) | (((c >> 8) & 15) * 17)) >>> 0;
    this.aga = !!m.aga;
    if (this.aga) {
      this.pal24 = new Uint32Array(256); // the colours (0xRRGGBB)
      this.startPal24 = new Uint32Array(256); // as the line started
      this.palA = new Uint32Array(256); // as the line is drawn
      this.datA = new Uint16Array(9 * 4); // each plane's words (up to 4: FMODE's fetch)
      this.loadsA = []; // the line's loads: [h, BPLCON0, BPLCON1, words a plane, 8 planes x 4 words] ...
      this.pixA = new Uint8Array(FB_W * 2);
      this.fbS = new Uint32Array(FB_W * 2 * FB_LINES * 2); // the frame at super-hires pixels
    }
    this.reset();
  }

  reset() {
    this.palette.fill(0);
    this.bplcon0 = 0;
    this.bplcon1 = 0;
    this.bplcon2 = 0;
    this.bplcon3 = 0;
    this.bplcon4 = 0;
    this.diwstrt = 0;
    this.diwstop = 0;
    this.diwhigh = 0;
    this.diwHighOn = false;
    this.dat.fill(0);
    this.log.length = 0;
    this.frames = 0;
    this.lace = false;
    this.lof = 1;
    this.frameCompleted = 0;
    this.fb.fill(0xff000000);
    this.height = FB_LINES;
    if (this.aga) {
      this.pal24.fill(0);
      this.datA.fill(0);
      this.loadsA.length = 0;
      this.fbS.fill(0xff000000);
    }
  }

  // ---------------------------------------------------------------- from Agnus, the CPU, the copper
  // a plane's word fetched (or written) at colour clock h; plane 1 loads them all
  bpldat(plane, w, h) {
    if (this.aga) {
      // (the CPU's or copper's word: the plane's first, the rest 0)
      const d = this.datA;
      d[plane * 4] = w; d[plane * 4 + 1] = 0; d[plane * 4 + 2] = 0; d[plane * 4 + 3] = 0;
      this.loadA(plane, 1, h);
      return;
    }
    this.dat[plane] = w;
    if (plane === 1) {
      const d = this.dat;
      this.log.push(L_LOAD, h, d[1], d[2], d[3], d[4], d[5], d[6], this.bplcon0, this.bplcon1);
    }
  }

  // AGA: plane's nw words in datA, fetched at colour clock h; plane 1's load all the planes
  loadA(plane, nw, h) {
    if (plane !== 1) return;
    const l = this.loadsA;
    l.push(h, this.bplcon0, this.bplcon1, nw);
    const d = this.datA;
    for (let i = 4; i < 36; i++) l.push(d[i]);
  }

  // a register written at colour clock h (the colours, BPLCON0-4, the window): logged, and kept
  write(reg, v, h) {
    this.log.push(L_REG, h, reg, v);
    this.apply(reg, v);
  }

  apply(reg, v) {
    if (reg >= 0x180 && reg < 0x1c0) {
      if (this.aga) {
        Denise.colour24(this.pal24, (reg - 0x180) >> 1, v, this.bplcon3);
        // (palette: bank 0's colours as an OCS program set them)
        if (this.bplcon3 & 0xe200) return;
      }
      this.palette[(reg - 0x180) >> 1] = v & 0xfff;
      return;
    }
    switch (reg) {
      case 0x100: this.bplcon0 = v; break;
      case 0x102: this.bplcon1 = v; break;
      case 0x104: this.bplcon2 = v; break;
      case 0x106: this.bplcon3 = v; break;
      case 0x10c: this.bplcon4 = v; break;
      case 0x08e: this.diwstrt = v; this.diwHighOn = false; break;
      case 0x090: this.diwstop = v; this.diwHighOn = false; break;
      case 0x1e4: this.diwhigh = v; this.diwHighOn = this.m.ecs; break;
    }
  }

  startLine() {
    // the state the line starts with, for drawing it: the log replays the changes
    this.start = {
      palette: this.palette.slice(), bplcon0: this.bplcon0, bplcon2: this.bplcon2, diwstrt: this.diwstrt, diwstop: this.diwstop,
      diwhigh: this.diwhigh, diwHighOn: this.diwHighOn, bplcon3: this.bplcon3, bplcon4: this.bplcon4,
    };
    this.log.length = 0;
    if (this.aga) {
      this.startPal24.set(this.pal24);
      this.loadsA.length = 0;
    }
    if (this.m.sprites) this.m.sprites.startLine();
  }

  endLine(vpos, vdiw) {
    if (vpos >= FB_V0 && this.start) {
      const row = this.lace ? (vpos - FB_V0) * 2 + (this.lof ? 0 : 1) : vpos - FB_V0;
      if (row < this.height) this.draw(row * FB_W, vdiw);
    }
  }

  endFrame(frame, lof, lace) {
    this.frames = frame;
    this.frameCompleted = 1;
    this.lof = lof;
    if (lace !== this.lace) {
      this.lace = lace;
      this.height = lace ? FB_LINES * 2 : FB_LINES;
    }
  }

  // AGA: colour register i (0-31) of BPLCON3's bank written with v in pal (0xRRGGBB): with LOCT
  // the low nibbles, else the high ones and the low ones the same
  static colour24(pal, i, v, con3) {
    const k = (((con3 >> 13) & 7) << 5) | (i & 31);
    const r = (v >> 8) & 15, g = (v >> 4) & 15, b = v & 15;
    if (con3 & 0x200) pal[k] = (pal[k] & 0xf0f0f0) | (r << 16) | (g << 8) | b;
    else pal[k] = ((r * 17) << 16) | ((g * 17) << 8) | (b * 17);
  }

  // the colour of register k (0-255) now, as the frame's pixel (0xAABBGGRR): AGA's 24 bits, or
  // OCS's 12 (k 0-31)
  colourOf(k) { return this.aga ? abgr(this.pal24[k & 255]) : this.rgb[this.palette[k & 31]]; }

  // ---------------------------------------------------------------- drawing a line
  draw(at, vdiw) {
    if (this.aga) { this.drawAga(at, vdiw); return; }
    const fb = this.fb, pix = this.pix, log = this.log, rgb = this.rgb;
    const st = this.start;
    // the sprites' pixels on this line (sprites.js): mixed in below where the window is open
    const spr = this.m.sprites;
    const sprOn = spr ? spr.render() : false;
    pix.fill(0);
    // the planes' pixels, from the loads
    if (vdiw) {
      for (let i = 0; i < log.length;) {
        if (log[i] !== L_LOAD) { i += 4; continue; }
        const c = log[i + 1], con0 = log[i + 8], con1 = log[i + 9];
        const hires = (con0 & 0x8000) !== 0;
        let n = (con0 >> 12) & 7;
        if (hires && n > 4) n = 4; else if (n > 6) n = 6;
        const w = hires ? 1 : 2;
        for (let p = 1; p <= n; p++) {
          const word = log[i + 1 + p];
          const delay = p & 1 ? con1 & 15 : (con1 >> 4) & 15;
          let x = (2 * c + DELAY + delay - FB_H0) * 2;
          const bit = 1 << (p - 1), keep = ~bit;
          for (let b = 15; b >= 0; b--) {
            const on = (word >> b) & 1;
            for (let k = 0; k < w; k++, x++) {
              if (x < 0 || x >= FB_W) continue;
              pix[x] = on ? pix[x] | bit : pix[x] & keep;
            }
          }
        }
        i += 10;
      }
    }
    // the colours, left to right, with the registers' changes where they happen
    const pal = new Uint16Array(st.palette);
    let con0 = st.bplcon0, con2 = st.bplcon2, dstrt = st.diwstrt, dstop = st.diwstop, dhigh = st.diwhigh, dhOn = st.diwHighOn;
    let nextAt = this.nextChange(0);
    let li = this.found;
    let inWin = false, ham = 0;
    const hstartOf = () => (dstrt & 0xff) | (dhOn && dhigh & 0x20 ? 0x100 : 0);
    const hstopOf = () => (dstop & 0xff) | (dhOn ? (dhigh & 0x2000 ? 0x100 : 0) : 0x100);
    let hstart = hstartOf(), hstop = hstopOf();
    // the window's state at the frame's left edge: opened at hstart on the way there
    if (hstart < FB_H0 && hstart < hstop && hstop > FB_H0) inWin = true;
    for (let x = 0; x < FB_W; x++) {
      // register changes that take effect here
      while (nextAt <= x) {
        const reg = log[li + 2], v = log[li + 3];
        if (reg >= 0x180 && reg < 0x1c0) pal[(reg - 0x180) >> 1] = v & 0xfff;
        else if (reg === 0x100) con0 = v;
        else if (reg === 0x104) con2 = v;
        else if (reg === 0x08e) { dstrt = v; dhOn = false; hstart = hstartOf(); hstop = hstopOf(); }
        else if (reg === 0x090) { dstop = v; dhOn = false; hstart = hstartOf(); hstop = hstopOf(); }
        else if (reg === 0x1e4) { dhigh = v; dhOn = this.m.ecs; hstart = hstartOf(); hstop = hstopOf(); }
        li += 4;
        nextAt = this.nextChange(li);
        li = this.found;
      }
      if (!(x & 1)) {
        const h = FB_H0 + (x >> 1);
        if (h === hstart) { inWin = true; ham = pal[0]; }
        if (h === hstop) inWin = false;
      }
      if (!inWin || !vdiw) { fb[at + x] = rgb[pal[0]]; continue; }
      const p = pix[x];
      let n = (con0 >> 12) & 7;
      const hires = (con0 & 0x8000) !== 0;
      if (hires && n > 4) n = 4; else if (n > 6) n = 6;
      let c;
      if (con0 & 0x800 && !hires && n >= 5) {
        // HAM6
        const v = p & 15;
        switch ((p >> 4) & 3) {
          case 0: ham = pal[v]; break;
          case 1: ham = (ham & 0xff0) | v; break;
          case 2: ham = (ham & 0x0ff) | (v << 8); break;
          default: ham = (ham & 0xf0f) | (v << 4); break;
        }
        c = ham;
      } else if (con0 & 0x400) {
        // dual playfield
        const m = (1 << n) - 1, q = p & m;
        const p1 = (q & 1) | ((q >> 1) & 2) | ((q >> 2) & 4);
        const p2 = ((q >> 1) & 1) | ((q >> 2) & 2) | ((q >> 3) & 4);
        if (con2 & 0x40) c = p2 ? pal[8 + p2] : p1 ? pal[p1] : pal[0];
        else c = p1 ? pal[p1] : p2 ? pal[8 + p2] : pal[0];
      } else {
        const q = p & ((1 << n) - 1);
        if (q < 32) c = pal[q];
        else c = (pal[q - 32] >> 1) & 0x777; // Extra Half-Brite
      }
      if (sprOn || (spr && !(spr.clxdat & 1))) c = spr.mix(x, p, n, (con0 & 0x400) !== 0 && !(con0 & 0x800), con2, pal, c);
      fb[at + x] = rgb[c];
    }
  }

  // AGA's line (see the top): at hires pixels, or super-hires ones when a load on the line is
  // super-hires (S 2), into fbS (1600 across) and fb (800, each pixel the mean of its two)
  drawAga(at, vdiw) {
    const fb = this.fb, fbS = this.fbS, log = this.log, loads = this.loadsA, st = this.start;
    const spr = this.m.sprites;
    const sprOn = spr ? spr.render() : false;
    let S = 1;
    if (vdiw) for (let i = 0; i < loads.length; i += 36) if (loads[i + 1] & 0x40) { S = 2; break; }
    const W = FB_W * S;
    const pix = this.pixA;
    pix.fill(0, 0, W);
    if (vdiw) {
      for (let i = 0; i < loads.length; i += 36) {
        const c = loads[i], con0 = loads[i + 1], con1 = loads[i + 2], nw = loads[i + 3];
        const w = con0 & 0x40 ? 1 : con0 & 0x8000 ? S : 2 * S; // a pixel's places
        const n = bpuAga(con0);
        // each playfield's delay in quarter lores pixels
        const d1 = ((con1 >> 8) & 3) | ((con1 & 15) << 2) | (((con1 >> 10) & 3) << 6);
        const d2 = ((con1 >> 12) & 3) | (((con1 >> 4) & 15) << 2) | (((con1 >> 14) & 3) << 6);
        const base = (2 * c + DELAY - FB_H0) * 2 * S;
        for (let p = 1; p <= n; p++) {
          let x = base + (((p & 1 ? d1 : d2) * S) >> 1);
          const bit = 1 << (p - 1), keep = ~bit, o = i + 4 + (p - 1) * 4;
          for (let k = 0; k < nw; k++) {
            const word = loads[o + k];
            for (let b = 15; b >= 0; b--) {
              const on = (word >> b) & 1;
              for (let r = 0; r < w; r++, x++) {
                if (x < 0 || x >= W) continue;
                pix[x] = on ? pix[x] | bit : pix[x] & keep;
              }
            }
          }
        }
      }
    }
    const pal = this.palA;
    pal.set(this.startPal24);
    let con0 = st.bplcon0, con2 = st.bplcon2, con3 = st.bplcon3, con4 = st.bplcon4;
    let dstrt = st.diwstrt, dstop = st.diwstop, dhigh = st.diwhigh, dhOn = st.diwHighOn;
    let nextAt = this.nextChange(0) * S;
    let li = this.found;
    let inWin = false, ham = 0;
    const hstartOf = () => (dstrt & 0xff) | (dhOn && dhigh & 0x20 ? 0x100 : 0);
    const hstopOf = () => (dstop & 0xff) | (dhOn ? (dhigh & 0x2000 ? 0x100 : 0) : 0x100);
    let hstart = hstartOf(), hstop = hstopOf();
    if (hstart < FB_H0 && hstart < hstop && hstop > FB_H0) inWin = true;
    const lores = 2 * S, atS = at * 2;
    let prev = 0;
    for (let x = 0; x < W; x++) {
      while (nextAt <= x) {
        const reg = log[li + 2], v = log[li + 3];
        if (reg >= 0x180 && reg < 0x1c0) Denise.colour24(pal, (reg - 0x180) >> 1, v, con3);
        else if (reg === 0x100) con0 = v;
        else if (reg === 0x104) con2 = v;
        else if (reg === 0x106) con3 = v;
        else if (reg === 0x10c) con4 = v;
        else if (reg === 0x08e) { dstrt = v; dhOn = false; hstart = hstartOf(); hstop = hstopOf(); }
        else if (reg === 0x090) { dstop = v; dhOn = false; hstart = hstartOf(); hstop = hstopOf(); }
        else if (reg === 0x1e4) { dhigh = v; dhOn = true; hstart = hstartOf(); hstop = hstopOf(); }
        li += 4;
        nextAt = this.nextChange(li) * S;
        li = this.found;
      }
      if (x % lores === 0) {
        const h = FB_H0 + x / lores;
        if (h === hstart) { inWin = true; ham = pal[0]; }
        if (h === hstop) inWin = false;
      }
      const hx = S === 2 ? x >> 1 : x;
      let c;
      if (!inWin || !vdiw) {
        // the border: colour 0, black with BRDRBLNK; the sprites with BRDSPRT
        c = con0 & 1 && con3 & 0x20 ? 0 : pal[0];
        if (sprOn && con0 & 1 && con3 & 2) { const sc = spr.col[hx]; if (sc) c = pal[sc]; }
      } else {
        const p = pix[x];
        const n = bpuAga(con0);
        const q = p & ((1 << n) - 1);
        const dual = (con0 & 0x400) !== 0;
        if (con0 & 0x800 && n >= 7) {
          // HAM8
          const v = q >> 2;
          switch (q & 3) {
            case 0: ham = pal[v]; break;
            case 1: ham = (ham & 0xffff03) | (v << 2); break;
            case 2: ham = (ham & 0x03ffff) | (v << 18); break;
            default: ham = (ham & 0xff03ff) | (v << 10); break;
          }
          c = ham;
        } else if (con0 & 0x800 && n >= 5) {
          // HAM6
          const v = (q & 15) * 17;
          switch ((q >> 4) & 3) {
            case 0: ham = pal[q & 15]; break;
            case 1: ham = (ham & 0xffff00) | v; break;
            case 2: ham = (ham & 0x00ffff) | (v << 16); break;
            default: ham = (ham & 0xff00ff) | (v << 8); break;
          }
          c = ham;
        } else if (dual) {
          const p1 = (q & 1) | ((q >> 1) & 2) | ((q >> 2) & 4) | ((q >> 3) & 8);
          const p2 = ((q >> 1) & 1) | ((q >> 2) & 2) | ((q >> 3) & 4) | ((q >> 4) & 8);
          const c2 = (PF2OF[(con3 >> 10) & 7] + p2) & 255;
          if (con2 & 0x40) c = p2 ? pal[c2] : p1 ? pal[p1] : pal[0];
          else c = p1 ? pal[p1] : p2 ? pal[c2] : pal[0];
        } else {
          const k = q ^ (con4 >> 8);
          if (n === 6 && !(con2 & 0x200) && k >= 32) c = (pal[k - 32] >> 1) & 0x7f7f7f; // Extra Half-Brite
          else c = pal[k & 255];
        }
        if (sprOn || (spr && !(spr.clxdat & 1))) c = spr.mix(hx, p, n, dual && !(con0 & 0x800), con2, pal, c);
      }
      const v = abgr(c);
      if (S === 1) {
        fb[at + x] = v;
        fbS[atS + 2 * x] = v;
        fbS[atS + 2 * x + 1] = v;
      } else {
        fbS[atS + x] = v;
        if (x & 1) fb[at + (x >> 1)] = prev === v ? v : (0xff000000 | ((((prev & 0xff00ff) + (v & 0xff00ff)) >>> 1) & 0xff00ff) | ((((prev & 0xff00) + (v & 0xff00)) >>> 1) & 0xff00)) >>> 0;
        prev = v;
      }
    }
  }

  // the frame position (x) where the log's next register change from entry i takes effect
  // (Infinity: none); this.found is that entry
  nextChange(i) {
    const log = this.log;
    while (i < log.length && log[i] === L_LOAD) i += 10;
    this.found = i;
    if (i >= log.length) return Infinity;
    return (2 * log[i + 1] + DELAY - FB_H0) * 2;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      palette: Array.from(this.palette), bplcon0: this.bplcon0, bplcon1: this.bplcon1, bplcon2: this.bplcon2, bplcon3: this.bplcon3,
      diwstrt: this.diwstrt, diwstop: this.diwstop, diwhigh: this.diwhigh, diwHighOn: this.diwHighOn, dat: Array.from(this.dat),
      log: this.log.slice(), start: this.start ? { ...this.start, palette: Array.from(this.start.palette) } : null,
      frames: this.frames, lace: this.lace, lof: this.lof, height: this.height, fb: this.fb.slice(), bplcon4: this.bplcon4,
      aga: this.aga ? { pal24: Array.from(this.pal24), startPal24: Array.from(this.startPal24), datA: Array.from(this.datA), loadsA: this.loadsA.slice(), fbS: this.fbS.slice() } : null,
    };
  }

  loadState(s) {
    this.palette.set(s.palette);
    Object.assign(this, { bplcon0: s.bplcon0, bplcon1: s.bplcon1, bplcon2: s.bplcon2, bplcon3: s.bplcon3, diwstrt: s.diwstrt, diwstop: s.diwstop, diwhigh: s.diwhigh, diwHighOn: s.diwHighOn, frames: s.frames, lace: s.lace, lof: s.lof, height: s.height });
    this.dat.set(s.dat);
    this.log = s.log.slice();
    this.start = s.start ? { ...s.start, palette: Uint16Array.from(s.start.palette) } : null;
    this.fb.set(s.fb);
    this.bplcon4 = s.bplcon4 || 0;
    if (this.aga && s.aga) {
      this.pal24.set(s.aga.pal24); this.startPal24.set(s.aga.startPal24); this.datA.set(s.aga.datA);
      this.loadsA = s.aga.loadsA.slice(); this.fbS.set(s.aga.fbS);
    }
  }
}
