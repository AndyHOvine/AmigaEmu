# AmigaEmu

A Commodore Amiga 500, 600 and 1200 in plain JavaScript for the web browser, made for
publishing Amiga games on itch.io and for running them in Hewco BASIC's VS Code panel and tests.
The published game has no dependencies and needs no server code: it is a folder of static
files. No Kickstart ROM is needed: AmigaEmu has its own small ROM, and the few system functions
a game calls to take the machine over and give it back are done in JavaScript, so a program
starts at once, as from the Shell or the Workbench.

This is the first stage. What is there:

- The 68000 from STEmu: every instruction and addressing mode, the exceptions and the
  interrupts, with the cycle counts of Motorola's microcode and the prefetch queue. It passes
  99.63% of the SingleStepTests 68000 suite, the same tests as STEmu's (section 6). The A500
  and A600 have it.
- The A1200's 68EC020 (cpu68020.js): the 68000 grown into it, with the 020's instructions
  (MULS.L / MULU.L with 32- and 64-bit products, DIVS.L / DIVU.L / DIVSL.L / DIVUL.L, EXTB.L,
  CHK.L, LINK.L, RTD, CMP2 / CHK2, CAS, MOVES, PACK / UNPK, MOVE from CCR, TRAPcc, Bcc.L, the
  bit field instructions), its addressing modes (scaled indexes, the full extension word with
  memory indirect), its exception frames with their format words, MOVEC's control registers
  (VBR, CACR, CAAR, SFC, DFC, USP, MSP, ISP), words and longs at odd addresses, and the 256-byte
  instruction cache: on as Kickstart 3 leaves it, filled while CACR says so, and not watching
  writes (changed code runs as it was until the cache is cleared). Its times are the 68020
  manual's cache-case times, with chip RAM's waits (a long one access on the 32-bit chip bus)
  and the instruction fetches the cache doesn't give on top.
- The Amiga 500 (OCS, 512K chip and 512K slow RAM), the Amiga 600 (ECS, 1 MB chip) and the
  Amiga 1200 (2 MB chip, the CPU at 14 MHz), each with its chip, slow and fast RAM chosen;
  the memory map as the machines have it.
- Agnus's DMA time slots, a colour clock at a time: refresh, the bit planes' fetches in their
  order, the copper, and the CPU waiting for an even slot no one else has, so a program
  running from chip RAM slows down as more bit planes are shown.
- The copper (MOVE, WAIT, SKIP, the danger bit, both lists and their jumps), to the colour
  clock: a colour changed part way along a line shows from there, in the border too.
- Denise's display: 1 to 6 bit planes in lores, 1 to 4 in hires, Extra Half-Brite, HAM6, dual
  playfield with either in front, the scroll delays, modulos, interlace, the display window
  (with ECS's DIWHIGH), the data fetch's start and stop.
- The A1200's AGA (Alice and Lisa): 256 colour registers of 24 bits through BPLCON3's banks and
  LOCT, 1 to 8 bit planes in lores, hires and super-hires, FMODE's fetch widths (1x, 2x and 4x:
  the wider fetch leaving slots to the CPU, copper and blitter), HAM8, Extra Half-Brite and
  KILLEHB, dual playfield of 16 colours each with PF2OF, BPLCON4's plane XOR (BPLAM) and the
  sprites' colour banks, BPLCON1's finer and longer delays, the border blank and sprites in the
  border (BRDRBLNK, BRDSPRT), sprites 32 and 64 pixels wide, Lisa's id.
- The blitter: area mode (every channel combination and minterm, A's masks, A and B's shifts
  in both directions, modulos, inclusive and exclusive fill with FCI, BZERO, ECS's BLTSIZV,
  BLTSIZH, BLTCON0L and DOFF) and line mode (all eight octants, ONEDOT, textures, XOR), a cycle
  at a time in the order the HRM's table gives for its channels, taking the cycles the bit
  planes, copper and refresh leave, with BLTPRI (the "blitter nasty") and without it, BBUSY and
  the BLIT interrupt.
- Paula's sound: the four audio channels as the HRM's state machine has them, their DMA in
  Agnus's audio slots (a word a line at most), periods, lengths, the restart at each block's
  end and its level 4 interrupt, manual mode (AUDxDAT and an interrupt a word), ADKCON's attach
  volume and period, stereo (channels 0 and 3 left, 1 and 2 right), the A500's filter and the
  LED filter, played on the page through Web Audio and read by tools as samples.
- The interrupts and DMA control (INTENA, INTREQ, DMACON, the six levels and their sources).
- The two 8520 CIAs: their timers (continuous, one-shot, timer B counting timer A), the
  time-of-day counters (50 Hz and the lines), the interrupts, the serial port the keyboard
  uses, the E clock's wait on every access.
- The keyboard as the real one talks to the CIA: bit by bit timing, its handshake, and getting
  back in step when a program doesn't answer. Joysticks in both ports (with the second
  button), the mouse in port 0 with its three buttons.
- An AmigaDOS program (a hunk file) loaded as LoadSeg loads it, with its relocations, its
  chip, fast and BSS hunks, and started as the Shell starts a command (its arguments, its
  stack) or as the Workbench starts a tool (the WBStartup message). exec, graphics, dos and
  intuition's functions that start-up code calls (section 4, The system); and, when the
  program ends, a check of what it should have given back (the DMA, the interrupts, the
  vectors, the copper list, the view, the CIAs, the blitter, Forbid and Disable).
- Scaling to a PAL television's shape (or square pixels), with the border, scanlines,
  whole-number scaling, and the CRT filter the other emulators have (bulge, rounded corners,
  scan lines, bleed, glow, mask, tint), on by default.
