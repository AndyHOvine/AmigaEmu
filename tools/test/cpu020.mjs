// The A1200's 68EC020 (cpu68020.js), with small programs for it (asm.mjs assembles them for the
// 68020 with Hewco BASIC's own assembler): each instruction group's results and flags as the
// 68020 User's Manual and the M68000 Programmer's Reference Manual give them (worked out by hand
// from the manuals, not from a real A1200), the addressing modes, the exception frames, the
// control registers, the instruction cache (stale code until it is cleared, frozen, one entry
// cleared, off), and the times (the cache-case tables, fast RAM, chip RAM's slots). The A500
// and A600 keep the 68000. GPL v2 or later, see LICENSE.

import { Amiga } from '../../web/js/emu/amiga.js';
import { Cpu68020 } from '../../web/js/emu/cpu68020.js';
import { program, tidy } from './asm.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; if (process.env.VERBOSE) console.log(`ok   ${name}${detail ? ': ' + detail : ''}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');

async function start(src, { model = 'a1200', fast = 0 } = {}) {
  const p = await program(src, { cpu: '68020' });
  const m = new Amiga({ model, fast });
  const r = m.loadHunk(p.bytes, { name: 'TEST' });
  const at = (label) => { const s = p.symbols[label.toLowerCase()]; return r.hunks[s.hunk].addr + s.offset; };
  const run = (frames) => { for (let i = 0; i < frames && !m.exited && !m.error; i++) m.runFrame(); };
  return { m, at, run };
}

// An exception handler for the vectors a group names: the frame's format and vector word, its
// PC and (format 2) the instruction's address kept, the PC moved on by hskip, and RTE
const HANDLER = `
hand:	move.w	6(sp),hfmt
	move.l	2(sp),hpc
	move.l	8(sp),hia
	move.l	d0,-(sp)
	move.l	hskip,d0
	add.l	d0,6(sp)
	move.l	(sp)+,d0
	rte`;
const HDATA = 'hfmt:\tdc.w\t0\n\teven\nhpc:\tdc.l\t0\nhia:\tdc.l\t0\nhskip:\tdc.l\t0\nold:\tds.l\t64';

// cases: [name, code leaving its result in d7, want (a number, or (at) => number)]; each run in
// turn and d7 kept after each. vectors: those the handler takes meanwhile (put back after)
async function group(title, cases, { data = '', code: more = '', vectors = [] } = {}) {
  const pre = vectors.map((v) => `\tmove.l\t${v * 4},old+${v * 4}\n\tmove.l\t#hand,${v * 4}`).join('\n');
  const post = vectors.map((v) => `\tmove.l\told+${v * 4},${v * 4}`).join('\n');
  const body = cases.map(([, c], i) => `c${i}:\n\tmoveq\t#0,d7\n${c.trim().split('\n').map((l) => (/^\S+:/.test(l.trim()) ? '' : '\t') + l.trim()).join('\n')}\n\tmove.l\td7,res+${i * 4}`).join('\n');
  const src = `\tsegment code\n${pre}\n${body}\n${post}\n\tmoveq\t#0,d0\n\trts\n${HANDLER}\n${more}\n\tsegment data\n${HDATA}\n${data}\n\tsegment bss\nres:\tds.l\t${cases.length}\n`;
  const t = await start(src);
  t.run(3);
  check(`${title}: ran to its end`, t.m.exited && !t.m.error && t.m.exitCode === 0, `${t.m.error || ''} ${t.m.exitCheck || ''}`);
  cases.forEach(([name, , want], i) => {
    const w = (typeof want === 'function' ? want(t.at) : want) >>> 0;
    const got = t.m.peekLong(t.at('res') + i * 4);
    check(`${title}: ${name}`, got === w, `${hex(got)}, wanted ${hex(w)}`);
  });
  return t;
}

const ccr = 'move.w ccr,d7';

