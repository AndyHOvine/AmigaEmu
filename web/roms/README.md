# Kickstart ROMs

AmigaEmu needs no ROM: it has its own small one, made as the machine starts (`js/emu/os.js`),
and the system a program calls (exec, graphics, dos and a few of intuition's functions) is
done in JavaScript. Programs run on that, at once, with no Workbench.

Kickstart itself (Commodore's, or AROS's free one) is for a later stage: nothing here is used
yet. Nothing but this file goes into git, and a built package never takes a ROM from here
(Commodore's Kickstart is not ours to hand out).