- Keyboard (the Amiga's keys on a PC keyboard), gamepads and keys as the joystick, the mouse
  (captured or following the pointer), touch controls on phones (a d-pad and a fire button).
- Save states: four save and load slots per game, kept in the player's browser.
- Programs and ZIP files dropped onto the page.
- The floppy drives (DF0:, and DF1:-DF3: when asked for): their lines on the CIAs (select,
  motor, step, side, cylinder 0, write protect, disk change, ready and the drive's ID, the
  index hole on CIA-B's FLAG once a turn), and Paula's disk DMA (DSKPT, DSKLEN written twice,
  DSKSYNC and WORDSYNC, DSKBYTR, the DSKBLK and DSKSYN interrupts), reading and writing MFM
  tracks as the disk turns at 300 revolutions a minute: near enough to the hardware that
  Kickstart's trackdisk.device and a game's own track loader both work.
- `.adf` disk images (880K, AmigaDOS's original file system): made into MFM tracks as
  AmigaDOS writes them, and what is written read back into the image (`adf.js` also makes,
  reads and changes OFS disks).
- A disk booted as an Amiga boots it: with no Kickstart, AmigaEmu's own strap runs its boot
  block and its own AmigaDOS the startup-sequence's program (the disk's files the program's
  drive, what it writes written onto the disk); with **AROS's free Kickstart replacement**
  (included in `web/roms`, unchanged, under the AROS Public License: `THIRD-PARTY-NOTICES.md`)
  the ROM boots it all by itself: the AROS screen, trackdisk reading the boot block,
  AmigaDOS and the Shell running the startup-sequence, on the A500, A600 and A1200.

Not yet there: Commodore's Kickstarts are not included (your own can be used), an FPU (the
A1200's 68EC020 has none), autoconfig (fast RAM isn't seen by a Kickstart). Section 7 says
what is approximate.

---

## 1. Set up

1. Install **Node.js 18 or newer** from https://nodejs.org/ (the LTS version is fine). Check
   it in a terminal:
   ```
   node --version
   ```
2. Open a terminal in the project folder (the one with `run.bat` in it).
3. Linux and macOS only, once: make the scripts runnable.
   ```
   chmod +x run.sh build.sh
   ```

Nothing else needs installing. (To change the test programs you also need Hewco BASIC's
source, whose 68000 assembler they are made with: see section 6.)

---

## 2. Running

Start AmigaEmu in your browser:

| | Windows | Linux / macOS |
| --- | --- | --- |
| Start with no program | `run.bat` | `./run.sh` |
| Load a program | `run.bat C:\games\mygame` | `./run.sh ~/games/mygame` |
| Load a game's ZIP | `run.bat C:\games\mygame.zip run=Game` | `./run.sh ~/games/mygame.zip run=Game` |
| Load with settings | `run.bat mygame model=a1200 fast=4096` | `./run.sh mygame model=a1200 fast=4096` |

The file can be anywhere on your disk: an AmigaDOS program (a hunk file: AmigaEmu knows one by
its first long, $000003F3, whatever its name), or a ZIP of a game's files (all of them go onto
the program's drive, and what runs is the program `run` names, else the only program there).
The browser opens on its own; press **Ctrl+C** in the terminal to stop.

Settings you can add after the file:

| Setting | Example | Meaning |
| --- | --- | --- |
| `model` | `model=a1200` | `a500` (the default), `a600` or `a1200` |
| `chip` | `chip=1024` | KB of chip RAM: `256`, `512`, `1024` or `2048` (without it: the model's) |
| `slow` | `slow=0` | KB of slow RAM at $C00000: `0` to `1536` in steps of 256 (the A500 has 512) |
| `fast` | `fast=4096` | KB of fast RAM at $200000: `0` to `8192` in steps of 64 (none without it) |
| `workbench` | `workbench=1` | started as from the Workbench (a WBStartup message), not the Shell |
| `run` | `run=Game` | the program to start, among a ZIP's files |
| `args` | `args="-x 2"` | the program's arguments (as typed after its name in the Shell) |
| `aspect` | `aspect=square` | `4:3` (as a television) or `square` pixels |
| `scanlines` | `scanlines=0.35` | how dark the gaps between lines are (0 to 1) |
| `integer` | `integer=1` | whole-number scaling on or off |
| `filter` | `filter=0` | the CRT filter on or off |
| `mouse` | `mouse=absolute` | `capture`, `absolute` or `off` |
| `title` | `title="My Game"` | name on the start screen |
| `minimal` | `minimal=1` | minimal toolbar |
| `touch` | `touch=1` | touch controls: `1`, `0` or `auto` |

You can also drag a file onto the emulator, or use the folder button in the toolbar. Any other
file dropped onto a running program goes onto the drive, and the program starts again.

**Save and load.** The floppy disk button in the toolbar opens four save slots. The game
pauses while they are open; each slot shows a picture of the screen and when it was saved.
**Shift+F9** saves and **Shift+F10** loads the last slot used. Saves are kept in the browser
(IndexedDB), separately for each game: a game is recognised by its program's contents.

**Files the program saves.** A program that writes files through dos.library (saved games,
high scores, settings) finds them there again next time: they are kept in the player's
browser (localStorage), separately for each game. The settings panel lists them, downloads
them, or erases them.

**When the program ends**, the page says so, with its exit code, and with what it left changed
if it took the machine over and didn't give everything back (the settings panel says it
too). The screen goes back to the system's own: plain Workbench blue.

To run the tests: `npm test` (see section 6 and `tools/test/README.md`).

---

## 3. Building

Building makes a folder and a ZIP in `dist/`, ready to upload.

| What | Windows | Linux / macOS |
| --- | --- | --- |
| Package as set up in `web/config.js` | `build.bat` | `./build.sh` |
| Package one game file | `build.bat C:\games\mygame title="My Game"` | `./build.sh ~/games/mygame title="My Game"` |
| Choose the package name | `build.bat mygame.zip --name mygame` | `./build.sh mygame.zip --name mygame` |

The result is `dist/<name>/` and `dist/<name>-itch.zip`. When you give a game file, it is
copied into the package and set up to start automatically; the settings are those for running
(but `integer` and `filter`). Without a file, the package uses `web/config.js` and whatever
you put in `web/games/`, with any settings you give applied on top. A file in `web/games/` is
only loaded if `web/config.js` names it in `media` (the build warns if it doesn't). The build
prints the program it starts and the machine it starts on. Nothing from `web/roms/` goes into
a package.

To try a built package before uploading:

```
node tools/serve.mjs --root dist/mygame --open
```

**On itch.io**: make a new project, kind of project "HTML", upload `dist/<name>-itch.zip`,
tick "This file will be played in the browser", and give it a viewport of about 960 x 720
(the page fills whatever it is given) with the full-screen button on.

---

## 4. Setting up a game

For a quick package, `build.bat mygame title="My Game"` is enough. For full control, put your
game files in `web/games/` and edit `web/config.js`. Then `run.bat` shows it and `build.bat`
packages it. Paths in the config are relative to `index.html`, so they all start with
`games/`.

### A program

```js
export default {
  ui: { title: 'Cave Run' },
  model: 'a500',
  media: { file: 'games/caverun' },
};
```

It runs on an Amiga 500 unless you say otherwise (`model`, `chip`, `slow`, `fast`, as in
section 2), started as the Shell starts a command: in user mode, with the system's screen
showing (gb_copinit's copper list: Workbench blue), the vertical blank, CIA (with the
keyboard), CIA-B and software interrupts on, and DMA on for the bit planes, the copper, the
blitter, the sprites and the disk (not the audio). `workbench: true` starts it as
the Workbench would instead.

### A game of several files

```js
export default {
  ui: { title: 'Star Trader' },
  media: { file: 'games/startrader.zip', run: 'Trader', args: 'nosound' },
};
```

Every file in the ZIP goes onto the drive, in its folders (a ZIP holding a single folder has
that folder's contents at the top). `run` is the program to start; without it, the only
program at the top (one with no extension before one with). `args` is its arguments.
`media.files` adds single files: `{ 'levels.dat': 'games/levels.dat' }`. The program opens
them by name through dos.library: names are not case-sensitive, a device name (`DF0:`,
`PROGDIR:`, anything before a colon) is ignored, and `/` separates folders.

### The mouse and joysticks

The mouse is in port 0 and a joystick in port 1, as on the real machine. `mouse: 'capture'`
(the default) takes the mouse when the player clicks the picture (Esc lets go): its movements
are the Amiga mouse's counts, about one a lores pixel. `'absolute'` follows the pointer over
the picture instead (the counts made from where it moves). `'off'` leaves the browser's mouse
alone.

Gamepads are the joystick in port 1 by themselves (the d-pad or left stick; the south and
west buttons fire, the east and north are the second button); a second gamepad is a joystick
in port 0, in place of the mouse. Keys can move the joystick too:

```js
joystick: { keys: { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'], fire1: ['ControlLeft'], fire2: [] }, keysOnly: true },
```

(`keysOnly`: those keys don't also type on the Amiga's keyboard.) Players can change them in
the settings.

### A locked-down page for players

`ui: { minimal: true, settings: false }` leaves only pause, the CRT effects, the mouse, save
states and full screen in the toolbar; `toolbar: false` hides it; `saveStates: false` and
`allowFileDrop: false` take those away.

---

## Reference

### All config options

```js
export default {
  model: 'a500',            // 'a500', 'a600' or 'a1200'
  chip: null,               // KB: 256, 512, 1024 or 2048; null for the model's own
  slow: null,               // KB at $C00000: 0 to 1536; null for the model's own (the A500's 512)
  fast: null,               // KB at $200000: 0 to 8192; null for the model's own (none)
  workbench: false,         // started as from the Workbench, not the Shell
  media: { file: 'games/mygame', run: null, args: '', files: {} },
  joystick: { keys: { up: [], down: [], left: [], right: [], fire1: [], fire2: [] }, keysOnly: false },
  touchKeys: {},            // keys the touch controls also press: { up, down, left, right, fire1, fire2 }
  gamepad: { enabled: true },
  mouse: 'capture',         // 'capture', 'absolute' or 'off'
  audio: { volume: 0.7, muted: false },   // the sound (the toolbar's button mutes it)
  display: { aspect: '4:3', scanlines: 0, integerScale: false, smooth: false, filter: true },
  ui: { title: 'Amiga', toolbar: true, settings: true, minimal: false, clickToStart: true,
        touchControls: 'auto', allowFileDrop: true, saveStates: true },
  hotkeys: { pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' },
  disk: true,               // keep the files the program writes in the browser
  persist: true,            // keep the player's settings in the browser
  persistShared: true,      // the display settings shared by every AmigaEmu page on the site
  urlParams: true,          // the page's address may give settings (section 2's names)
};
```

`display.filter` can be an object of the CRT filter's settings (`web/js/host/crtfilter.js`
lists them) instead of `true`.

### Controls

| Key | |
| --- | --- |
| The Amiga's keys | where a PC keyboard has them |
| Help | F11, Insert or Page Up |
| Left Amiga, Right Amiga | the Windows keys (Right Amiga is F12 or the menu key too) |
| Del | Delete |
| The keypad's ( and ) | Num Lock and Scroll Lock |
| Shift+F11 | pause |
| Shift+F12 | full screen |
| Shift+F9, Shift+F10 | save and load the last slot used |

### Using AmigaEmu from your own page

```js
import { AmigaEmu } from './js/amigaemu.js';
const emu = await AmigaEmu.create(document.getElementById('amigaemu'), options);
// or, to replace loadConfiguredMedia first (as Hewco BASIC does):
//   const emu = new AmigaEmu(el, options); emu.loadConfiguredMedia = async () => { ... }; await emu.init();
await emu.addFile('Game', bytes);      // for the next start ('program', 'file', or worked out; a ZIP too)
emu.boot();                            // the machine switched on again with it in
emu.reset();                           // the same, with a message
emu.unload();                          // no program
emu.setMachine({ model: 'a1200', chip: 2048, slow: 0, fast: 4096 });   // any of them (null: the model's own), and restart
emu.setWorkbench(true);                // Workbench start or not, and restart
emu.pause(true); emu.paused;
emu.setWarp(true);
emu.setDisplay({ aspect: 'square', scanlines: 0.35, integerScale: true, smooth: false });
emu.setDisplay({ filter: { enabled: true, bulge: 0, tint: 0 } });
emu.setMouseMode('absolute');
await emu.saveState(1);                // slot 1 to 4
await emu.loadState(1);
emu.savedFileNames();
emu.machine;                           // the emulated Amiga (below)
emu.renderer;                          // the picture: draw(video)
emu.on('boot', (machine) => { ... });  // each new machine (boot, reset, a save state loaded)
```

A new model or setting doesn't make a new machine object: the one there is is set up again
(`machine.configure`). Each boot makes it `emu.machine`, puts the game's files on its drive,
then calls `machine.loadHunk(bytes, { args, name, workbench })` once: a debugger can wrap
`Amiga.prototype.loadHunk` to put its traps in once the program is there.

### The machine without a page (Node)

`web/js/emu/amiga.js` needs no browser, so tools and tests can run an Amiga:

```js
import { Amiga, MODELS, JOY, KEYCODES, PAL_HZ, FB_W, FB_LINES, STD_X, STD_Y } from './web/js/emu/amiga.js';
const m = new Amiga({ model: 'a500' });  // also chip, slow, fast (KB; the model's own when left out)
m.files.set('LEVEL.DAT', bytes);         // the program's drive: a Map of upper-case names (/ between folders) to Uint8Array
const r = m.loadHunk(bytes, { name: 'Game', args: '-x', workbench: false });   // loaded and started (loadExe is the same)
r.hunks;                  // [{ addr, size, chip }]: where each hunk went, in the file's order
m.program;                // { name, hunks, segList, stackTop, workbench }
m.runFrame();             // until the next frame starts (vpos 0): the picture complete
m.runLine();              // until the next line starts
m.runCycles(10000);       // n of the CPU's clock cycles (m.clock a second: 7093790, or 14187580 on the A1200)
m.exited; m.exitCode;     // the program has ended (its RTS); m.exitTime when (seconds)
m.exitCheck;              // then: null if it gave everything back, else what it didn't, as a string:
                          //   'INTENA $0000, was $602C; OwnBlitter without DisownBlitter (1)'
m.error;                  // why the machine stopped by itself ('illegal instruction at $201234',
                          //   'exec.library function (offset -108) isn't one AmigaEmu does'), or null
m.console;                // what it wrote to Output(); m.onConsole = (text) => {}
m.key('KeyA', true);      // a key down (true) or up, by the browser's name (KeyboardEvent.code); m.keyRaw(0x20, true) by raw code
m.setJoystick(JOY.LEFT | JOY.FIRE1);   // 1 up, 2 down, 4 left, 8 right, 16 fire, 32 the second button; port 1 (0 for port 0)
m.setMouse(160, 100, 1);  // the mouse at a place in lores pixels (its counts move by the difference); buttons 1 left, 2 right, 4 middle
m.moveMouse(5, -3, 0);    // moved by counts
m.peek(0xdff006);         // memory as the CPU sees it (the registers without what reading does); peekWord, peekLong
m.poke(0x40000, 7);       // poke, pokeWord, pokeLong (a custom register as the CPU writes it); pokeRam, writeBytes, clearRam
m.cpu;                    // d[0..7], a[0..7], pc, sr, s (supervisor), vbr, cycles, halted, stopped
m.agnus;                  // vpos, hpos, frame, lof, dmacon, intena, intreq, the copper
m.denise;                 // (also m.video) the picture: fb (Uint32Array, 0xAABBGGRR), width, height, lace
m.ciaA; m.ciaB; m.keyboard;
m.paula;                  // the sound: m.paula.state() gives each channel's state, registers, pointer,
                          //   length counter, level and counts (fetches, words, blocks, irqs)
m.takeAudio();            // the sound since the last call: Float32Array, stereo interleaved, -1..1, at
                          //   m.audioRate (48000 unless set); m.paula.enabled = false makes none
m.pixel(x, y);            // a lores pixel of the standard 320 x 256 window (y 0-511 with interlace on)
m.pixelHires(x, y);       // a hires pixel of the standard 640-wide window
m.pixelShres(x, y);       // the A1200: a super-hires pixel of the standard 1280-wide window
m.denise.colourOf(n);     // colour register n's colour now (0xAABBGGRR): 0-31, or 0-255 on the A1200
m.screenshot();           // { width, height, rgba: Uint8Array }
m.saveState(); m.loadState(state);   // plain objects with typed arrays (the disks in them too)
m.insertDisk(adf, { drive: 0, writeProtected: false });   // an .adf (901,120 bytes) into DF0: (1-3 connect that drive)
m.ejectDisk(0);
m.diskImage(0);           // the disk as it is now: what was written read back into the .adf (null if none)
m.bootDisk(adf);          // switched on with the disk in DF0: to boot (adf: or the one in it); throws if it can't
m.floppy;                 // the drives (m.floppy.drives[n]: cyl, motor, sel, adf) and the disk DMA
```

**Booting with AROS** (or your own Kickstart):

```js
const kickstart = new Uint8Array(fs.readFileSync('web/roms/aros-rom.bin'));
const ext = new Uint8Array(fs.readFileSync('web/roms/aros-ext.bin'));   // AROS's second ROM, at $E00000
const m = new Amiga({ model: 'a1200', kickstart, ext });
m.bootDisk(adf);          // the ROM does the rest: about 7 seconds of the Amiga's time to the startup-sequence on an A500
```

**Disk images** (`web/js/emu/adf.js`, no browser needed):

```js
import { makeAdf, readAdf, writeAdfFile, deleteAdfFile, makeBootBlock, bootChecksum } from './web/js/emu/adf.js';
const { adf, placed } = makeAdf({ files: { Game: exe, 's/startup-sequence': text, 'data/LEVEL1': bytes },
  label: 'My Game', boot: null,     // null: AmigaDOS's boot block; a Uint8Array of code or of 1024 bytes; false: none
  date: new Date(), reserve: [2, 40] });   // blocks kept out of the file system (a track loader's)
const d = readAdf(adf);   // { label, bootable, dos, files: Map, folders, free, problems }
writeAdfFile(adf, 'SAVE.DAT', bytes); deleteAdfFile(adf, 'OLD');   // changed in place, as AmigaDOS would
```

`m.time` is the machine's time in seconds and `m.frames` the frames since it was switched on.
**The picture** includes the border: 800 x 287, a column for each hires pixel (two for a lores
one), from lores position $49 to $1D9 across (400 lores pixels) and lines 26 to 312 down. The
standard 320 x 256 window (DIWSTRT $2C81, DIWSTOP $2CC1) is at x 112-751 (lores 56-375) and y
18-273 (exported as `STD_X` and `STD_Y`). While interlace is on the frame is 800 x 574: the
long frame's lines on the even rows, the short frame's on the odd.

**Debugger traps**, as in the family's other CPUs: `m.cpu.trapFlags` (a `Uint8Array` over the
16 MB of addresses; the host creates it) and `m.cpu.onTrap(pc)`. Before an instruction runs at
`pc` with `trapFlags[pc] != 0`, `onTrap(pc)` is called; a true return skips the instruction. A
debugger that stops part way through a frame sets `m.video.frameCompleted = 2`: `runFrame`
returns after the current instruction.

### The system

With no Kickstart (always, in this stage) AmigaEmu's ROM is at $F80000. ExecBase is at the
address in location 4, in chip RAM, with what start-up code reads: its version (34 on the
A500, 37 on the A600, 39 on the A1200), AttnFlags (0, or 3 on the A1200: a 68010 and a 68020),
ThisTask (the program's Process, with its message port and CLI), VBlankFrequency 50,
IDNestCnt and TDNestCnt (-1), the library list, the E clock's frequency. Each library's jump
table is real (a JMP at each negative offset, 6 bytes apiece) into the ROM, where each
function is one instruction calling into JavaScript and an RTS. These functions are there:

| Library | Functions |
| --- | --- |
| exec | Supervisor, Disable, Enable, Forbid, Permit, SuperState, UserState, AllocMem, FreeMem, AvailMem, FindTask, SetTaskPri, SetSignal, GetMsg, ReplyMsg, WaitPort, OldOpenLibrary, OpenLibrary, CloseLibrary, FindResident (dos.library's), OpenDevice and CloseDevice (trackdisk.device), DoIO, SendIO and WaitIO (trackdisk's commands); AllocVec and FreeVec (version 36 and later); CacheClearU, CacheClearE and CacheControl (37 and later) |
| graphics | LoadView, WaitBlit, WaitTOF, OwnBlitter, DisownBlitter; GfxBase's gb_ActiView, gb_copinit, gb_LOFlist, gb_SHFlist, gb_DefaultFont (an 8 x 8 font), gb_DisplayFlags (PAL), gb_ChipRevBits0 |
| dos | Open (old, new, read-write), Close, Read, Write, Input, Output, Seek, DeleteFile, Lock, UnLock, CurrentDir, IoErr, Delay |
| intuition | RemakeDisplay, RethinkDisplay (the system's view loaded again) |

A function that isn't there stops the run, naming it (`m.error`); so does one the model's
version hasn't. OpenLibrary gives exec, graphics, dos and intuition (asked for by a version no
newer than the model's), and 0 for a newer version or any other library.

- **Supervisor** calls the routine at A5 in supervisor mode with an exception frame on the
  supervisor stack (SR, then the return address, and on the A1200 the 68020's format word,
  $0020), so the routine ends with RTE.
- **The VBR** is 0. On the A1200, MOVEC reads and writes it (and CACR, CAAR, SFC, DFC, USP,
  MSP, ISP); on the A500 and A600 MOVEC is an illegal instruction, as on a 68000: read
  AttnFlags first.
- **The cache**: on the A1200 the instruction cache is on when a program starts (CACR 1, as
  Kickstart 3 leaves it) and empty (LoadSeg clears it). CacheClearU and CacheClearE empty it;
  CacheControl sets EnableI and FreezeI by the mask, empties it for ClearI, and gives the old
  bits back. On the A500 and A600 they do nothing (CacheControl keeps bit 0 for the asking).
- **WaitTOF** returns at the next frame's start, even with interrupts off (a real one would
  wait for ever); **Delay** waits its ticks of 1/50 s; **WaitPort** waits for a message (only
  the WBStartup message ever comes); **WaitBlit** waits for the blitter to finish.
- **The floppy's motor**: the files are the program's floppy (names with no device, or DF0: to
  DF3:; RAM:, DH0: and the like aren't). Open, Read, Write, Close, Lock and DeleteFile on it
  switch the motor on (CIA-B's PRB bit 7 low), and the system's frame interrupt switches it
  off 2 seconds after the last, while multitasking runs. A program that takes the machine back
  straight after a call leaves it running, as on a real Amiga.
- **strictDos** (`m.os.strictDos = true`; off unless set, kept through resets): a dos.library
  call that needs the system (Open, Close, Read, Write, Seek, DeleteFile, Lock, UnLock, Delay)
  made while the program has it stopped stops the run, saying why: the supervisor's mode, the
  SR's level or Disable holding interrupts off, Forbid, a level 1-6 vector not the system's,
  the system's INTENA or its DMA for the disk and blitter off, or (Kickstart 1.3) the blitter
  owned. A real Kickstart hangs or crashes on such a call; AmigaEmu's own dos.library would
  otherwise answer it. Hewco BASIC's files library hands the system back for each call and is
  tested with it on.
- **The interrupts** at $64-$7C go to the ROM's handlers: level 3 counts the vertical blanks
  and clears what was asked; level 2 reads CIA-A's ICR and answers the keyboard's handshake;
  level 6 reads CIA-B's. The other vectors go to a handler that stops the run with the
  exception and where it happened (a Guru Meditation, in effect).
- **Memory**: AllocMem gives fast RAM first, then slow, then chip (MEMF_CHIP for chip only,
  MEMF_FAST for fast only, MEMF_CLEAR, MEMF_LARGEST and MEMF_TOTAL for AvailMem). The system's
  own structures are in chip RAM below $C000.
- **Booting a disk** (`m.bootDisk`): the boot block (blocks 0 and 1 of DF0:'s disk) is read
  into chip RAM, its "DOS" and checksum checked, and its code called as Kickstart's strap calls
  it: in user mode, ExecBase in A6, trackdisk's IOStdReq (as it was after reading the boot
  block) in A1. A boot block that gives back D0 = 0 and dos.library's initialisation in A0
  (from FindResident, as AmigaDOS's own boot block does) starts AmigaEmu's AmigaDOS: the disk's
  files (its OFS) become the program's drive, and the first line of `s/startup-sequence` that
  names a program on the disk (in its top folder or in C) starts it, with the rest of the line
  as its arguments; other lines are passed over (a disk with no startup-sequence ends the run
  there, with exit code 0: AmigaDOS's shell would wait for a command). Before AmigaDOS starts,
  what the boot block's own program (an intro, a track loader's game) didn't give back is in
  `m.bootCheck`, as the exit check below says it (null: all of it). What the program writes or deletes on the
  floppy is done on the disk too (`m.diskImage()`). A boot block that never gives back (an
  intro, a game's own track loader) just runs; DoIO on trackdisk does CMD_READ, CMD_WRITE,
  TD_FORMAT, TD_MOTOR, CMD_UPDATE, CMD_CLEAR, TD_SEEK, TD_CHANGENUM, TD_CHANGESTATE,
  TD_PROTSTATUS and TD_GETNUMTRACKS at once on DF0:'s disk, and a loader that drives the
  hardware itself gets the real drive and disk DMA.
- **The exit check**: when the program returns, its stack pointer must be where it started,
  the CPU in user mode, and DMACON, INTENA, ADKCON, the VBR, the level 1-6 vectors (through
  the VBR), COP1LC (gb_copinit's list, the copper running), the CIAs' control registers and
  interrupt masks, gb_ActiView, Forbid and Disable's counts, OwnBlitter's, the libraries'
  open counts and (from the Workbench) the WBStartup reply as they were. `m.exitCheck` names
  what isn't. Replying to WBStartup inside a Forbid that isn't ended is allowed, as
  Workbench programs do.

### Hewco BASIC

Hewco BASIC's VS Code extension, its web and itch.io builds and its tests can use AmigaEmu as
they use STEmu. What they rely on, which stays as it is:

- The page: `js/amigaemu.js` exports `AmigaEmu`; `css/amigaemu.css`. `new AmigaEmu(el, {
  model, chip, slow, fast, urlParams: false, ui: { title, clickToStart: true }, hotkeys: {
  fullscreen: '' } })`, then `emu.loadConfiguredMedia` replaced with one that calls `await
  emu.addFile(name, bytes, 'program')`, then `await emu.init()`. `emu.machine`,
  `emu.pause(on)`, `emu.paused`, `emu.renderer.draw`, and `el.requestFullscreen` for full
  screen. (There is no `emu.audio` until Paula comes.)
- The machine: `new Amiga({ model, chip, slow, fast })`, `loadHunk` (and `loadExe`),
  `runFrame`, `peek`/`peekWord`/`peekLong`/`poke`, `exited`, `exitCode`, `exitCheck`, `error`,
  `files`, `key`, `keyRaw`, `setJoystick`, `setMouse`, `moveMouse`, `screenshot`, `pixel`,
  `video.fb`/`width`/`height`, `onConsole`, `saveState`/`loadState`, `cpu.trapFlags`/`onTrap`,
  and `KEYCODES` (the browser's key names to raw codes).
- The start-up code: take the machine as a game does (OpenLibrary graphics; save gb_ActiView;
  LoadView(0) and WaitTOF twice; OwnBlitter and WaitBlit; Forbid; save DMACON, INTENA, INTREQ
  and ADKCON; on a 68010 or later, read the VBR with MOVEC through Supervisor; then the
  hardware), and give it back in reverse (the old interrupt vector, gb_copinit into COP1LC
  with a COPJMP1, DMACON, INTENA, INTREQ and ADKCON with bit 15 set, LoadView of the old view,
  WaitTOF, DisownBlitter, Permit, CloseLibrary) and return with RTS: `exitCheck` is then null.
  Don't call functions outside the table above, use MOVEC on the A500 or A600, or leave a
  Disable or Forbid running.

---

## 6. Testing

`npm test` runs `tools/test/api.mjs` (the machine with small 68000 programs written for the
tests: the hunk loader, the Shell's and Workbench's starts, a whole takeover given back on each
model and one that forgets, the copper's colours to the colour clock, every bit plane mode, the
CPU's waits for its slots, the CIAs' timers and clocks, the keyboard's protocol, joysticks and
mouse, dos.library's files, exec's memory, crashes, save states), `tools/test/sprites.mjs`
(the hardware sprites: DMA lists and the chain down the screen, pixels against a model,
attached pairs, priorities against one and two playfields, CLXDAT and CLXCON, manual mode,
hires, the DMA's slots, a save state), `tools/test/aga.mjs` (the A1200's AGA: Lisa's id,
colour registers read as 0, 256 colours of 24 bits by bank and LOCT, 8 planes in lores at 1x,
2x and 4x with the planes' slots a line, hires and super-hires, Extra Half-Brite and KILLEHB,
7 planes, HAM8 and HAM6, dual playfield with PF2OF and PF2PRI, BPLAM, BPLCON1's AGA delay,
BRDRBLNK, sprites 32 and 64 wide, ESPRM and OSPRM, BRDSPRT, the A500 and A600 taking none of
it, the system's AGA registers, a save state), `tools/test/blitter.mjs`
(the blitter by pixel and by cycles: copies, shifts and masks both ways, minterms, fills,
ECS's registers, lines in every octant against Bresenham's, each channel combination's
cycles, refresh and the bit planes taking cycles, BLTEN, BLTPRI against a program on the CPU,
WaitBlit and the BLIT interrupt from a program, a save state part way through),
`tools/test/paula.mjs` (the sound: each channel's slot, periods, lengths, the block's restart
and interrupt, LEN 1, periods too short for the DMA, DMA off part way, manual mode, attach
volume and period, left and right, pitch, volume, the LED filter, level 4 from a program, a
save state part way through), `tools/test/floppy.mjs` (the disks: .adf images made, read back
and changed in place, the boot block's checksum, MFM tracks and their sectors, the drives'
lines on the CIAs and the index, disk DMA reads with and without WORDSYNC and a write read back
into the image, a save state with a disk; disks booted by AmigaEmu's own strap and AmigaDOS and
by AROS on the A500, A600 and A1200, a program's file found on the disk afterwards; `--quick`
leaves AROS out), `tools/test/cpu020.mjs` (the A1200's 68EC020 with small
68020 programs: each instruction group's results and flags, the addressing modes, the
exception frames and RTE's formats, the control registers, the cache's stale code, freeze and
entry clear, the times, the A500 keeping the 68000, an address error's frame, a save state) and
`tools/test/cpu-tests.mjs` (the SingleStepTests 68000 suite, found in STEmu's
`tools/test/downloads/` when it is beside this project, else fetched with `npm run
fetch-tests`: about 190 MB, not part of the project). `npm run test:quick` runs 200 tests of
each CPU file. See `tools/test/README.md`.

The test programs are 68000 assembler inside `api.mjs`, `blitter.mjs` and `paula.mjs` (68020 in
`cpu020.mjs`), made into hunk files with Hewco
BASIC's own assembler (`tools/test/asm.mjs`), and kept in `tools/test/programs/` so the tests
run without it.

| Tests | Pass |
| --- | --- |
| `api.mjs` | 87 of 87 |
| `blitter.mjs` | 46 of 46 |
| `sprites.mjs` | 35 of 35 |
| `aga.mjs` | 38 of 38 |
| `paula.mjs` | 27 of 27 |
| `cpu020.mjs` | 139 of 139 |
| `floppy.mjs` | 51 of 51 |
| SingleStepTests 68000 (124 files) | 996 321 of 1 000 060 (99.63%), as STEmu |

The CPU's failures are STEmu's known ones (ASR's X and C flags, two `ASL.b` tests and one
`DIVU`: `tools/test/README.md`).

On this computer an Amiga 500 runs about 9 times faster than a real one in Node (a busy
program polling the CIA from slow RAM, 500 frames in 1.06 s; an A1200 1.19 s), and about 13
times with the CPU stopped.

---

## 7. What is approximate or missing

- **Timing not checked against a real machine.** The HRM gives the DMA slots' count, not each
  position: refresh is put at colour clocks $01-$07, the CPU's own slots are the even ones.
  The bit planes' fetch order within a unit (lores - 4 6 2 - 3 5 1, hires 4 2 3 1 4 2 3 1) is
  the HRM's figures'. A CPU access to the chip bus waits for a free even slot and takes two
  colour clocks; on the A1200 the 68EC020 runs at 14 MHz with the same two-colour-clock chip
  accesses, a long one access on Alice's 32-bit chip bus. A word loaded into
  Denise at colour clock c shows from lores position 2c + 3 (so DDFSTRT $38 meets DIWSTRT
  $81, as the HRM's formula says), and a register written at colour clock c changes the
  picture from there too: the delay is AmigaEmu's choice.
- **A line is 227 colour clocks** and a frame 313 lines (312 for interlace's short frames).
  The HRM's 227.5 is NTSC's; PAL machines aren't modelled with alternating line lengths.
  Without interlace every frame is long (LOF stays set): unchecked.
- **The copper**: its two words fetched in even slots, a WAIT compared every colour clock with
  the copper fetching again from the next even slot after it comes true, the danger bit's
  ranges (OCS: below $40 always stops it, $40-$7E unless CDANG; ECS: below $80 unless CDANG):
  from the HRM, the details of when a WAIT wakes unchecked.
- **The blitter's timing**: each colour clock is one of its cycles, a word's cycles in the order
  of the HRM's Table 6-2 (with D written a word behind when there are sources, the first
  word's D cycle idle and the last D after the last word); a line takes 4 cycles a pixel
  (C, idle, D, idle). Unchecked: the order within a word or a pixel, the cycles between
  BLTSIZE's write and the first (none here), fill mode costing nothing more, and the "blitter
  nasty" rule (without BLTPRI the blitter lets the CPU have an even cycle after keeping it
  waiting for three; counted in colour clocks). In line mode the texture is read from bit 15
  - BSH, a bit further each pixel, and every pixel's D goes to BLTCPT (unchecked).
- **The CIAs**: an access waits for the E clock (6 to 15 CPU clocks on the 68000); a timer
  starts at once, without the real chips' couple of E clocks' delay; the serial port's output
  takes 16 of timer A's underflows a byte; counting CNT pulses counts nothing.
- **The keyboard**: 60 microseconds a bit (480 a byte), the handshake at least 85 (the HRM's
  figures); the 143 ms timeout and the resync's 1 bits are from the HRM, their exact timing
  unchecked. Its buffer holds more than 10 keys and never sends $FA. Caps Lock is a key like
  the others (no light). The power-up stream ($FD, $FE) has gone by when a program starts.
- **The A1200's AGA** (denise.js, agnus.js, sprites.js) is from the AGA register notes and
  WinUAE's behaviour as remembered; WinUAE wasn't to hand to compare, so unchecked: the slots
  inside the 2x and 4x fetch units (the planes' 8 fetches at a unit's start, the rest free),
  how far past DDFSTOP a wide fetch goes (to the end of the unit DDFSTOP is in), a DDFSTRT off a
  unit's boundary, the pointers' low bits (not used by a wide fetch), where each width's first
  pixel shows (as OCS's for the same DDFSTRT), HAM6's low nibble on AGA (the 4-bit value in both
  nibbles here, so HAM6 pictures look as on the A500), the attached sprites' bank (OSPRM's),
  LOCT clear copying the high nibbles into the low ones. Not there: the sprites' resolution
  (SPRES: sprites are always lores pixels), SSCAN2 and the AGA sprite position bits, CLXCON2,
  BPLAM in HAM modes, BPLCON2's RDRAM, the AGA window's finer DIWHIGH bits, ECS's super-hires
  and border blank on the A600. A line with super-hires pixels is drawn at 1600 across (fbS);
  the 800-wide frame shows each pair's mean.
- **The A1200's 68EC020**: an instruction takes the 68020 User's Manual's cache-case time (as
  remembered, not checked against the manual's pages or a real A1200: no WinUAE here), plus
  each access's wait past 3 clocks, plus each instruction long fetched from memory (a cache
  miss, or the cache off) in full: a real 020 fetches while it works, so a loop without the
  cache is a little slower here. The full extension word's forms add 2 clocks, a long
  displacement 2 more and a memory indirection 3 (near enough). The trace on change of flow
  (T0), the master stack (M bit), CALLM, RTM, CAS2 and BKPT aren't there (the last four are
  illegal instructions). An address error or bus error pushes the short bus fault frame
  (format $A) and RTE of it runs the instruction again.
- **Paula's sound** follows the HRM's state machine (as Tom Harte's Clock Signal transcribes
  its figure), a word at a time: the first word is fetched twice (Agnus's pipeline), a block's
  restart takes AUDxLC and AUDxLEN as its last word is fetched and asks for the interrupt as the
  next block starts to play, a word too late for its period plays the old one again. Unchecked
  against a real machine: the colour clock of each step after a fetch, the interrupt's place in
  the line (the CPU sees it as the event comes: at most a line late through the slots), attach
  mode's DMA timing, the filters' shapes (one pole at 4.4 kHz on the A500 and A600, two at
  3.3 kHz for the LED filter, none on the A1200 but the LED's), and the 8-bit DAC's levels
  (taken as straight lines).
- **Fast RAM** at $200000 can be added to every model (in this stage, as a Zorro II board
  would be); a real A1200 has its own fast RAM elsewhere, on a trapdoor card.
- **No Kickstart** (the default): only the functions in section 4's table are there. **With a
  Kickstart** (`new Amiga({ kickstart, ext })`): AROS's (included) boots disks on the three
  models; Commodore's are untried (none here). Not there for a Kickstart: autoconfig (so fast
  RAM isn't found), Gayle's IDE and PCMCIA (the A600 and A1200 read nothing there), the
  real-time clock, the serial and parallel ports.
- **The floppy drives** (`floppy.js`): the disk turns at exactly 300 revolutions a minute (a
  word every 113.5 colour clocks, 6,250 words a track; real drives vary a little), every
  drive's disk at the same place in its turn; the words reach chip RAM once a line (at colour
  clock $09) and whenever a disk register is used, so a word can land up to a line late, and
  the DMA takes no slots from anyone (its slots are odd ones). A sync word is only found on a
  word boundary (tracks made from an .adf are all on word boundaries; a track written at an odd
  bit offset by a protection scheme can't be made). A write lands as the words are written
  (no write precompensation, no gap at the index), and the image is read back sector by
  sector: a sector is kept only with both checksums right. /RDY is low as soon as the motor is
  on (a real drive takes about half a second), and a drive with its motor off gives the 3.5"
  double density drive's ID (all ones). Only double density disks (880K .adf); no .dms or
  .ipf, no high density, no 5.25" drives.
- **Not there yet**: Paula's serial port, the real-time clock, the parallel port, ECS's other
  display modes on the A600 (super-hires, productivity, the border blank).
- **The sprites** (`sprites.js`): their DMA slots ($17 + 4n, $19 + 4n), the first control
  words fetched on line 25 and the HSTART that meets the window's first pixel ($80 for
  DIWSTRT's $81: the HRM's own examples disagree) are AmigaEmu's choices, unchecked against a
  real machine; on the A500 and A600 sprites show only inside the display window (ECS's
  BRDRSPRT isn't there); the A1200's wide sprites, their banks and BRDSPRT are above.
- **The font** in gb_DefaultFont is font8x8 (below), not Topaz.

---

## Licences

- AmigaEmu is under the GNU General Public License, version 2 or (at your option) any later
  version. See `LICENSE`.
- The 68000 comes from STEmu (by HEWCO). The machine, its chips and its system were written for
  AmigaEmu from the Amiga Hardware Reference Manual's description; no Commodore or AROS code is
  part of AmigaEmu's own (AROS's ROM is beside it as data, below). The page, toolbar and save states come from STEmu (and PCEmu, GBEmu,
  ZXEmu and AmsEmu before it), by HEWCO. The floppy drives, the MFM tracks and the OFS
  (`floppy.js`, `adf.js`) were written for AmigaEmu from the Hardware Reference Manual's and
  the ROM Kernel Reference Manual's descriptions. The CRT filter (`web/js/host/crtfilter.js`) is the one
  the other emulators share, a port of Viccy H20's, by HEWCO.
- The text font is mostly font8x8 by Daniel Hepper, which its author released into the public
  domain; `web/js/emu/font.js` gives its source and credits.
- **AROS's Kickstart replacement** (`web/roms/aros-rom.bin`, `aros-ext.bin`) is included,
  unchanged, under the AROS Public License 1.1 (its text in `web/roms/AROS-LICENSE.txt`). Its
  source is available from the AROS project, https://github.com/aros-development-team/AROS
  (this build is the nightly of 14 December 2026, commit ac8f8469ba). AmigaEmu loads it as data
  and doesn't change it; `THIRD-PARTY-NOTICES.md` gives the build, its checksums and the terms.
- The SingleStepTests 68000 suite is not included; `tools/test/README.md` says where it comes
  from and under which licence (MIT).