// ---------------------------------------------------------------- multiply and divide
await group('MULx.L', [
  ['mulu.l of $12345 by $10000: the low long', 'move.l #$12345,d0\nmulu.l #$10000,d0\nmove.l d0,d7', 0x23450000],
  ['mulu.l of $12345 by $10000: V', `move.l #$12345,d0\nmove.w #0,ccr\nmulu.l #$10000,d0\n${ccr}`, 0x02],
  ['muls.l #-3 of 7: -21', 'moveq #7,d1\nmuls.l #-3,d1\nmove.l d1,d7', -21],
  ['muls.l #-3 of 7: N', `moveq #7,d1\nmove.w #0,ccr\nmuls.l #-3,d1\n${ccr}`, 0x08],
  ['muls.l $10000 by $8000: V and N', `move.l #$10000,d0\nmove.l #$8000,d1\nmove.w #0,ccr\nmuls.l d1,d0\n${ccr}`, 0x0a],
  ['muls.l $8000 by -$10000: -2^31 and no V', `move.l #$8000,d0\nmove.l #-$10000,d1\nmove.w #0,ccr\nmuls.l d1,d0\n${ccr}`, 0x08],
  ['mulu.l 64: $FFFFFFFF squared, the high long', 'moveq #-1,d2\nmoveq #-1,d4\nmulu.l d2,d3:d4\nmove.l d3,d7', 0xfffffffe],
  ['mulu.l 64: the low long', 'moveq #-1,d2\nmoveq #-1,d4\nmulu.l d2,d3:d4\nmove.l d4,d7', 1],
  ['muls.l 64: -2 * 2^30, the high long', 'moveq #-2,d4\nmove.l #$40000000,d2\nmuls.l d2,d3:d4\nmove.l d3,d7', 0xffffffff],
  ['muls.l 64: the low long', 'moveq #-2,d4\nmove.l #$40000000,d2\nmuls.l d2,d3:d4\nmove.l d4,d7', 0x80000000],
  ['muls.l 64: N, never V', `moveq #-2,d4\nmove.l #$40000000,d2\nmove.w #0,ccr\nmuls.l d2,d3:d4\n${ccr}`, 0x08],
  ['mulu.l 0: Z, X kept', `moveq #0,d0\nmoveq #5,d1\nmove.w #$1f,ccr\nmulu.l d1,d0\n${ccr}`, 0x14],
  ['mulu.l (a0): from memory', 'lea val,a0\nmoveq #3,d0\nmulu.l (a0),d0\nmove.l d0,d7', 300000],
], { data: 'val:\tdc.l\t100000' });

await group('DIVx.L', [
  ['divu.l #7 of 100: 14', 'moveq #100,d0\ndivu.l #7,d0\nmove.l d0,d7', 14],
  ['divul.l #7 of 100: remainder 2', 'moveq #100,d0\ndivul.l #7,d1:d0\nmove.l d1,d7', 2],
  ['divs.l #-7 of 100: -14', 'moveq #100,d0\ndivs.l #-7,d0\nmove.l d0,d7', -14],
  ['divsl.l #-7 of 100: remainder 2', 'moveq #100,d0\ndivsl.l #-7,d1:d0\nmove.l d1,d7', 2],
  ['divsl.l #7 of -100: -14, remainder -2', 'moveq #-100,d0\ndivsl.l #7,d1:d0\nmove.w d0,d7\nswap d7\nmove.w d1,d7', 0xfff2fffe],
  ['divs.l #-1 of -2^31: V, d0 kept', `move.l #$80000000,d0\nmove.w #0,ccr\ndivs.l #-1,d0\n${ccr}\nand.w #2,d7\ncmp.l #$80000000,d0\nbne.s .x\nor.w #$100,d7\n.x:`, 0x102],
  ['divu.l 64: $1_00000000 / 2', 'moveq #1,d1\nmoveq #0,d0\ndivu.l #2,d1:d0\nmove.l d0,d7', 0x80000000],
  ['divu.l 64: $2_00000000 / 2: V', `moveq #2,d1\nmoveq #0,d0\nmove.w #0,ccr\ndivu.l #2,d1:d0\n${ccr}\nand.w #2,d7`, 2],
  ['divs.l 64: -(2^32+1) / 2: the quotient', 'moveq #-2,d1\nmoveq #-1,d0\ndivs.l #2,d1:d0\nmove.l d0,d7', 0x80000000],
  ['divs.l 64: the remainder -1', 'moveq #-2,d1\nmoveq #-1,d0\ndivs.l #2,d1:d0\nmove.l d1,d7', -1],
  ['divs.l 64: -2^31 / -1 fits', 'moveq #0,d1\nmove.l #$80000000,d0\ndivs.l #-1,d1:d0\nmove.l d0,d7', 0x80000000],
  ['divu.l by 0: a format 2 frame, vector 5', 'moveq #0,d6\nmoveq #5,d0\ndz: divu.l d6,d0\ndzn: move.w hfmt,d7', 0x2014],
  ['divu.l by 0: the PC pushed is the next instruction', 'move.l hpc,d7', (at) => at('dzn')],
  ['divu.l by 0: the instruction\'s address', 'move.l hia,d7', (at) => at('dz')],
  ['divu.l by 0: d0 kept', 'move.l d0,d7', 5],
  ['divs.w by 0 too: format 2', 'clr.w hfmt\nmoveq #0,d6\ndivs.w d6,d0\nmove.w hfmt,d7', 0x2014],
], { vectors: [5] });

