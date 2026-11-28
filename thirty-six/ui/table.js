// The shared table: decks, piles, both seats, the card in the middle, the
// action row and all of their animations. Renders from the server's public
// view on every update; animations run when it sees a transition.

import { DECK } from '../deck.js';
import {
  canDraw, canProposeMoveOn, canProposeWrapUp, cardById, cardHasName, cardText, COLORS, isOutOfCards, moveOnTarget,
  nextDrawer, otherNameFor, perspectiveSeat, remainingInSet, setCards, SET_COUNT, STICKERS,
  timerRemaining, upcomingCard, wrapUpPlan,
} from '../rules.js';
import { CardText } from './cardface.js';
import { animate, clear, h, icon, seeded, setText, show, toggle, wait } from './dom.js';
import { sfx } from './sound.js';

const STICKER_BUTTON_FACE = '✨';
const NUDGE_DELAY_MS = 1500; // let the flip and the name animation land first
const NUDGE_SHOW_MS = 9000;

export const BOARD_W = 1600;
export const BOARD_H = 1000;
const ROMAN = ['I', 'II', 'III'];

export function colorHex(id) {
  const c = COLORS.find((x) => x.id === id);
  return c ? c.hex : '#888';
}

export function initial(name) {
  const first = Array.from(name || '?')[0] || '?';
  return first.toLocaleUpperCase();
}

export function setLabel(set) {
  return set === 'finale' ? DECK.finale.label : DECK.sets[set].label;
}

/** Where each person's sticker sits on a card: same on every screen. */
export function stickerPlacement(cardId, seat) {
  const r = seeded(`${cardId}:${seat}`);
  const side = seat % 2 === 0 ? -1 : 1;
  return {
    left: side < 0 ? -5 + r() * 12 : 81 + r() * 12, // % of card width
    top: -9 + r() * 34, // % of card height
    rotate: (r() - 0.5) * 40,
  };
}

