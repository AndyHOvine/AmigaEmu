# AmigaEmu's tests

`npm test` (or `node tools/test/run-all.mjs`) runs these files:

| File | What it checks |
| --- | --- |
| `api.mjs` | the machine in Node as Hewco BASIC uses it, with small 68000 programs written for these tests: each model's memory, frame length and ExecBase; the hunk loader (code, data, chip and BSS hunks, relocations both ways, LoadSeg's size longs and segment list, BSS and a header larger than the contents cleared, slow or chip RAM when there is no fast, a file that isn't a hunk file); the Shell's start (the arguments in A0 and D0, the stack size, the exit code) and the Workbench's (the WBStartup message replied to or not, a Shell start's exit check); a whole takeover given back on the A500, A600 and A1200 (graphics.library, LoadView, WaitTOF, OwnBlitter, Forbid, the hardware's registers saved, its own copper list and level 3 interrupt, the VBR through Supervisor and MOVEC on the A1200, everything put back, the Workbench screen again) and one that forgets INTENA and DisownBlitter; the copper's colour change part way along a line and past line 255; the bit plane modes (1 plane, 5 planes, Extra Half-Brite, HAM6, hires, dual playfield both ways round, BPLCON1's scroll, modulos, interlace); the CPU's waits for its slots (a MOVE.W from chip RAM with 0, 4 and 6 lores planes on); CIA-B's timer A at 100 Hz, the time-of-day counters, a one-shot timer B; the keyboard (the codes in SDR, the handshake's length, a too-short handshake and the resync, the system's own handler); joysticks, the mouse, the second button through POTGOR, fire through CIA-A; dos.library (Output, files written, read and sought, a missing file's IoErr, Lock, UnLock, DeleteFile, Delay); crashes (an illegal instruction, an address error, a function AmigaEmu doesn't do, one the model's version hasn't); exec's AllocMem, AvailMem and FreeMem, SuperState and UserState, Disable and Enable; save states |
| `paula.mjs` | Paula's sound driven through its registers and by a program: the sample played byte by byte and again from its start, each byte the period long, each channel's word in its own slot ($0F, $11, $13, $15), an interrupt a block, AUDxLC and AUDxLEN written at the interrupt playing after the block, LEN 1, a period of 60 (words played again) and of 124 (each once), DMA switched off part way, manual mode (AUDxDAT and the interrupt each word, idle when it is left pending), attach volume and attach period, ADKCONR, left and right, the pitch, 48000 samples a second, volume 32 against 64, the LED filter, a program's level 4 interrupts, a save state part way through a sound |
| `blitter.mjs` | the blitter driven through its registers and by programs: a copy with modulos and the pointers after it, A shifted right with the bits carried into the next row, the first and last word masks (and both on a one-word row), descending mode shifting left, the cookie cut minterm, B and C from their data registers, a clear and BZERO, BZERO with no D, inclusive and exclusive fill and FCI with the carry starting each row, ECS's BLTSIZV/BLTSIZH (a row of 1000 words; nothing on OCS), BLTCON0L and DOFF; lines in all eight octants of the HRM's table against Bresenham's line, ONEDOT, XOR, the texture, 4 cycles a pixel; each channel combination's cycles from the HRM's Table 6-2, refresh taking one, 6 lores planes taking more, BLTEN off; the CPU in slow RAM sharing the bus without BLTPRI and starved with it; a program's WaitBlit, BBUSY, BZERO and BLIT interrupt; a save state part way through a blit |
| `sprites.mjs` | the hardware sprites, driven through a copper list made in JavaScript: a sprite's pixels against a model, each pair's colours, the chain (three sprites from one list a line apart, one starting on the line the one before ends not shown, 320 sprites, 40 on each of the 8), attached pairs' 15 colours, sprite 0 in front of sprite 2, BPLCON2's PF1P and PF2P against one playfield and two, CLXDAT (sprite against sprite, a pixel apart, cleared on read, ENSP1, the planes' match values, no planes enabled, the odd planes against the even), manual mode (SPRxDATA arming it, only inside the window, SPRxCTL disarming it), hires, the DMA's colour clocks for each sprite, DDFSTRT $30 taking sprite 7's slots, a save state part way down a sprite |
| `cpu020.mjs` | the A1200's 68EC020 with small 68020 programs: MULx.L (32- and 64-bit products, V, N, Z, X kept), DIVx.L (quotients, remainders, the 64-bit dividend, overflow keeping Dq, -2^31 / -1, division by zero's format 2 frame with the next PC and the instruction's address), EXTB.L, CHK.L, LINK.L, RTD, MOVE from CCR, TST of An and #, TRAPcc, CMP2 / CHK2 (unsigned, signed, An), CAS, PACK / UNPK both ways, Bcc.L / BSR.L, MOVE from SR's privilege, TRAP's format 0 frame; scaled indexes on every size, PC-relative, word and long base displacements, base and index suppressed, memory indirect pre- and post-indexed, PC-relative indirect, a write and a jump table through them, longs and words at odd addresses; the bit field instructions in registers (round the register, from registers) and memory (across five bytes, a negative offset); VBR, CACR, CAAR, RTE of format 2 and a format error, the vectors from a moved VBR; the cache (stale code, CacheClearU, CacheControl off, frozen, CE with CAAR); the times (the cache-case times of ADD, MULU.L, MULS.W, DIVU.L, DIVS.L, MOVE from fast RAM, shifts; the cache off slower; a chip RAM long one access); the A500 and A600 keeping the 68000; an address error; a save state |
| `cpu-tests.mjs` | the SingleStepTests 68000 suite (skipped if not there) |

`VERBOSE=1 node tools/test/api.mjs` prints the checks that pass too. `npm run test:quick` runs
only the first 200 tests of each CPU file.

## The test programs

The test programs are 68000 assembler in `api.mjs`, `blitter.mjs` and `paula.mjs` themselves (68020 in `cpu020.mjs`, `program(source, { cpu: '68020' })`), in the style Hewco BASIC writes
(Motorola syntax, with `segment code`, `data`, `bss`, `chip`, `fast` and `chipbss`).
`asm.mjs` makes each into a hunk file with Hewco BASIC's own 68000 assembler
(`compiler/src/retro/asm/core.ts` and `cpu68k.ts`, bundled with the compiler's esbuild; set
`HEWCO_BASIC` to its folder if it isn't `C:\src\basic`): each segment is a hunk (`chip` and
`fast` data hunks with MEMF_CHIP or MEMF_FAST, `chipbss` a BSS hunk in chip RAM), with
RELOC32 for every address that points into a hunk. Each program is kept in `programs/`,
named by its source's hash, so the tests run where Hewco BASIC isn't. A program changed in
them needs Hewco BASIC's source to be made again. Each test file lists the programs it used in
`programs/<file>.txt`, and a program no list has is removed.

## The CPU suite

It is not in the project (`tools/test/downloads/` is in `.gitignore`): about 190 MB.
`cpu-tests.mjs` looks for it in `CPU_TESTS` (a folder), then `tools/test/downloads/`, then in
STEmu's `tools/test/downloads/` when STEmu is beside this project (`..\STEmu`). To fetch a copy
of its own:

```
npm run fetch-tests              (or: node tools/test/fetch-cpu-tests.mjs)
```

| Folder | What | From | Licence |
| --- | --- | --- | --- |
| `downloads/680x0/68000/v1/` | 124 files, 1 000 060 tests | https://github.com/SingleStepTests/680x0 (Thomas Harte) | MIT |

Each test sets the registers, the prefetch queue and memory, runs one instruction (and the
exception it may take), and compares three things, counted separately: the registers with the
prefetch queue, the memory the test lists, and the number of cycles. The CPU runs here on its
own, without the Amiga's chip bus.

```
node tools/test/cpu-tests.mjs                 every test (about 9 s)
node tools/test/cpu-tests.mjs ADD MOVE.w      only files whose names start so
node tools/test/cpu-tests.mjs --quick         the first 200 tests of each file
node tools/test/cpu-tests.mjs --show 3        print up to 3 failures a file
```

## Results (15 December 2026)

| | Pass |
| --- | --- |
| `api.mjs` | 83 of 83 |
| `blitter.mjs` | 46 of 46 |
| `sprites.mjs` | 34 of 34 |
| SingleStepTests: everything right | 996 321 of 1 000 060 (99.63%) |

The same as STEmu's 68000, whose core this is: 121 of the 124 files pass every test. What
fails, as STEmu's `tools/test/README.md` explains: ASR by as many places as the operand's size
or more, of a negative number (X and C set to the sign, as WinUAE, Musashi and Hatari do,
where the suite clears them); two `ASL.b` tests whose expected result changes all of D2; and
one `DIVU` division by zero whose expected exception frame looks wrong. These are the only
failures `npm test` lets through; any other makes it fail.