// ---------------------------------------------------------------- the rest of the 020's own
await group('Others', [
  ['extb.l', 'move.l #$12345680,d0\nextb.l d0\nmove.l d0,d7', 0xffffff80],
  ['extb.l: N', `moveq #-1,d0\nmove.b #$90,d0\nmove.w #0,ccr\nextb.l d0\n${ccr}`, 0x08],
  ['chk.l in bounds: no trap', 'clr.w hfmt\nmoveq #5,d0\nchk.l #10,d0\nmove.w hfmt,d7', 0],
  ['chk.l over: a format 2 frame, vector 6', 'clr.w hfmt\nmoveq #20,d0\nchk.l #10,d0\nmove.w hfmt,d7', 0x2018],
  ['chk.l below 0: trapped', 'clr.w hfmt\nmoveq #-1,d0\nchk.l #10,d0\nmove.w hfmt,d7', 0x2018],
  ['link.l a5,#-100000 / unlk', 'move.l sp,d1\nlink.l a5,#-100000\nmove.l d1,d7\nsub.l sp,d7\nunlk a5', 100004],
  ['rtd #4: the argument taken off', 'move.l sp,d2\nmove.l #$11111111,-(sp)\nbsr rtdsub\nmove.l sp,d7\nsub.l d2,d7', 0],
  ['move from CCR', 'move.w #$15,ccr\nmove.w ccr,d7', 0x15],
  ['move from CCR to memory', 'move.w #$0b,ccr\nmove ccr,ccrw\nmove.w ccrw,d7', 0x0b],
  ['tst.l a0: Z', `sub.l a0,a0\nmove.w #0,ccr\ntst.l a0\n${ccr}`, 0x04],
  ['tst.w #0: Z', `move.w #0,ccr\ntst.w #0\n${ccr}`, 0x04],
  ['tst.w a1 of $8000: N', `move.l #$18000,a1\nmove.w #0,ccr\ntst.w a1\n${ccr}`, 0x08],
  ['trapeq taken: format 2, vector 7', 'clr.w hfmt\nmove.w #4,ccr\ndc.w $57fc\nmove.w hfmt,d7', 0x201c],
  ['trapne not taken', 'clr.w hfmt\nmove.w #4,ccr\ndc.w $56fc\nmove.w hfmt,d7', 0],
  ['cmp2.b 15 in 10-20: no Z, no C', 'moveq #15,d0\ncmp2.b bnd,d0\nmove.w ccr,d7\nand.w #5,d7', 0],
  ['cmp2.b 20 in 10-20: Z', 'moveq #20,d0\ncmp2.b bnd,d0\nmove.w ccr,d7\nand.w #5,d7', 4],
  ['cmp2.b 25 in 10-20: C', 'moveq #25,d0\ncmp2.b bnd,d0\nmove.w ccr,d7\nand.w #5,d7', 1],
  ['cmp2.w -2 in -5 to 5 (signed): in', 'moveq #-2,d0\ncmp2.w bndw,d0\nmove.w ccr,d7\nand.w #5,d7', 0],
  ['cmp2.w 6 in -5 to 5: C', 'moveq #6,d0\ncmp2.w bndw,d0\nmove.w ccr,d7\nand.w #5,d7', 1],
  ['cmp2.w a1 of -2: bounds sign-extended, in', 'move.l #-2,a1\ncmp2.w bndw,a1\nmove.w ccr,d7\nand.w #5,d7', 0],
  ['chk2.b 25: format 2, vector 6', 'clr.w hfmt\nmoveq #25,d0\nchk2.b bnd,d0\nmove.w hfmt,d7', 0x2018],
  ['cas.l equal: the update written', 'move.l #5,cv\nmoveq #5,d0\nmoveq #9,d1\ndc.w $0ef9,$0040\ndc.l cv\nmove.l cv,d7', 9],
  ['cas.l not equal: Dc loaded', 'move.l #7,cv\nmoveq #5,d0\nmoveq #9,d1\ndc.w $0ef9,$0040\ndc.l cv\nmove.l d0,d7', 7],
  ['pack d0,d1,#$CFD0: "12" to $12', 'move.w #$3132,d0\nmoveq #0,d1\npack d0,d1,#$cfd0\nmove.l d1,d7', 0x12],
  ['unpk d0,d1,#$3030: $12 to "12"', 'moveq #$12,d0\nmoveq #0,d1\nunpk d0,d1,#$3030\nmove.l d1,d7', 0x3132],
  ['pack -(a0),-(a1)', 'lea psrc+2,a0\nlea pdst+1,a1\npack -(a0),-(a1),#$cfd0\nmove.b pdst,d7', 0x34],
  ['unpk -(a2),-(a3)', 'lea usrc+1,a2\nlea udst+2,a3\nunpk -(a2),-(a3),#$3030\nmove.w udst,d7', 0x3536],
  ['bra.l', 'bra.l .t\nmoveq #1,d7\n.t: moveq #2,d7', 2],
  ['bsr.l', 'bsr.l sub3', 3],
  ['beq.l not taken', 'move.w #0,ccr\nbeq.l .t\nmoveq #4,d7\n.t:', 4],
  ['move from SR in user mode: privilege, format 0', 'move.l #2,hskip\npv: move.w sr,d0\nclr.l hskip\nmove.w hfmt,d7', 0x0020],
  ['... the PC pushed is the instruction', 'move.l hpc,d7', (at) => at('pv')],
  ['trap #3: format 0, vector 35', 'trap #3\ntr: move.w hfmt,d7', 0x008c],
  ['... the PC pushed is the next instruction', 'move.l hpc,d7', (at) => at('tr')],
], {
  vectors: [6, 7, 8, 35],
  code: 'rtdsub:\trtd\t#4\nsub3:\tmoveq\t#3,d7\n\trts',
  data: 'ccrw:\tdc.w\t0\nbnd:\tdc.b\t10,20\nbndw:\tdc.w\t-5,5\ncv:\tdc.l\t0\npsrc:\tdc.b\t$33,$34\npdst:\tdc.b\t0\nusrc:\tdc.b\t$56\n\teven\nudst:\tdc.w\t0',
});