export function formatClock(ms) {
  const over = ms < 0;
  const total = Math.round(Math.abs(ms) / 1000);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${over ? '+' : ''}${m}:${s}`;
}

export class Table {
  /**
   * @param {object} deps
   * @param {(action: object) => void} deps.act
   * @param {() => number} deps.now  server-clock now
   * @param {() => void} deps.openHistory
   * @param {(anchorEl: Element) => void} deps.openSettings
   * @param {() => void} deps.toggleMute
   * @param {() => boolean} deps.isMuted
   * @param {(on: boolean) => void} deps.sendHover
   * @param {() => void} deps.copyLink
   */
  constructor(deps) {
    this.deps = deps;
    this.view = null;
    this.you = null;
    this.online = [];
    this.card = null; // { id, el, text: CardText, set }
    this.flying = new Set();
    this.actionHandlers = new Map();
    this.actionsSig = '';
    this.primaryKey = null;
    this.chimed = new Set();
    this.lastRemaining = new Map();
    this.peekSeat = null;
    this.holding = false;
    this.build();
    this.tickTimer = setInterval(() => this.tick(), 250);
  }

  // ─── DOM construction ─────────────────────────────────────────────────────

  build() {
    this.codeChip = h('button', { class: 'chip code-chip', dataset: { anchor: 'code' }, on: { click: () => this.deps.copyLink() } },
      h('span', { class: 'code-label', text: 'Room' }), h('span', { class: 'code-value' }), icon('link', 16));
    this.muteBtn = h('button', { class: 'tool', attrs: { 'aria-label': 'Sound on or off' }, on: { click: () => { this.deps.toggleMute(); this.renderMute(); } } });
    this.historyBtn = h('button', { class: 'tool', dataset: { anchor: 'history' }, attrs: { 'aria-label': 'Card history' }, on: { click: () => this.deps.openHistory() } }, icon('history'));
    this.settingsBtn = h('button', { class: 'tool', dataset: { anchor: 'settings' }, attrs: { 'aria-label': 'Settings' }, on: { click: () => this.deps.openSettings(this.settingsBtn) } }, icon('settings'));

    this.topbar = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'wordmark', text: DECK.title }), this.codeChip),
      h('div', { class: 'tools' }, this.historyBtn, this.muteBtn, this.settingsBtn));

    this.decks = h('div', { class: 'decks' });
    this.deckGroups = [];
    for (let i = 0; i < SET_COUNT; i++) this.deckGroups.push(this.buildDeckGroup(i));
    this.deckGroups.push(this.buildDeckGroup('finale'));
    this.decks.append(...this.deckGroups.map((g) => g.root));

    this.seats = [0, 1].map((i) => this.buildSeat(i));

    this.bannerText = h('span', { class: 'banner-text' });
    this.banner = h('div', { class: 'banner', attrs: { role: 'status', 'aria-live': 'polite' } }, this.bannerText);

    this.slot = h('div', { class: 'slot', dataset: { anchor: 'card' } });
    this.panel = h('div', { class: 'slot-panel' });
    this.slot.append(this.panel);

    const openPicker = (e) => { e.stopPropagation(); this.hideNudge(); this.toggleStickerPicker(); };
    // Shows your sticker on this card once you've picked one.
    this.stickerFace = h('span', { class: 'emoji sticker-btn-face', attrs: { 'aria-hidden': 'true' }, text: STICKER_BUTTON_FACE });
    this.stickerBtn = h('button', { class: 'btn secondary sticker-btn', dataset: { anchor: 'sticker' }, attrs: { 'aria-haspopup': 'dialog' }, on: { click: openPicker } },
      this.stickerFace, h('span', { text: 'Sticker' }));
    // A one-off hint the first time a card is flipped (see maybeNudge).
    this.nudge = h('div', { class: 'sticker-nudge', hidden: true, attrs: { role: 'status' }, on: { click: openPicker } },
      h('strong', { text: 'Stick an emoji on cards worth remembering' }),
      h('span', { text: "You'll see them on the table at the end." }));
    this.stickerWrap = h('span', { class: 'sticker-wrap' }, this.stickerBtn, this.nudge);
    this.nudgeTimer = null;
    this.nudgePending = false;
    this.nudgeDone = false;
    this.sharedTimer = this.buildTimer('shared');
    this.actionButtons = h('div', { class: 'action-buttons' });
    this.undoBtn = h('button', { class: 'undo', dataset: { anchor: 'undo' }, on: { click: () => this.deps.act({ type: 'undo' }) } }, icon('undo', 16), h('span', { class: 'undo-label' }));
    this.actions = h('div', { class: 'actions' }, this.stickerWrap, this.sharedTimer.root, this.actionButtons, this.undoBtn);

    this.picker = this.buildStickerPicker();

    this.footnote = h('div', { class: 'footnote' });

    this.cursorLayer = h('div', { class: 'cursor-layer', attrs: { 'aria-hidden': 'true' } });

    this.board = h('div', { class: 'board' },
      this.topbar, this.decks, this.seats[0].root, this.seats[1].root, this.banner, this.slot,
      this.actions, this.picker, this.footnote, this.cursorLayer);

    document.addEventListener('click', (e) => {
      if (!this.picker.hidden && !this.picker.contains(e.target)) this.closeStickerPicker();
      if (!this.nudge.hidden && !this.stickerWrap.contains(e.target)) this.hideNudge(); // a tap anywhere else dismisses it
    });
    this.renderMute();
  }

  buildDeckGroup(set) {
    const isFinale = set === 'finale';
    const setClass = isFinale ? 'set-finale' : `set-${set}`;
    const layers = [0, 1, 2, 3].map((i) => h('span', { class: `deck-layer layer-${i}` }));
    const emblem = h('span', { class: 'deck-emblem', text: isFinale ? '☾' : ROMAN[set] });
    const lock = h('span', { class: 'deck-lock' }, icon('lock', 18));
    const deck = h('button', {
      class: `deck ${setClass}`,
      dataset: { anchor: `deck-${isFinale ? 'f' : set}` },
      attrs: { 'aria-label': `${setLabel(set)} deck` },
      on: {
        click: () => this.onDeckClick(set),
        pointerenter: () => this.onDeckHover(set, true),
        pointerleave: () => this.onDeckHover(set, false),
      },
    }, ...layers, emblem, lock);
    const pile = h('div', { class: `pile ${setClass}`, dataset: { anchor: `pile-${isFinale ? 'f' : set}` } });
    const name = h('span', { class: 'deck-name', text: setLabel(set) });
    const count = h('span', { class: 'deck-count' });
    const root = h('div', { class: `deck-group ${setClass}` },
      h('div', { class: 'deck-pair' }, deck, pile),
      h('div', { class: 'deck-label' }, name, count));
    return { set, root, deck, pile, layers, count, pileKey: '' };
  }

  buildSeat(i) {
    const avatar = h('div', { class: 'avatar' }, h('span', { class: 'avatar-initial' }), h('span', { class: 'online-dot' }));
    const name = h('div', { class: 'seat-name' });
    const youTag = h('span', { class: 'you-tag', text: 'you' });
    const chip = h('div', { class: 'seat-chip' });
    const timer = this.buildTimer(i);
    const root = h('div', { class: `seat seat-${i}`, dataset: { anchor: `seat-${i}` } },
      avatar, h('div', { class: 'seat-name-row' }, name, youTag), chip, timer.root);
    return { root, avatar, name, youTag, chip, timer };
  }

  buildTimer(key) {
    const R = 26;
    const C = 2 * Math.PI * R;
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('viewBox', '0 0 64 64');
    ring.setAttribute('class', 'timer-ring');
    ring.innerHTML = `<circle class="track" cx="32" cy="32" r="${R}"/><circle class="progress" cx="32" cy="32" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="0" transform="rotate(-90 32 32)"/>`;
    const time = h('span', { class: 'timer-time', text: '4:00' });
    const button = h('button', { class: 'timer-btn', on: { click: () => this.deps.act({ type: 'timer', target: key }) } });
    const note = h('span', { class: 'timer-note' });
    const root = h('div', { class: `timer timer-${key}`, hidden: true },
      h('div', { class: 'timer-dial' }, ring, time), h('div', { class: 'timer-side' }, button, note));
    return { key, root, ring, progress: ring.querySelector('.progress'), C, time, button, note };
  }

  buildStickerPicker() {
    const grid = h('div', { class: 'picker-grid' }, STICKERS.map((emoji) => h('button', {
      class: 'picker-item emoji',
      text: emoji,
      attrs: { 'aria-label': `Sticker ${emoji}` },
      on: { click: () => { this.deps.act({ type: 'sticker', emoji }); this.closeStickerPicker(); this.hideNudge(); } },
    })));
    this.pickerRemove = h('button', { class: 'btn quiet picker-remove', text: 'Remove mine', on: { click: () => { this.deps.act({ type: 'sticker', emoji: null }); this.closeStickerPicker(); } } });
    return h('div', { class: 'picker', hidden: true, attrs: { role: 'dialog', 'aria-label': 'Stickers' } },
      h('div', { class: 'picker-title', text: 'Stick one on this card' }), grid, this.pickerRemove);
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  update(view, you, online, { initial: first = false } = {}) {
    const prev = this.view;
    this.view = view;
    this.you = you;
    this.online = online;
    this.board.dataset.phase = view.phase;

    setText(this.codeChip.querySelector('.code-value'), view.code);
    this.renderSeats();
    this.renderDecks();
    this.renderPiles();
    this.renderCard(prev, first);
    this.renderBanner();
    this.renderActions();
    this.renderFootnote();
    this.maybeNudge();
    this.tick();
    if (this.picker && !this.picker.hidden && !(view.current && view.current.flipped)) this.closeStickerPicker();
  }

  /** Keep the rock-paper-scissors look while its reveal animation finishes. */
  setHold(on) {
    this.holding = on;
  }

  name(seat) {
    const s = this.view.seats[seat];
    return s ? s.name : 'Someone';
  }

  other() {
    return this.you === 0 ? 1 : 0;
  }

  // ─── Seats ────────────────────────────────────────────────────────────────

  renderSeats() {
    const v = this.view;
    const cur = v.current;
    this.seats.forEach((seatEl, i) => {
      const seat = v.seats[i];
      toggle(seatEl.root, 'empty', !seat);
      toggle(seatEl.root, 'mine', i === this.you);
      show(seatEl.youTag, i === this.you);
      if (!seat) {
        setText(seatEl.name, 'Waiting...');
        setText(seatEl.avatar.querySelector('.avatar-initial'), '?');
        seatEl.root.style.removeProperty('--pc');
        setText(seatEl.chip, 'share the link');
        seatEl.chip.className = 'seat-chip';
        show(seatEl.timer.root, false);
        toggle(seatEl.root, 'spot', false);
        toggle(seatEl.root, 'lit', false);
        return;
      }
      seatEl.root.style.setProperty('--pc', colorHex(seat.color));
      setText(seatEl.name, seat.name);
      setText(seatEl.avatar.querySelector('.avatar-initial'), initial(seat.name));
      const isOnline = Boolean(this.online[i]);
      toggle(seatEl.root, 'offline', !isOnline);

      let chip = '';
      let chipClass = '';
      let spot = false;
      let lit = false;
      if (!isOnline) {
        chip = 'reconnecting...';
        chipClass = 'offline';
      } else if (v.phase === 'lobby') {
        chip = 'here';
      } else if (v.phase === 'rps' || this.holding) {
        chip = this.holding ? 'picked ✓' : v.rps.picks[i] ? 'picked ✓' : 'picking...';
      } else if (v.phase === 'play') {
        if (cur && cur.flipped && !cur.resolved) {
          const st = cur.status[i];
          chip = { answering: 'answering', answered: 'answered ✓', passed: 'passed', waiting: 'up next' }[st] || '';
          chipClass = st;
          spot = st === 'answering';
        } else if (cur && !cur.flipped) {
          if (cur.drawer === i) { chip = 'drawing'; lit = true; chipClass = 'drawing'; }
        } else if (nextDrawer(v) === i && upcomingCard(v)) {
          chip = 'draws next';
          chipClass = 'drawing';
          lit = true;
        } else if (cur && cur.resolved) {
          chip = { answered: 'answered ✓', passed: 'passed' }[cur.status[i]] || '';
          chipClass = cur.status[i] || '';
        }
      } else if (v.phase === 'done') {
        chip = '';
      }
      // Re-add a spotlit class so its pulse restarts each time the turn passes.
      seatEl.chip.className = `seat-chip ${chipClass}`;
      setText(seatEl.chip, chip);
      toggle(seatEl.root, 'spot', spot);
      toggle(seatEl.root, 'lit', lit);
      this.renderSeatTimer(seatEl.timer, i);
    });
  }

  renderSeatTimer(timerEl, seat) {
    const cur = this.view.current;
    const t = cur && cur.flipped && cur.timers && cur.timers[seat];
    show(timerEl.root, Boolean(t));
    if (!t) return;
    const status = cur.status[seat];
    const running = t.at !== null;
    let label = '';
    let note = '';
    if (running) label = 'Pause';
    else if (status === 'answering' && t.acc === 0) {
      if (seat === this.you) label = 'Start my timer';
      else note = `${this.name(seat)} starts it`;
    } else if (status === 'answering') label = 'Resume';
    else if (status === 'waiting') note = 'ready';
    else if (status === 'passed') note = 'passed';
    else if (status === 'answered') note = 'done';
    this.setTimerButton(timerEl, label);
    setText(timerEl.note, note);
    toggle(timerEl.root, 'running', running);
  }

  setTimerButton(timerEl, label) {
    show(timerEl.button, Boolean(label));
    if (!label) return;
    const iconName = label === 'Pause' ? 'pause' : 'play';
    if (timerEl.button.dataset.label !== label) {
      timerEl.button.dataset.label = label;
      timerEl.button.replaceChildren(icon(iconName, 14), h('span', { text: label }));
    }
  }

  // ─── Decks and piles ──────────────────────────────────────────────────────

  renderDecks() {
    const v = this.view;
    const upcoming = v.phase === 'play' ? upcomingCard(v) : null;
    const myDraw = this.you !== null && canDraw(v, this.you);
    for (const g of this.deckGroups) {
      const isFinale = g.set === 'finale';
      if (isFinale) show(g.root, Boolean(v.settings.finale || v.finaleDrawn));
      const total = isFinale ? 1 : setCards(v, g.set).length;
      const left = isFinale ? (v.finaleDrawn ? 0 : 1) : remainingInSet(v, g.set);
      const skipped = isFinale ? 0 : v.sets[g.set].skipped.length;
      const wrapped = (v.wrapped || []).filter((w) => w.set === g.set).length;
      const isUpcoming = Boolean(upcoming) && upcoming.setIdx === g.set;
      const opened = isFinale ? v.finaleDrawn || isUpcoming : g.set <= v.setIdx;

      g.layers.forEach((layer, i) => show(layer, i < Math.min(left, 4)));
      toggle(g.deck, 'empty', left === 0);
      toggle(g.deck, 'up-next', isUpcoming && v.phase === 'play');
      toggle(g.deck, 'can-draw', isUpcoming && myDraw);
      toggle(g.deck, 'locked', !opened && left > 0 && v.phase === 'play');
      toggle(g.deck, 'peek', isUpcoming && this.peekSeat !== null);
      g.deck.disabled = !(isUpcoming && myDraw);
      let countText;
      if (isFinale) countText = v.finaleDrawn ? 'played' : 'last';
      else if (left === 0 && wrapped > 0) countText = `${wrapped} passed`;
      else if (left === 0 && skipped > 0) countText = `${skipped} skipped`;
      else if (left === 0) countText = 'done';
      else if (left === total) countText = `${total} cards`;
      else countText = `${left} left`;
      setText(g.count, countText);
    }
  }

  onDeckClick(set) {
    const v = this.view;
    if (!v || this.you === null) return;
    const up = upcomingCard(v);
    if (up && up.setIdx === set && canDraw(v, this.you)) this.deps.act({ type: 'draw' });
  }

  onDeckHover(set, on) {
    const v = this.view;
    if (!v || this.you === null) return;
    const up = upcomingCard(v);
    if (on && !(up && up.setIdx === set && canDraw(v, this.you))) return;
    this.deps.sendHover(on);
  }

  /** The other person is hovering the deck (about to draw). */
  setPeek(seat, on) {
    this.peekSeat = on ? seat : null;
    if (this.view) this.renderDecks();
  }

  renderPiles() {
    const v = this.view;
    for (const g of this.deckGroups) {
      const cards = v.played.filter((p) => p.set === g.set && !this.flying.has(p.cardId));
      const top = cards.slice(-3);
      const key = top.map((p) => p.cardId + JSON.stringify(p.stickers) + JSON.stringify(p.status)).join('|');
      if (key === g.pileKey) continue;
      g.pileKey = key;
      clear(g.pile);
      toggle(g.pile, 'has-cards', top.length > 0);
      top.forEach((p, i) => g.pile.append(this.miniCard(p, i, top.length)));
    }
  }

  miniCard(played, i, n) {
    const card = cardById(played.cardId);
    const r = seeded(`pile:${played.cardId}`);
    const allPassed = Object.values(played.status).every((s) => s === 'passed');
    const el = h('div', { class: `mini set-${played.set === 'finale' ? 'finale' : played.set}${allPassed ? ' passed' : ''}` },
      h('span', { class: 'mini-num', text: card.n ?? '☾' }),
      h('span', { class: 'mini-text', text: cardText(card) }));
    el.style.transform = `translate(${(r() - 0.5) * 10}px, ${(r() - 0.5) * 8}px) rotate(${(r() - 0.5) * (i === n - 1 ? 6 : 14)}deg)`;
    const stickers = Object.entries(played.stickers || {});
    for (const [seat, emoji] of stickers) {
      const pos = stickerPlacement(played.cardId, Number(seat));
      el.append(h('span', { class: 'mini-sticker emoji', text: emoji, style: { left: `${pos.left}%`, top: `${pos.top}%`, transform: `rotate(${pos.rotate}deg)` } }));
    }
    return el;
  }

  // ─── The card in the middle ───────────────────────────────────────────────

  makeCard(cur) {
    const card = cardById(cur.cardId);
    const setClass = cur.set === 'finale' ? 'set-finale' : `set-${cur.set}`;
    const text = new CardText();
    const metaNum = h('span', { class: 'num', text: card.n ?? '☾' });
    const metaSet = h('span', { class: 'setname', text: setLabel(cur.set) });
    const tags = h('div', { class: 'card-tags' });
    if (cur.mode === 'together') tags.append(h('span', { class: 'tag', text: 'Together' }));
    if (card.timer) tags.append(h('span', { class: 'tag', text: card.timer.type === 'each' ? '4 minutes each' : '4 minutes' }));
    const stickers = h('div', { class: 'stickers' });
    const front = h('div', { class: 'face front' }, h('div', { class: 'meta' }, metaNum, metaSet), text.el, tags);
    const back = h('div', { class: 'face back' }, h('span', { class: 'back-emblem', text: cur.set === 'finale' ? '☾' : ROMAN[cur.set] }));
    const inner = h('div', { class: 'pcard-inner' }, back, front);
    const el = h('div', { class: `pcard ${setClass}`, dataset: { card: cur.cardId } }, inner, stickers);
    return { id: cur.cardId, set: cur.set, el, text, stickers, stickerKey: '' };
  }

  renderCard(prev, first) {
    const v = this.view;
    const cur = v.phase === 'play' ? v.current : null;
    const showPanel = v.phase !== 'play';
    show(this.panel, showPanel);

    if (cur && (!this.card || this.card.id !== cur.cardId)) {
      if (this.card) this.fileCard(this.card, first);
      this.card = this.makeCard(cur);
      this.slot.append(this.card.el);
      this.updateCardContent(cur, false);
      if (!first) this.flyFromDeck(this.card);
    } else if (!cur && this.card) {
      this.fileCard(this.card, first);
      this.card = null;
    }
    if (!this.card) return;

    const wasFlipped = this.card.el.classList.contains('flipped');
    if (cur.flipped && !wasFlipped) {
      if (first) this.card.el.classList.add('flipped', 'no-anim');
      else {
        this.card.el.classList.remove('no-anim');
        // Let the draw animation land before flipping if both arrive together.
        requestAnimationFrame(() => this.card && this.card.el.classList.add('flipped'));
        sfx.flip();
      }
    } else if (!cur.flipped && wasFlipped) {
      this.card.el.classList.remove('flipped');
    }
    this.updateCardContent(cur, !first);
  }

  updateCardContent(cur, allowAnim) {
    const card = cardById(cur.cardId);
    const perspective = perspectiveSeat(this.view);
    const name = cardHasName(card) ? otherNameFor(this.view, perspective) : null;
    this.card.text.set(card, name, { animate: allowAnim && cur.flipped });

    const active = cur.flipped && !cur.resolved ? cur.active : null;
    const hasActive = active !== null && Boolean(this.view.seats[active]);
    if (hasActive) this.card.el.style.setProperty('--ac', colorHex(this.view.seats[active].color));
    else this.card.el.style.removeProperty('--ac');
    toggle(this.card.el, 'has-ac', hasActive);
    toggle(this.card.el, 'resolved', cur.resolved);
    toggle(this.card.el, 'together-live', cur.mode === 'together' && cur.flipped && !cur.resolved);

    const key = JSON.stringify(cur.stickers);
    if (key !== this.card.stickerKey) {
      const before = this.card.stickerKey ? JSON.parse(this.card.stickerKey) : {};
      this.card.stickerKey = key;
      clear(this.card.stickers);
      for (const [seat, emoji] of Object.entries(cur.stickers)) {
        const pos = stickerPlacement(cur.cardId, Number(seat));
        const st = h('span', { class: 'sticker', dataset: { seat } }, h('span', { class: 'emoji', text: emoji }));
        st.style.left = `${pos.left}%`;
        st.style.top = `${pos.top}%`;
        st.style.setProperty('--r', `${pos.rotate}deg`);
        this.card.stickers.append(st);
        if (allowAnim && before[seat] !== emoji) {
          sfx.sticker();
          animate(st, [
            { transform: `rotate(${pos.rotate}deg) scale(0.2)`, opacity: 0 },
            { transform: `rotate(${pos.rotate - 8}deg) scale(1.18)`, opacity: 1, offset: 0.6 },
            { transform: `rotate(${pos.rotate}deg) scale(1)`, opacity: 1 },
          ], { duration: 420, easing: 'cubic-bezier(.3,1.4,.5,1)' });
        }
      }
    }
  }

  /** Board-unit rectangle of an element (the board may be scaled to fit). */
  rect(el) {
    const b = this.board.getBoundingClientRect();
    const scale = b.width / this.board.offsetWidth || 1;
    const r = el.getBoundingClientRect();
    return { x: (r.left - b.left) / scale, y: (r.top - b.top) / scale, w: r.width / scale, h: r.height / scale };
  }

  deckFor(set) {
    return this.deckGroups.find((g) => g.set === set);
  }

  flyFromDeck(card) {
    const g = this.deckFor(card.set);
    if (!g) return;
    sfx.draw();
    const from = this.rect(g.deck);
    const to = this.rect(this.slot);
    const sx = from.w / to.w;
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    animate(card.el, [
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}) rotate(0deg)`, opacity: 0.6 },
      { transform: `translate(${dx * 0.35}px, ${dy * 0.35 - 30}px) scale(${0.5 + sx / 2}) rotate(-3deg)`, opacity: 1, offset: 0.55 },
      { transform: 'none', opacity: 1 },
    ], { duration: 620, easing: 'cubic-bezier(.2,.75,.25,1)' });
  }

  /** Slide a finished card from the middle onto its set's pile. */
  fileCard(card, instant) {
    const el = card.el;
    const g = this.deckFor(card.set);
    const from = this.rect(el);
    const to = g ? this.rect(g.pile) : null;
    // Nothing to animate when the table is hidden (end screen) or not laid out yet.
    if (instant || !g || this.view.phase === 'done' || !from.w || !to.w) {
      el.remove();
      return;
    }
    if (!this.view.played.some((p) => p.cardId === card.id)) {
      // Drawn but never read, then the game was wrapped up: it isn't on any pile.
      animate(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-16px) scale(0.96)' }],
        { duration: 360, easing: 'ease-in', fill: 'forwards' }).then(() => el.remove());
      return;
    }
    this.flying.add(card.id);
    // Take it out of the slot so the next card can land while this one flies.
    el.classList.add('filing');
    el.style.left = `${from.x}px`;
    el.style.top = `${from.y}px`;
    el.style.width = `${from.w}px`;
    el.style.height = `${from.h}px`;
    this.board.append(el);
    sfx.file();
    const sx = to.w / from.w;
    animate(el, [
      { transform: 'none' },
      { transform: `translate(${to.x - from.x}px, ${to.y - from.y}px) scale(${sx}) rotate(${(Math.random() - 0.5) * 10}deg)` },
    ], { duration: 520, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }).then(async () => {
      this.flying.delete(card.id);
      this.renderPiles();
      await wait(16);
      el.remove();
    });
  }

  // ─── Banner ───────────────────────────────────────────────────────────────

  renderBanner() {
    const v = this.view;
    const you = this.you;
    const cur = v.current;
    let text = '';
    let who = null;
    if (v.phase === 'lobby') text = 'Waiting for someone to join';
    else if (v.phase === 'rps' || this.holding) text = 'Rock, paper, scissors. Winner draws first';
    else if (v.phase === 'done') text = '';
    else if (v.proposal) {
      const mine = v.proposal.by === you;
      if (v.proposal.kind === 'wrapUp') text = mine ? 'Asked to wrap up' : `${this.name(v.proposal.by)} wants to wrap up`;
      else {
        const target = moveOnLabel(v);
        text = mine ? `Asked to move on to ${target}` : `${this.name(v.proposal.by)} wants to move on to ${target}`;
      }
      who = v.proposal.by;
    } else if (!cur || cur.resolved) {
      if (isOutOfCards(v)) text = 'That was the last card';
      else {
        const d = nextDrawer(v);
        who = d;
        text = d === you ? 'Your turn to draw' : `${this.name(d)}'s turn to draw`;
      }
    } else if (!cur.flipped) {
      who = cur.drawer;
      text = cur.drawer === you ? "Flip it over when you're ready" : `${this.name(cur.drawer)} drew a card`;
    } else if (cur.mode === 'together') {
      who = cur.drawer;
      text = cur.set === 'finale' ? 'Together' : `Answer together, taking turns. ${cur.drawer === you ? 'You start' : `${this.name(cur.drawer)} starts`}.`;
    } else {
      who = cur.active;
      const first = cur.active === cur.drawer; // the drawer reads the card out, then answers
      if (cur.active === you) text = first ? 'Read it out, then answer' : 'Your turn to answer';
      else text = first ? `${this.name(cur.active)} is reading it out and answering` : `${this.name(cur.active)} is answering`;
    }
    setText(this.bannerText, text);
    show(this.banner, Boolean(text));
    if (who !== null && who !== undefined && v.seats[who]) this.banner.style.setProperty('--pc', colorHex(v.seats[who].color));
    else this.banner.style.removeProperty('--pc');
  }

  // ─── Actions ──────────────────────────────────────────────────────────────

  renderActions() {
    const v = this.view;
    const you = this.you;
    const cur = v.current;
    const list = [];
    const act = (a) => () => this.deps.act(a);

    if (v.phase === 'play' && !v.proposal && you !== null) {
      if (canDraw(v, you)) list.push({ key: 'draw', label: 'Draw a card', kind: 'primary', run: act({ type: 'draw' }) });
      if (isOutOfCards(v)) list.push({ key: 'finish', label: 'See our table', kind: 'primary', run: act({ type: 'finish' }) });

      if (cur && !cur.flipped && cur.drawer === you) list.push({ key: 'flip', label: 'Flip card', kind: 'primary', run: act({ type: 'flip' }) });

      if (cur && cur.flipped && !cur.resolved) {
        const mine = cur.status[you];
        const other = this.other();
        const otherName = this.name(other);
        if (cur.mode === 'together') {
          const label = mine === 'answering' ? "We're done" : `${otherName}'s done`;
          list.push({ key: 'done-together', label, kind: 'primary', run: act({ type: 'done', target: 'together' }) });
          if (mine === 'answering') list.push({ key: 'pass-self', label: 'Sit this one out', kind: 'quiet', run: act({ type: 'pass', target: you }) });
        } else if (cur.active === you) {
          list.push({ key: `done-${you}`, label: "I'm done", kind: 'primary', run: act({ type: 'done', target: you }) });
          list.push({ key: 'pass-self', label: 'Pass', kind: 'secondary', run: act({ type: 'pass', target: you }) });
        } else if (cur.active !== null) {
          list.push({ key: `done-${cur.active}`, label: `${otherName}'s done`, kind: 'secondary', run: act({ type: 'done', target: cur.active }) });
          list.push({ key: 'letoff', label: `Let ${otherName} skip`, kind: 'quiet', run: act({ type: 'pass', target: cur.active }) });
          if (mine === 'waiting') list.push({ key: 'pass-waiting', label: 'Pass on mine', kind: 'quiet', run: act({ type: 'pass', target: you }) });
        }
      }
    }
    this.setActions(list);

    const canSticker = v.phase === 'play' && cur && cur.flipped && you !== null;
    show(this.stickerWrap, Boolean(canSticker));
    const mine = canSticker && cur.stickers ? cur.stickers[you] : null;
    setText(this.stickerFace, mine || STICKER_BUTTON_FACE);
    this.stickerBtn.setAttribute('aria-label', mine ? `Your sticker: ${mine}. Change it` : 'Add a sticker');
    this.pickerRemove.hidden = !(cur && cur.stickers && cur.stickers[you]);

    const undoCount = v.phase === 'play' && cur ? cur.undoCount : 0;
    show(this.undoBtn, undoCount > 0);
    if (undoCount > 0) setText(this.undoBtn.querySelector('.undo-label'), `Undo: ${this.undoText(cur.undoLabel)}`);

    const shared = v.phase === 'play' && cur && cur.flipped && cur.timers && cur.timers.shared;
    show(this.sharedTimer.root, Boolean(shared));
    if (shared) {
      const t = cur.timers.shared;
      const label = t.at !== null ? 'Pause' : cur.resolved ? '' : t.acc === 0 ? 'Start' : 'Resume';
      this.setTimerButton(this.sharedTimer, label);
      toggle(this.sharedTimer.root, 'running', t.at !== null);
    }
  }

  undoText(label) {
    if (!label) return '';
    if (label.seat === 'together') return 'finished together';
    const n = this.name(label.seat);
    if (label.type === 'done') return `${n} finished`;
    return `${n} passed`;
  }

  setActions(list) {
    this.actionHandlers = new Map(list.map((a) => [a.key, a.run]));
    this.primaryKey = (list.find((a) => a.kind === 'primary') || {}).key || null;
    const sig = list.map((a) => `${a.key}:${a.label}:${a.kind}`).join('|');
    if (sig === this.actionsSig) return;
    this.actionsSig = sig;
    clear(this.actionButtons);
    for (const a of list) {
      const btn = h('button', {
        class: `btn ${a.kind}`,
        dataset: { anchor: `act-${a.key}`.slice(0, 32) },
        on: { click: () => { const fn = this.actionHandlers.get(a.key); if (fn) fn(); } },
      }, a.label);
      this.actionButtons.append(btn);
    }
  }

  /** Space bar: the obvious next step for you, if there is one. */
  runPrimary() {
    const fn = this.primaryKey && this.actionHandlers.get(this.primaryKey);
    if (fn) { fn(); return true; }
    return false;
  }

  // ─── Footnote: move on, wrap up, proposals ────────────────────────────────

  renderFootnote() {
    const v = this.view;
    const you = this.you;
    const playing = v.phase === 'play';
    const plan = playing ? wrapUpPlan(v) : null;
    const key = JSON.stringify([v.phase, v.proposal, you, playing && canProposeMoveOn(v), moveOnTarget(v), plan, v.seats.map((s) => s.name)]);
    if (key === this.footKey) return;
    this.footKey = key;
    clear(this.footnote);
    if (!playing) return;
    const target = moveOnLabel(v);
    const p = v.proposal;
    if (p && (p.kind === 'moveOn' || p.kind === 'wrapUp')) {
      if (p.by === you) {
        this.footnote.append(h('span', { class: 'foot-text', text: `Waiting for ${this.name(this.other())} to agree...` }),
          h('button', { class: 'link', text: 'Cancel', on: { click: () => this.deps.act({ type: 'cancel' }) } }));
      } else {
        const wrap = p.kind === 'wrapUp';
        this.footnote.append(h('div', { class: 'prompt' },
          h('span', { text: wrap ? wrapUpQuestion(plan) : `Move on to ${target}?` }),
          h('button', { class: 'btn primary small', text: wrap ? 'Wrap up' : 'Move on', on: { click: () => this.deps.act({ type: 'respond', accept: true }) } }),
          h('button', { class: 'btn quiet small', text: 'Not yet', on: { click: () => this.deps.act({ type: 'respond', accept: false }) } })));
      }
      return;
    }
    const links = [];
    if (canProposeMoveOn(v)) {
      const left = remainingInSet(v, v.setIdx);
      links.push(h('button', {
        class: 'link',
        dataset: { anchor: 'move-on' },
        text: moveOnTarget(v) === 'finale' ? `Skip to the ending (${left} left in ${setLabel(v.setIdx)})` : `Move on to ${target}`,
        on: { click: () => this.deps.act({ type: 'propose', kind: 'moveOn' }) },
      }));
    }
    if (you !== null && canProposeWrapUp(v)) {
      links.push(h('button', {
        class: 'link',
        dataset: { anchor: 'wrap-up' },
        text: 'Wrap up',
        attrs: { title: 'End the game now and see your table' },
        on: { click: () => this.deps.act({ type: 'propose', kind: 'wrapUp' }) },
      }));
    }
    links.forEach((el, i) => {
      if (i > 0) this.footnote.append(h('span', { class: 'foot-sep', attrs: { 'aria-hidden': 'true' }, text: '·' }));
      this.footnote.append(el);
    });
  }

  // ─── Timers ───────────────────────────────────────────────────────────────

  tick() {
    const v = this.view;
    if (!v || v.phase !== 'play' || !v.current || !v.current.timers) return;
    const now = this.deps.now();
    const timers = v.current.timers;
    for (const [key, t] of Object.entries(timers)) {
      const el = key === 'shared' ? this.sharedTimer : this.seats[Number(key)].timer;
      const remaining = timerRemaining(t, now);
      setText(el.time, formatClock(remaining));
      toggle(el.root, 'over', remaining < 0);
      const frac = Math.max(0, Math.min(1, remaining / t.ms));
      el.progress.setAttribute('stroke-dashoffset', String(el.C * (1 - frac)));
      const id = `${v.current.cardId}:${key}`;
      const before = this.lastRemaining.get(id);
      if (t.at !== null && before !== undefined && before > 0 && remaining <= 0 && !this.chimed.has(id)) {
        this.chimed.add(id);
        sfx.chime();
      }
      this.lastRemaining.set(id, remaining);
    }
  }

  // ─── Stickers ─────────────────────────────────────────────────────────────

  toggleStickerPicker() {
    if (this.picker.hidden) {
      const cur = this.view && this.view.current;
      for (const btn of this.picker.querySelectorAll('.picker-item')) {
        toggle(btn, 'selected', Boolean(cur && cur.stickers[this.you] === btn.textContent));
      }
      this.picker.hidden = false;
    } else this.closeStickerPicker();
  }

  closeStickerPicker() {
    this.picker.hidden = true;
  }

  /**
   * Point out the sticker button once: on the first card flipped in a room,
   * for anyone who has never stuck one on. It waits a moment so the flip
   * lands first, then fades after a few seconds or as soon as it's used.
   */
  maybeNudge() {
    const v = this.view;
    const cur = v.current;
    const live = v.phase === 'play' && cur && cur.flipped && !cur.resolved && this.you !== null && !this.holding;
    if (!live || (cur.stickers && cur.stickers[this.you])) {
      this.hideNudge();
      return;
    }
    const nudge = this.deps.stickerNudge;
    if (this.nudgeDone || this.nudgePending || !nudge || !nudge.due(v.code)) return;
    this.nudgePending = true;
    this.nudgeTimer = setTimeout(() => this.showNudge(), NUDGE_DELAY_MS);
  }

  showNudge() {
    this.nudgePending = false;
    if (this.stickerWrap.hidden || !this.picker.hidden) return;
    this.nudgeDone = true;
    this.deps.stickerNudge.shown(this.view.code);
    this.nudge.hidden = false;
    this.placeNudge();
    animate(this.nudge, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
    animate(this.stickerBtn, [
      { transform: 'none' },
      { transform: 'rotate(-7deg) scale(1.08)', offset: 0.2 },
      { transform: 'rotate(6deg) scale(1.08)', offset: 0.45 },
      { transform: 'rotate(-3deg) scale(1.04)', offset: 0.7 },
      { transform: 'none' },
    ], { duration: 800, delay: 200, easing: 'ease-in-out' });
    this.nudgeTimer = setTimeout(() => this.hideNudge(), NUDGE_SHOW_MS);
  }

  /** On phones the hint sits above the button: keep it on screen, arrow still on the button. */
  placeNudge() {
    const n = this.nudge;
    n.style.removeProperty('--nudge-shift');
    n.style.removeProperty('--arrow-x');
    if (!this.board.closest('.stage.compact')) return;
    const vw = document.documentElement.clientWidth;
    const r = n.getBoundingClientRect();
    const b = this.stickerBtn.getBoundingClientRect();
    let shift = 0;
    if (r.right > vw - 12) shift = vw - 12 - r.right;
    if (r.left + shift < 12) shift = 12 - r.left;
    n.style.setProperty('--nudge-shift', `${Math.round(shift)}px`);
    n.style.setProperty('--arrow-x', `${Math.round(b.left + b.width / 2 - (r.left + shift))}px`);
  }

  hideNudge() {
    clearTimeout(this.nudgeTimer);
    this.nudgePending = false;
    if (this.nudge.hidden) return;
    animate(this.nudge, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-in' }).then(() => { this.nudge.hidden = true; });
  }

  renderMute() {
    const muted = this.deps.isMuted();
    this.muteBtn.replaceChildren(icon(muted ? 'mute' : 'sound'));
    this.muteBtn.setAttribute('aria-pressed', String(!muted));
  }

  destroy() {
    clearInterval(this.tickTimer);
  }
}

/** What the other person is agreeing to when they accept a wrap-up. */
function wrapUpQuestion(plan) {
  if (plan && plan.ending === 'pass' && plan.cards === 0) return 'Skip the ending and wrap up?';
  if (plan && plan.ending === 'keep') return 'Wrap up now? The rest count as passed, then the ending.';
  return 'Wrap up now? The rest count as passed.';
}

function moveOnLabel(v) {
  const target = moveOnTarget(v);
  if (target === null) return 'the next set';
  return target === 'finale' ? 'the ending' : setLabel(target);
}
