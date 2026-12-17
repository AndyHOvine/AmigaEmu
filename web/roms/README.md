# Kickstart ROMs

AmigaEmu needs no ROM: it has its own small one, made as the machine starts (`js/emu/os.js`),
and the system a program calls (exec, graphics, dos and a few of intuition's functions) is
done in JavaScript. Programs run on that, at once, with no Workbench; a disk boots by its boot
block and its startup-sequence.

**AROS's free Kickstart replacement** is here: `aros-rom.bin` (for $F80000) and `aros-ext.bin`
(for $E00000), unchanged, with its licence (`AROS-LICENSE.txt`, the AROS Public License 1.1)
and acknowledgements (`AROS-ACKNOWLEDGEMENTS.txt`). With it a disk boots as on a real Amiga:
Kickstart reads its boot block through trackdisk.device and AmigaDOS runs its startup-sequence.
`THIRD-PARTY-NOTICES.md` in AmigaEmu's folder says which build it is and where its source is.

Your own Kickstart ROMs (Commodore's) may go here too: git ignores everything in this folder
but the AROS files and this README, and a built package never takes a ROM from here unless
the AROS Kickstart is asked for (then only the AROS files and their licence).