// ---------------------------------------------------------------- addressing modes
await group('Addressing', [
  ['(a1,d1.w*4)', 'moveq #2,d1\nlea tab,a1\nmove.l (a1,d1.w*4),d7', 30],
  ['(a1,d1.w*2) words', 'moveq #2,d1\nlea tabw,a1\nmove.w (a1,d1.w*2),d7', 3],
  ['(a1,d1.w*1) bytes', 'moveq #2,d1\nlea tabb,a1\nmove.b (a1,d1.w*1),d7', 7],
  ['4(a1,d1.l*4)', 'moveq #2,d1\nlea tab,a1\nmove.l 4(a1,d1.l*4),d7', 40],
  ['(a1,d1.l*8)', 'moveq #1,d1\nlea tab,a1\nmove.l (a1,d1.l*8),d7', 30],
  ['-2(a1,a2.w*2): an address register index', 'lea tabw,a1\nmove.w #3,a2\nmove.w -2(a1,a2.w*2),d7', 3],
  ['ctab(pc,d1.w*4)', 'moveq #2,d1\nmove.l ctab(pc,d1.w*4),d7', 2],
  ['(1000,a2,d1.l*4): a word base displacement', 'moveq #2,d1\nlea tab,a2\nsub.w #1000,a2\nmove.l (1000,a2,d1.l*4),d7', 30],
  ['(100000,a2,d1.w*4): a long one', 'moveq #2,d1\nlea tab,a2\nsub.l #100000,a2\nmove.l (100000,a2,d1.w*4),d7', 30],
  ['(tab,d1.l*4): the base suppressed', 'moveq #2,d1\nmove.l (tab,d1.l*4),d7', 30],
  ['(a1,zd1): the index suppressed', 'moveq #2,d1\nlea tab,a1\nmove.l (a1,zd1),d7', 10],
  ['([a3]): memory indirect', 'lea ptrs,a3\nmove.l ([a3]),d7', 10],
  ['([4,a3])', 'lea ptrs,a3\nmove.l ([4,a3]),d7', 50],
  ['([a3,d1.l*4],4): pre-indexed', 'moveq #1,d1\nlea ptrs,a3\nmove.l ([a3,d1.l*4],4),d7', 60],
  ['([a3],d1.l*4,8): post-indexed', 'moveq #1,d1\nlea ptrs,a3\nmove.l ([a3],d1.l*4,8),d7', 40],
  ['([cptr,pc]): PC-relative, memory indirect', 'move.l ([cptr,pc]),d7', 1],
  ['move.l d0,([4,a3],d1.l*2,-4): a write', 'moveq #2,d1\nmoveq #99,d0\nlea ptrs,a3\nmove.l d0,([4,a3],d1.l*2,-4)\nmove.l tab2,d7', 99],
  ['jmp ([a3,d0.w*4]): a jump table', 'lea jt,a3\nmoveq #1,d0\njmp ([a3,d0.w*4])\njt0: moveq #1,d7\nbra.s jte\njt1: moveq #2,d7\njte:', 2],
  ['lea (a1,d1.l*4)', 'moveq #3,d1\nlea tab,a1\nlea (a1,d1.l*4),a2\nmove.l a2,d7\nsub.l a1,d7', 12],
  ['a long at an odd address', 'lea tabb+1,a1\nmove.l (a1),d7', 0x06070850],
  ['a word at an odd address written', 'lea odd+1,a1\nmove.w #$1234,(a1)\nmove.l odd,d7', 0x00123400],
], {
  code: 'ctab:\tdc.l\t0,1,2,3,4\ncptr:\tdc.l\tctab+4',
  data: 'tab:\tdc.l\t10,20,30,40\ntabw:\tdc.w\t1,2,3,4\ntabb:\tdc.b\t5,6,7,8,$50\n\teven\nptrs:\tdc.l\ttab,tab2\ntab2:\tdc.l\t50,60,70,80\njt:\tdc.l\tjt0,jt1\nodd:\tdc.l\t0',
});

