// Live presence between the two screens: cursors (desktop), tap ripples
// (from phones), and the deck lift when the other person is about to draw.
// None of this is stored; the server just relays it.

import { colorHex } from './table.js';
import { animate, h } from './dom.js';

const SEND_EVERY_MS = 66; // ~15 updates a second
const IDLE_FADE_MS = 3000;

const ARROW = 'M3 2.5 L3 21 L8.2 16.2 L11.6 23.6 L15 22 L11.7 14.8 L18.8 14.8 Z';

export class Presence {
  /**
   * @param {object} deps
   * @param {import('./table.js').Table} deps.table
   * @param {(payload: object) => void} deps.send
   * @param {() => boolean} deps.isCompact
   */
  constructor(deps) {
    this.deps = deps;
    this.private = false; // true while rock-paper-scissors picks are open
    this.board = deps.table.board;
    this.layer = deps.table.cursorLayer;
    this.remote = new Map(); // seat -> { el, x, y, tx, ty, seenAt }
    this.lastSent = 0;
    this.lastX = -1;
    this.lastY = -1;
    this.pendingMove = null;
    this.bind();
    this.frame = requestAnimationFrame(() => this.loop());
  }

  bind() {
    this.board.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.deps.isCompact() || this.private) return;
      const r = this.board.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      this.queueMove(x, y);
    });
    this.board.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      this.pendingMove = null;
      this.deps.send({ t: 'cur', off: true });
    });
    window.addEventListener('blur', () => this.deps.send({ t: 'cur', off: true }));
    // Phones and tablets: share taps as a ripple on whatever was tapped.
    this.board.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || this.private) return;
      const target = e.target.closest('[data-anchor]');
      if (target && this.board.contains(target)) this.deps.send({ t: 'tap', anchor: target.dataset.anchor });
    });
  }

  queueMove(x, y) {
    if (Math.abs(x - this.lastX) < 0.001 && Math.abs(y - this.lastY) < 0.001) return;
    const now = performance.now();
    if (now - this.lastSent >= SEND_EVERY_MS) {
      this.flushMove(x, y, now);
    } else {
      this.pendingMove = { x, y };
      clearTimeout(this.moveTimer);
      this.moveTimer = setTimeout(() => {
        if (this.pendingMove) this.flushMove(this.pendingMove.x, this.pendingMove.y, performance.now());
      }, SEND_EVERY_MS - (now - this.lastSent));
    }
  }

  flushMove(x, y, now) {
    if (this.private) return;
    this.pendingMove = null;
    this.lastSent = now;
    this.lastX = x;
    this.lastY = y;
    this.deps.send({ t: 'cur', x, y });
  }

  /** Messages relayed from the other person. */
  onMessage(msg, view) {
    const seat = msg.s;
    if (!view || !view.seats[seat]) return;
    if (msg.t === 'cur') {
      if (msg.off) this.hideCursor(seat);
      else this.moveCursor(seat, msg.x, msg.y, view);
    } else if (msg.t === 'hover') {
      this.deps.table.setPeek(seat, msg.on);
    } else if (msg.t === 'tap') {
      if (!this.private) this.ripple(seat, msg.anchor, view);
    }
  }

  cursorEl(seat, view) {
    let entry = this.remote.get(seat);
    const seatInfo = view.seats[seat];
    if (!entry) {
      const svg = `<svg class="cursor-arrow" width="26" height="28" viewBox="0 0 24 26"><path class="cursor-outer" d="${ARROW}"/><path class="cursor-fill" d="${ARROW}"/></svg>`;
      const label = h('span', { class: 'cursor-name' });
      const el = h('div', { class: 'cursor', html: svg });
      el.append(label);
      this.layer.append(el);
      entry = { el, label, x: 0, y: 0, tx: 0, ty: 0, seenAt: 0, visible: false };
      this.remote.set(seat, entry);
    }
    entry.el.style.setProperty('--pc', colorHex(seatInfo.color));
    if (entry.label.textContent !== seatInfo.name) entry.label.textContent = seatInfo.name;
    return entry;
  }

  /** Picks are open: stop sharing presence and hide the other cursor. */
  setPrivate(on) {
    if (on === this.private) return;
    this.private = on;
    if (on) {
      this.pendingMove = null;
      clearTimeout(this.moveTimer);
      this.deps.send({ t: 'cur', off: true });
      for (const seat of this.remote.keys()) this.hideCursor(seat);
    }
  }

  moveCursor(seat, x, y, view) {
    if (this.deps.isCompact() || this.private) return;
    const entry = this.cursorEl(seat, view);
    entry.tx = x * this.board.offsetWidth;
    entry.ty = y * this.board.offsetHeight;
    if (!entry.visible) {
      entry.x = entry.tx;
      entry.y = entry.ty;
    }
    entry.visible = true;
    entry.seenAt = performance.now();
    entry.el.classList.add('show');
  }

  hideCursor(seat) {
    const entry = this.remote.get(seat);
    if (!entry) return;
    entry.visible = false;
    entry.el.classList.remove('show');
  }

  loop() {
    const now = performance.now();
    for (const entry of this.remote.values()) {
      if (!entry.visible) continue;
      // Ease toward the latest position: smooth at ~15 updates a second.
      entry.x += (entry.tx - entry.x) * 0.35;
      entry.y += (entry.ty - entry.y) * 0.35;
      entry.el.style.transform = `translate3d(${entry.x.toFixed(1)}px, ${entry.y.toFixed(1)}px, 0)`;
      const idle = now - entry.seenAt > IDLE_FADE_MS;
      entry.el.classList.toggle('idle', idle);
    }
    this.frame = requestAnimationFrame(() => this.loop());
  }

  ripple(seat, anchor, view) {
    const target = this.board.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`);
    if (!target || target.offsetParent === null) return;
    const r = this.deps.table.rect(target);
    const dot = h('span', { class: 'ripple' });
    dot.style.setProperty('--pc', colorHex(view.seats[seat].color));
    dot.style.left = `${r.x + r.w / 2}px`;
    dot.style.top = `${r.y + r.h / 2}px`;
    this.layer.append(dot);
    animate(dot, [
      { transform: 'translate(-50%,-50%) scale(0.2)', opacity: 0.9 },
      { transform: 'translate(-50%,-50%) scale(1.6)', opacity: 0 },
    ], { duration: 700, easing: 'ease-out' }).then(() => dot.remove());
  }

  /** Someone changed colour: recolour their cursor straight away. */
  syncColors(view) {
    for (const [seat, entry] of this.remote) {
      if (view.seats[seat]) entry.el.style.setProperty('--pc', colorHex(view.seats[seat].color));
    }
  }

  /** Forget a seat's cursor (e.g. they went offline). */
  syncOnline(online) {
    for (const [seat] of this.remote) {
      if (!online[seat]) this.hideCursor(seat);
    }
  }

  destroy() {
    cancelAnimationFrame(this.frame);
  }
}
