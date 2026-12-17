# Third-party notices

AmigaEmu itself is under the GNU General Public License, version 2 or later (`LICENSE`). This
file lists what it includes that others made, and the terms it comes under.

## AROS's Kickstart replacement ROM

`web/roms/aros-rom.bin` (512K, for $F80000) and `web/roms/aros-ext.bin` (512K, for $E00000)
are the AROS Research Operating System's Kickstart replacement for the Amiga, made by the AROS
Development Team. They are included as they were built, **unchanged**, and kept apart from
AmigaEmu's code: AmigaEmu loads them as data, as WinUAE and FS-UAE do, only when a Kickstart is
asked for (the page's "AROS" Kickstart, or `new Amiga({ kickstart, ext })` in Node).

- **The build:** the AROS nightly build of 14 December 2026 for amiga-m68k (ABI v1), "Version
  Git ac8f8469ba", as the Shell's banner says. The two files are `boot/amiga/aros-rom.bin` and
  `boot/amiga/aros-ext.bin` from the ISO image `aros-amiga-m68k.iso` in
  `AROS-20261214-amiga-m68k-boot-iso.zip`, downloaded on 17 December 2026 from the AROS
  project's files at SourceForge
  (https://sourceforge.net/projects/aros/files/nightly2/20261214/Binaries/), its MD5 checked.
- **Their checksums:** aros-rom.bin MD5 `dd2ce6590733bc3a8d20b8ab6bc6b592`, SHA-256
  `91e5752b565ea89076352beeefa6a8e8864b022f53825c6c35e16bb619d5da3c`; aros-ext.bin MD5
  `e02ee19edd4772f89eab33c389190d5b`, SHA-256
  `2fe8c91f299e06bb3ecff86aa5e0b41c151481de12eb8452e69a953ef2691931`.
- **The licence:** the AROS Public License, version 1.1 (based on the Mozilla Public License
  1.1). Its full text is in `web/roms/AROS-LICENSE.txt`, and the build's acknowledgements in
  `web/roms/AROS-ACKNOWLEDGEMENTS.txt`, both as they came with the build.
- **The source code** of these ROMs is available under the AROS Public License from the AROS
  project: https://github.com/aros-development-team/AROS (the build above is its commit
  ac8f8469ba), and through https://aros.sourceforge.io/. AmigaEmu makes no changes to it.

The AROS Public License lets the ROMs be passed on, free of charge or not, as part of a larger
work such as this one, provided their licence goes with them, this notice of where their
source is, and any changes are published as source (there are none). AmigaEmu's own code is
not covered by the AROS Public License, nor AROS's by AmigaEmu's GPL: they are separate works,
one loading the other as data.

Commodore's Kickstart ROMs are not included and never will be: they are not ours to hand out.
A player's own Kickstart may be put in `web/roms/` (git ignores everything there but the files
above and the README).

## Other parts

- The 68000 comes from STEmu (by HEWCO, GPL v2 or later).
- The text font is mostly font8x8 by Daniel Hepper, which its author released into the public
  domain; `web/js/emu/font.js` gives its source and credits.
- The CRT filter (`web/js/host/crtfilter.js`) is the one HEWCO's emulators share, a port of
  Viccy H20's (GPL v2 or later).