// ---------------------------------------------------------------- bit fields
await group('Bit fields', [
  ['bfextu d0{4:8}', 'move.l #$12345678,d0\nbfextu d0{4:8},d7', 0x23],
  ['bfexts d0{0:4} of $F...', 'move.l #$f2345678,d0\nbfexts d0{0:4},d7', -1],
  ['bfextu d0{28:8}: round the register', 'move.l #$12345678,d0\nbfextu d0{28:8},d7', 0x81],
  ['bfextu d0{d1:d2}: offset and width from registers', 'move.l #$12345678,d0\nmoveq #8,d1\nmoveq #12,d2\nbfextu d0{d1:d2},d7', 0x345],
  ['bfffo d0{0:32}', 'move.l #$00100000,d0\nbfffo d0{0:32},d7', 11],
  ['bfffo with no 1: offset + width', 'moveq #0,d0\nbfffo d0{4:8},d7', 12],
  ['bfins d1,d0{8:4}', 'moveq #0,d0\nmove.l #$ff,d1\nbfins d1,d0{8:4}\nmove.l d0,d7', 0x00f00000],
  ['bfset d0{0:4}', 'moveq #0,d0\nbfset d0{0:4}\nmove.l d0,d7', 0xf0000000],
  ['bfclr d0{4:24}', 'moveq #-1,d0\nbfclr d0{4:24}\nmove.l d0,d7', 0xf000000f],
  ['bfchg d0{0:32}', 'move.l #$0f0f0f0f,d0\nbfchg d0{0:32}\nmove.l d0,d7', 0xf0f0f0f0],
  ['bftst d0{0:1}: N', `move.l #$80000000,d0\nmove.w #0,ccr\nbftst d0{0:1}\n${ccr}`, 0x08],
  ['bftst d0{1:4}: Z', `move.l #$80000000,d0\nmove.w #0,ccr\nbftst d0{1:4}\n${ccr}`, 0x04],
  ['bfextu (a0){4:16}', 'lea bfm,a0\nbfextu (a0){4:16},d7', 0x2345],
  ['bfextu (a0){12:24}: across four bytes', 'lea bfm,a0\nbfextu (a0){12:24},d7', 0x456789],
  ['bfextu (a0){4:32}: across five bytes', 'lea bfm,a0\nbfextu (a0){4:32},d7', 0x23456789],
  ['bfextu (a0){d1:8}, d1 -8: before a0', 'lea bfm+2,a0\nmoveq #-8,d1\nbfextu (a0){d1:8},d7', 0x34],
  ['bfins d1,(a0){4:12}', 'lea bfm2,a0\nmove.l #$abc,d1\nbfins d1,(a0){4:12}\nmove.w bfm2,d7', 0x0abc],
  ['bfchg (a0){0:4}: the bytes round it kept', 'lea bfm3,a0\nbfchg (a0){0:4}\nmove.w bfm3,d7', 0x0f5a],
], { data: 'bfm:\tdc.b\t$12,$34,$56,$78,$9a\nbfm2:\tdc.b\t0,0,0\nbfm3:\tdc.b\t$ff,$5a\n\teven' });

