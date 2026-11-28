// Live presence between the two screens: cursors (desktop), tap ripples
// (from phones), and the deck lift when the other person is about to draw.
// None of this is stored; the server just relays it.
//
// Cursor smoothness without extra messages: the sender samples the pointer
// every animation frame but only sends ~10 batches a second, each carrying
// the frames since the last one. The receiver plays those points back on a
// short fixed delay and interpolates between them, so the other cursor
// follows the real path at full frame rate instead of hopping between
// updates or easing behind them.

import { colorHex } from './table.js';
import { animate, h } from './dom.js';

// Every incoming WebSocket message counts against the free plan's daily
// Durable Object request quota, so cursors stay at ~10 messages a second.
const SEND_EVERY_MS = 100; // ~10 messages a second while moving, none when still
const MAX_SAMPLES = 8; // points per message (downsampled on high-refresh screens)
const PLAYBACK_DELAY_MS = 125; // one send interval plus a little network jitter
const MAX_BACKLOG_MS = 400; // fell behind (tab was hidden, network hiccup): skip ahead
const IDLE_FADE_MS = 3000;

const ARROW = 'M3 2.5 L3 21 L8.2 16.2 L11.6 23.6 L15 22 L11.7 14.8 L18.8 14.8 Z';

export class Presence {
  /**
   * @param {object} deps
   * @param {import('./table.js').Table} deps.table
   * @param {(payload: object) => void} deps.send
   * @param {() => boolean} deps.isCompact
   * @param {() => boolean} deps.isOtherOnline  nobody to show it to = don't send
   */
  constructor(deps) {
    this.deps = deps;
    this.private = false; // true while rock-paper-scissors picks are open
    this.board = deps.table.board;
    this.layer = deps.table.cursorLayer;
    this.remote = new Map(); // seat -> { el, label, queue, from, x, y, seenAt, visible }
    this.pointer = null; // latest local pointer position (0..1 of the board)
    this.pointerMoved = false;
    this.outbox = []; // samples waiting to be sent
    this.lastSent = 0;
    this.sharing = false; // whether the other side currently shows our cursor
    this.bind();
    this.frame = requestAnimationFrame(() => this.loop());
  }

  bind() {
    this.board.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.deps.isCompact() || this.private) return;
      const r = this.board.getBoundingClientRect();
      this.pointer = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      this.pointerMoved = true;
    });
    this.board.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.stopSharing();
    });
    window.addEventListener('blur', () => this.stopSharing());
    // Phones and tablets: share taps as a ripple on whatever was tapped.
    this.board.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || this.private || !this.deps.isOtherOnline()) return;
      const target = e.target.closest('[data-anchor]');
      if (target && this.board.contains(target)) this.deps.send({ t: 'tap', anchor: target.dataset.anchor });
    });
  }

  stopSharing() {
    this.pointer = null;
    this.pointerMoved = false;
    this.outbox = [];
    if (this.sharing) {
      this.sharing = false;
      this.deps.send({ t: 'cur', off: true });
    }
  }

  /** Called every frame: record where the pointer is, send a batch when due. */
  sample(now) {
    if (this.pointerMoved && this.pointer) {
      this.pointerMoved = false;
      this.outbox.push({ x: this.pointer.x, y: this.pointer.y, t: now });
    }
    if (!this.outbox.length || now - this.lastSent < SEND_EVERY_MS) return;
    if (this.private || !this.deps.isOtherOnline()) {
      this.outbox = []; // nobody to send to: save the message
      return;
    }
    const batch = downsample(this.outbox, MAX_SAMPLES);
    const t0 = batch[0].t;
    this.deps.send({ t: 'cur', p: batch.map((s) => [round4(s.x), round4(s.y), Math.round(s.t - t0)]) });
    this.outbox = [];
    this.lastSent = now;
    this.sharing = true;
  }

  /** Messages relayed from the other person. */
  onMessage(msg, view) {
    const seat = msg.s;
    if (!view || !view.seats[seat]) return;
    if (msg.t === 'cur') {
      if (msg.off) this.hideCursor(seat);
      else if (Array.isArray(msg.p)) this.queuePath(seat, msg.p, view);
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
      entry = { el, label, queue: [], from: null, x: 0, y: 0, seenAt: 0, visible: false };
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
      this.stopSharing();
      for (const seat of this.remote.keys()) this.hideCursor(seat);
    }
  }

  /** Schedule a batch of points for playback on a short fixed delay. */
  queuePath(seat, points, view) {
    if (this.deps.isCompact() || this.private || !points.length) return;
    const entry = this.cursorEl(seat, view);
    const now = performance.now();
    const W = this.board.offsetWidth;
    const H = this.board.offsetHeight;
    const span = points[points.length - 1][2];
    for (const [x, y, dt] of points) {
      // The newest point lands PLAYBACK_DELAY_MS from now; earlier ones keep their spacing.
      let at = now + PLAYBACK_DELAY_MS - (span - dt);
      const last = entry.queue.length ? entry.queue[entry.queue.length - 1] : entry.from;
      if (last && at <= last.at) at = last.at + 1;
      entry.queue.push({ x: x * W, y: y * H, at });
    }
    if (!entry.visible) {
      // Appearing: start at the first point straight away, no slide in from elsewhere.
      const first = entry.queue.shift();
      entry.from = { ...first, at: now };
      entry.x = first.x;
      entry.y = first.y;
      entry.visible = true;
      entry.el.classList.add('show');
    }
    // Way behind (hidden tab, network stall): drop the backlog and catch up.
    const tail = entry.queue[entry.queue.length - 1];
    if (tail && tail.at - now > MAX_BACKLOG_MS) {
      entry.from = { ...tail, at: now };
      entry.queue = [];
    }
    entry.seenAt = now;
  }

  hideCursor(seat) {
    const entry = this.remote.get(seat);
    if (!entry) return;
    entry.visible = false;
    entry.queue = [];
    entry.from = null;
    entry.el.classList.remove('show');
  }

  loop() {
    const now = performance.now();
    this.sample(now);
    for (const entry of this.remote.values()) {
      if (!entry.visible || !entry.from) continue;
      // Advance past points whose time has come, then interpolate to the next.
      while (entry.queue.length && entry.queue[0].at <= now) entry.from = entry.queue.shift();
      const next = entry.queue[0];
      if (next) {
        const f = Math.min(1, Math.max(0, (now - entry.from.at) / (next.at - entry.from.at)));
        entry.x = entry.from.x + (next.x - entry.from.x) * f;
        entry.y = entry.from.y + (next.y - entry.from.y) * f;
      } else {
        entry.x = entry.from.x;
        entry.y = entry.from.y;
      }
      entry.el.style.transform = `translate3d(${entry.x.toFixed(1)}px, ${entry.y.toFixed(1)}px, 0)`;
      entry.el.classList.toggle('idle', now - entry.seenAt > IDLE_FADE_MS);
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

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

/** Keep the first and last samples and an even spread in between. */
function downsample(samples, max) {
  if (samples.length <= max) return samples;
  const out = [];
  for (let i = 0; i < max; i++) out.push(samples[Math.round((i * (samples.length - 1)) / (max - 1))]);
  return out;
}
