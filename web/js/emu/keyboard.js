// The Amiga's keyboard for AmigaEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// The keyboard's own processor sends each key as a byte over two lines to CIA-A's serial port:
// KCLK to its CNT pin, KDAT to SP. A key going down sends its raw code, going up the code +
// $80, the bits in the order 6 5 4 3 2 1 0 7 (so the up/down bit last) and inverted (a 1 is
// sent low): the CIA's SDR then holds NOT (code ROL 1), which a program turns back with
// NOT.B and ROR.B #1. A byte takes 8 bits of 60 us (the HRM's 20 us before, during and after
// each clock pulse): 480 us.
//
// After each byte the keyboard waits for the computer's handshake: KDAT pulled low for at least
// 85 us (the HRM: "the pulse must be at least 85 microseconds"), which a program does by
// setting CIA-A's CRA bit 6 (the serial port to output) and clearing it again. A shorter pulse
// is not seen. Only then is the next byte sent (keys pressed meanwhile wait in its buffer of 10;
// AmigaEmu keeps more, and never sends $FA for an overflow). If no handshake comes within 143
// ms, the keyboard is out of step: it clocks out a 1 bit every 143 ms until one comes (each 8
// make a byte of 0 in SDR, an interrupt, which decodes as $FF), then sends $F9 ("last key code
// bad") and the lost code again. The power-up key stream ($FD, $FE) has already gone by when a
// program starts (AmigaEmu starts with the keyboard idle). Caps Lock is a key like the others
// (the real one sends its down code when its light goes on and its up code when it goes off).
//
// KEYCODES: the browser's key names (KeyboardEvent.code) to the Amiga's raw codes.

export const KEYCODES = {
  Backquote: 0x00, Digit1: 0x01, Digit2: 0x02, Digit3: 0x03, Digit4: 0x04, Digit5: 0x05, Digit6: 0x06, Digit7: 0x07,
  Digit8: 0x08, Digit9: 0x09, Digit0: 0x0a, Minus: 0x0b, Equal: 0x0c, Backslash: 0x0d, Numpad0: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Numpad1: 0x1d, Numpad2: 0x1e, Numpad3: 0x1f,
  KeyA: 0x20, KeyS: 0x21, KeyD: 0x22, KeyF: 0x23, KeyG: 0x24, KeyH: 0x25, KeyJ: 0x26, KeyK: 0x27, KeyL: 0x28,
  Semicolon: 0x29, Quote: 0x2a, IntlHash: 0x2b, Numpad4: 0x2d, Numpad5: 0x2e, Numpad6: 0x2f,
  IntlBackslash: 0x30, KeyZ: 0x31, KeyX: 0x32, KeyC: 0x33, KeyV: 0x34, KeyB: 0x35, KeyN: 0x36, KeyM: 0x37,
  Comma: 0x38, Period: 0x39, Slash: 0x3a, NumpadDecimal: 0x3c, Numpad7: 0x3d, Numpad8: 0x3e, Numpad9: 0x3f,
  Space: 0x40, Backspace: 0x41, Tab: 0x42, NumpadEnter: 0x43, Enter: 0x44, Escape: 0x45, Delete: 0x46,
  NumpadSubtract: 0x4a, ArrowUp: 0x4c, ArrowDown: 0x4d, ArrowRight: 0x4e, ArrowLeft: 0x4f,
  F1: 0x50, F2: 0x51, F3: 0x52, F4: 0x53, F5: 0x54, F6: 0x55, F7: 0x56, F8: 0x57, F9: 0x58, F10: 0x59,
  NumLock: 0x5a, ScrollLock: 0x5b, NumpadDivide: 0x5c, NumpadMultiply: 0x5d, NumpadAdd: 0x5e,
  // Help: the PC has none; F11, Insert and Page Up are given it
  F11: 0x5f, Insert: 0x5f, PageUp: 0x5f,
  ShiftLeft: 0x60, ShiftRight: 0x61, CapsLock: 0x62, ControlLeft: 0x63, ControlRight: 0x63, AltLeft: 0x64, AltRight: 0x65,
  MetaLeft: 0x66, MetaRight: 0x67, ContextMenu: 0x67, F12: 0x67,
};

export const KBD = { BIT_US: 60, HANDSHAKE_US: 85, TIMEOUT_MS: 143 };

const IDLE = 0, SENDING = 1, WAITING = 2, RESYNC = 3;

export class Keyboard {
  // hz: the CPU's clock; cia: CIA-A; schedule(t): an event wanted at CPU cycle t
  constructor(hz, cia, schedule) {
    this.hz = hz;
    this.cia = cia;
    this.schedule = schedule;
    this.us = hz / 1e6;
    this.reset(0);
  }

  reset(now) {
    this.queue = [];
    this.state = IDLE;
    this.next = Infinity;
    this.sending = 0;
    this.lowAt = -1;
    this.resyncBits = 0;
    this.lost = -1;
    this.now = now;
    this.sent = 0; // bytes sent (for tests)
    this.handshakes = 0;
    this.lastHandshakeUs = 0;
  }

  // a key down or up by its raw code
  key(code, down, now) {
    this.queue.push((code & 0x7f) | (down ? 0 : 0x80));
    if (this.state === IDLE) this.send(now);
  }

  send(now) {
    if (!this.queue.length) { this.state = IDLE; this.next = Infinity; return; }
    this.sending = this.queue.shift();
    this.state = SENDING;
    this.next = now + Math.round(8 * KBD.BIT_US * this.us);
    this.schedule(this.next);
  }

  // what is due by CPU cycle now
  run(now) {
    while (this.next <= now) {
      const t = this.next;
      if (this.state === SENDING) {
        const k = this.sending;
        this.cia.serialIn(~((k << 1) | (k >> 7)) & 0xff);
        this.sent++;
        this.state = WAITING;
        this.next = t + Math.round(KBD.TIMEOUT_MS * 1000 * this.us);
      } else if (this.state === WAITING) {
        // no handshake: out of step
        this.lost = this.sending;
        this.state = RESYNC;
        this.resyncBits = 0;
        this.next = t;
      } else if (this.state === RESYNC) {
        if (++this.resyncBits % 8 === 0) this.cia.serialIn(0x00);
        this.next = t + Math.round(KBD.TIMEOUT_MS * 1000 * this.us);
      } else this.next = Infinity;
    }
  }

  // CIA-A's CRA bit 6: KDAT pulled low (output) or let go
  spMode(output, now) {
    if (output) { this.lowAt = now; return; }
    if (this.lowAt < 0) return;
    const us = (now - this.lowAt) / this.us;
    this.lowAt = -1;
    this.lastHandshakeUs = us;
    if (us < KBD.HANDSHAKE_US) return;
    this.handshake(now);
  }

  handshake(now) {
    this.handshakes++;
    if (this.state === WAITING) { this.send(now); return; }
    if (this.state === RESYNC) {
      this.queue.unshift(0xf9, this.lost);
      this.lost = -1;
      this.send(now);
    }
  }

  saveState() {
    return { queue: this.queue.slice(), state: this.state, next: this.next === Infinity ? null : this.next, sending: this.sending, lowAt: this.lowAt, resyncBits: this.resyncBits, lost: this.lost, sent: this.sent, handshakes: this.handshakes };
  }

  loadState(s) {
    Object.assign(this, s, { queue: s.queue.slice(), next: s.next === null ? Infinity : s.next });
  }
}