// ---------------------------------------------------------------- supervisor: control registers, RTE's formats
await group('Supervisor', [
  ['VBR 0', 'bsr callsup\nmove.l svbr,d7', 0],
  ['CACR 1 at the start (Kickstart 3 leaves the cache on)', 'move.l scacr,d7', 1],
  ['CAAR written and read', 'move.l scaar,d7', 0xfffffff0],
  ['CACR keeps E and F only (C and CE not kept)', 'move.l scacr2,d7', 3],
  ['RTE of a format 3 frame: format error, vector 14', 'move.w sfmt,d7', 0x0038],
  ['the format error\'s PC is the RTE', 'move.l spc,d7', (at) => at('fe')],
  ['RTE of a format 2 frame takes 12 bytes', 'move.l srte2,d7', 1],
  ['VBR moved: the vectors read from there', 'move.l svbrtrap,d7', 0x0084],
], {
  vectors: [14],
  code: `
supr:	movec	vbr,d0
	move.l	d0,svbr
	movec	cacr,d0
	move.l	d0,scacr
	moveq	#-16,d0
	movec	d0,caar
	movec	caar,d1
	move.l	d1,scaar
	moveq	#$f,d0
	movec	d0,cacr
	movec	cacr,d1
	move.l	d1,scacr2
	moveq	#1,d0
	movec	d0,cacr
	; a format 3 frame: a format error
	move.w	#$3000,-(sp)
	clr.l	-(sp)
	move.w	sr,-(sp)
	move.l	#2,hskip
fe:	rte
	clr.l	hskip
	move.w	hfmt,sfmt
	move.l	hpc,spc
	addq.l	#8,sp
	; a format 2 frame: 12 bytes taken off
	move.l	sp,d2
	pea	f2back
	move.w	#$2000+4*7,-(sp)
	pea	f2back
	move.w	sr,-(sp)
	rte
f2back:	moveq	#0,d1
	cmp.l	sp,d2
	bne.s	.n
	moveq	#1,d1
.n:	move.l	d1,srte2
	; the vectors from another VBR: TRAP #1 through a table of our own
	lea	vtab,a0
	move.l	#hand,4*33(a0)
	movec	a0,vbr
	trap	#1
	moveq	#0,d0
	movec	d0,vbr
	moveq	#0,d0
	move.w	hfmt,d0
	move.l	d0,svbrtrap
	rte
callsup:
	move.l	4.w,a6
	lea	supr(pc),a5
	jsr	-30(a6)
	rts`,
  data: 'svbr:\tdc.l\t-1\nscacr:\tdc.l\t-1\nscaar:\tdc.l\t0\nscacr2:\tdc.l\t0\nsfmt:\tdc.w\t0\n\teven\nspc:\tdc.l\t0\nsrte2:\tdc.l\t0\nsvbrtrap:\tdc.l\t0\nvtab:\tds.l\t64',
}).catch((e) => check('Supervisor', false, e.message));

// ---------------------------------------------------------------- the instruction cache
await group('Cache', [
  ['the routine run once: 1', 'bsr smc\nmove.l d0,d7', 1],
  ['changed in memory, run again from the cache: still 1', 'move.w #$7002,smc\nbsr smc\nmove.l d0,d7', 1],
  ['after CacheClearU: 2', 'move.l 4.w,a6\njsr -636(a6)\nbsr smc\nmove.l d0,d7', 2],
  ['CacheControl(0, EnableI) gives the old bits: 1', 'move.l 4.w,a6\nmoveq #0,d0\nmoveq #1,d1\njsr -648(a6)\nmove.l d0,d7', 1],
  ['the cache off: a change seen at once', 'move.w #$7003,smc\nbsr smc\nmove.l d0,d7', 3],
  ['frozen: nothing new kept, so a change seen at once', 'move.l 4.w,a6\nmoveq #3,d0\nmoveq #3,d1\njsr -648(a6)\nbsr smc2\nmove.w #$7005,smc2\nbsr smc2\nmove.l d0,d7', 5],
  ['back on: cached again, stale again', 'move.l 4.w,a6\nmoveq #1,d0\nmoveq #3,d1\njsr -648(a6)\nbsr smc2\nmove.w #$7006,smc2\nbsr smc2\nmove.l d0,d7', 5],
  ['CACR\'s CE clears the entry CAAR names', 'move.l 4.w,a6\nlea cesup(pc),a5\njsr -30(a6)\nbsr smc2\nmove.l d0,d7', 6],
], {
  code: `smc:	moveq	#1,d0
	rts
	ds.l	8
smc2:	moveq	#4,d0
	rts
cesup:	lea	smc2,a0
	movec	a0,caar
	moveq	#5,d0
	movec	d0,cacr
	rte`,
});

// ---------------------------------------------------------------- times
// a loop run by the CPU alone (no frames): the clocks from t0 to t1
async function timeLoop(body, { fast = 4096, cacr = 1, n = 1000, data = '' } = {}) {
  const src = `\tsegment code\n\tlea\tdat,a0\n\tmoveq\t#3,d1\n\tmove.w\t#${n - 1},d2\nt0:\n${body.split('\n').map((l) => '\t' + l).join('\n')}\n\tdbra\td2,t0\nt1:\tmoveq\t#0,d0\n\trts\n\tsegment ${fast ? 'data' : 'chip'}\ndat:\tdc.l\t1,2,3,4\n${data}\n`;
  const t = await start(src, { fast });
  const cpu = t.m.cpu;
  cpu.cacr = cacr;
  const to = (a) => { for (let i = 0; i < 1e7 && cpu.pc !== a; i++) cpu.step(); };
  to(t.at('t0'));
  const c0 = cpu.cycles;
  to(t.at('t1'));
  return (cpu.cycles - c0) / n;
}
{
  const nop = await timeLoop('add.l d1,d0');
  check('time: add.l Dn,Dn and dbra from the cache: 2 + 6 clocks', Math.abs(nop - 8) < 0.1, `${nop}`);
  const off = await timeLoop('add.l d1,d0', { cacr: 0 });
  check('time: the cache off, the instructions fetched from fast RAM: slower', off > nop + 2, `${off}`);
  const mul = await timeLoop('mulu.l d1,d0');
  check('time: mulu.l Dn,Dn 43 clocks', Math.abs(mul - 6 - 43) < 0.1, `${mul - 6}`);
  const muls = await timeLoop('muls.w d1,d0');
  check('time: muls.w Dn,Dn 27 clocks', Math.abs(muls - 6 - 27) < 0.1, `${muls - 6}`);
  const divu = await timeLoop('moveq #100,d0\ndivu.l d1,d0');
  check('time: divu.l Dn,Dn 78 clocks', Math.abs(divu - 8 - 78) < 0.1, `${divu - 8}`);
  const divs = await timeLoop('moveq #100,d0\ndivs.l d1,d0');
  check('time: divs.l Dn,Dn 90 clocks', Math.abs(divs - 8 - 90) < 0.1, `${divs - 8}`);
  const fl = await timeLoop('move.l (a0),d0');
  check('time: move.l (An),Dn from fast RAM 4 + 2', Math.abs(fl - 6 - 6) < 0.1, `${fl - 6}`);
  const cl = await timeLoop('move.l (a0),d0', { fast: 0 });
  const cw = await timeLoop('move.w (a0),d0', { fast: 0 });
  check('time: a chip RAM long waits for its slot (more than fast RAM)', cl > fl + 2, `${cl} against ${fl}`);
  check('time: a chip RAM long is one access on the 32-bit bus (as long as a word)', Math.abs(cl - cw) < 0.5, `long ${cl}, word ${cw}`);
  const ss = await timeLoop('lsl.l #5,d0\nasr.l d1,d0');
  check('time: shifts take the same time whatever the count (4 and 6)', Math.abs(ss - 6 - 10) < 0.1, `${ss - 6}`);
}

// ---------------------------------------------------------------- the 68000's machines, and a crash
{
  const m5 = new Amiga({ model: 'a500' }), m6 = new Amiga({ model: 'a600' }), m12 = new Amiga({ model: 'a1200' });
  check('the A500 and A600 keep the 68000, the A1200 has the 68EC020', !(m5.cpu instanceof Cpu68020) && !(m6.cpu instanceof Cpu68020) && m12.cpu instanceof Cpu68020);
  const t = await start('\tsegment code\n\tmove.l\t#$12345680,d0\n\textb.l\td0\n\tmoveq\t#0,d0\n\trts\n', { model: 'a500' });
  t.run(2);
  check('an 020 instruction on the A500: an illegal instruction', !!t.m.error && /llegal/.test(t.m.error), `${t.m.error}`);
  const a = await start('\tsegment code\n\tlea\todd+1,a0\nbad:\tjmp\t(a0)\nodd:\tnop\n\trts\n');
  a.run(2);
  check('a jump to an odd address: an address error from the format $A frame', !!a.m.error && /ddress/.test(a.m.error) && a.m.error.includes((a.at('odd') + 1).toString(16).toUpperCase()), `${a.m.error}`);
}

// ---------------------------------------------------------------- save states
{
  const t = await start('\tsegment code\nlp:\tadd.l\td1,d0\n\tbra.s\tlp\n');
  t.run(2);
  const s = t.m.saveState();
  t.run(2);
  const c = t.m.cpu.cycles, d0 = t.m.cpu.d[0];
  const m2 = new Amiga({ model: 'a1200' });
  m2.loadState(s);
  m2.runFrame(); m2.runFrame();
  check('save states: the 020 and its cache saved and loaded, the same time after', m2.cpu.cycles === c && m2.cpu.d[0] === d0, `${m2.cpu.cycles} ${c}`);
}

tidy('cpu020');
console.log(`cpu020: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
