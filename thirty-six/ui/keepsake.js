// The end table: every played card scattered in three loose piles with the
// stickers on top (after a wrap-up, the cards nobody drew lie face down as
// passed), plus a "Save image" export drawn on a canvas at a fixed size so
// the text stays sharp when zoomed and doesn't depend on window size.

import { DECK } from '../deck.js';
import { cardById, cardText, setCards } from '../rules.js';
import { clear, h, icon, seeded, setText } from './dom.js';
import { BOARD_H, BOARD_W, stickerPlacement } from './table.js';

const CARD_W = 200;
const CARD_H = 134;
// Each set gets an equal 480-wide column, laid out as a loose 3-across grid
// (12 cards = 4 rows) with a little jitter and tilt, so nothing bunches up.
const CLUSTER_X = [280, 800, 1320]; // column centres
const CLUSTER_W = 480;
const COLS = 3;
const COL_STEP = 140;
const ROW_STEP = 150;
const GRID_TOP = 240;
const LABEL_Y = 200;
const FINALE_POS = { x: 190, y: 118 }; // set aside, top left
const ROMAN = ['I', 'II', 'III'];
const EXPORT_SCALE = 1.5;
// A card only lifts once the mouse settles on it, so sweeping across the
// table to reach one card doesn't pop up the ones in between.
const LIFT_DELAY_MS = 180;

/** Deterministic layout shared by the screen and the export. */
export function keepsakeLayout(view) {
  const items = [];
  // Cards nobody drew because the game was wrapped up count as passed: they
  // sit face down in their places, under the cards that were played.
  const passed = Object.fromEntries(view.seats.map((_, i) => [i, 'passed']));
  const wrapped = (view.wrapped || []).map((w) => ({ cardId: w.cardId, set: w.set, status: passed, stickers: {}, unplayed: true }));
  [...wrapped, ...view.played].forEach((p, order) => {
    const r = seeded(`${view.code}:${p.cardId}:${view.startedAt || 0}`);
    let x;
    let y;
    let rot;
    if (p.set === 'finale') {
      x = FINALE_POS.x - CARD_W / 2;
      y = FINALE_POS.y - CARD_H / 2;
      rot = -(3 + r() * 4);
    } else {
      // Slot by the card's place in its set, so skipped cards leave a gap.
      const slot = Math.max(0, setCards(view, p.set).indexOf(p.cardId));
      const col = slot % COLS;
      const row = Math.floor(slot / COLS);
      const stagger = row % 2 === 0 ? -14 : 14;
      x = CLUSTER_X[p.set] - CLUSTER_W / 2 + col * COL_STEP + stagger + (r() - 0.5) * 28;
      y = GRID_TOP + row * ROW_STEP + (r() - 0.5) * 26;
      rot = (r() - 0.5) * 16;
    }
    const allPassed = Object.values(p.status).every((s) => s === 'passed');
    items.push({ p, card: cardById(p.cardId), x, y, rot, z: order, back: allPassed, unplayed: Boolean(p.unplayed) });
  });
  return items;
}

export function keepsakeSummary(view) {
  const counts = { answered: 0, passed: 0 };
  for (const p of view.played) {
    for (const st of Object.values(p.status)) if (counts[st] !== undefined) counts[st] += 1;
  }
  // Same unit as above (one per person per card) for the cards wrapped up.
  counts.passed += (view.wrapped || []).length * view.seats.length;
  const names = view.seats.map((s) => s.name).join(' & ');
  const date = new Date(view.finishedAt || Date.now()).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const minutes = view.startedAt && view.finishedAt ? Math.max(1, Math.round((view.finishedAt - view.startedAt) / 60000)) : null;
  const duration = minutes === null ? null : minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min together` : `${minutes} min together`;
  const tally = `${counts.answered} answers${counts.passed ? `, ${counts.passed} passed` : ''}`;
  return { names, date, duration, tally };
}

export class Keepsake {
  /**
   * @param {object} deps
   * @param {(action: object) => void} deps.act
   * @param {() => void} deps.openHistory
   */
  constructor(deps) {
    this.deps = deps;
    this.title = h('h1', { class: 'ks-title', text: DECK.title });
    this.line = h('p', { class: 'ks-line' });
    this.cards = h('div', { class: 'ks-cards' });
    // Invisible copies of each card's resting footprint, above the cards. They
    // take the pointer, so a lifted (doubled) card never blocks its neighbours:
    // whatever card you point at, by where it lies on the table, is the one shown.
    this.hits = h('div', { class: 'ks-hits' });
    this.lifted = null;
    this.liftTimer = null;
    this.pointerType = 'mouse';
    this.labels = h('div', { class: 'ks-labels', style: { top: `${LABEL_Y}px` } }, ROMAN.map((r, i) => h('span', { class: `ks-label set-${i}`, style: { left: `${CLUSTER_X[i]}px` }, text: `Set ${r}` })));
    this.saveBtn = h('button', { class: 'btn primary', on: { click: () => this.save() } }, icon('download', 16), h('span', { text: 'Save image' }));
    this.restartArea = h('div', { class: 'ks-restart' });
    this.historyBtn = h('button', { class: 'btn quiet', on: { click: () => this.deps.openHistory() } }, 'All the cards');
    this.el = h('div', { class: 'keepsake', hidden: true },
      h('header', { class: 'ks-head' }, this.title, this.line),
      this.labels, this.cards, this.hits,
      h('div', { class: 'ks-actions' }, this.historyBtn, this.restartArea, this.saveBtn));
    // Tapping the table (not a card) puts a lifted card back down.
    this.el.addEventListener('click', (e) => { if (!e.target.closest('.ks-hit')) this.drop(); });
    this.key = '';
  }

  update(view, you) {
    this.view = view;
    this.you = you;
    const done = view.phase === 'done';
    this.el.hidden = !done;
    if (!done) return;
    const summary = keepsakeSummary(view);
    setText(this.line, [summary.names, summary.date, summary.duration, summary.tally].filter(Boolean).join('  ·  '));
    const key = JSON.stringify([view.played, view.wrapped, view.seats, view.startedAt]);
    if (key !== this.key) {
      this.key = key;
      this.renderCards(view);
    }
    this.renderRestart(view, you);
  }

  renderCards(view) {
    this.drop();
    clear(this.cards);
    clear(this.hits);
    for (const item of keepsakeLayout(view)) {
      const { p, card } = item;
      const setClass = p.set === 'finale' ? 'set-finale' : `set-${p.set}`;
      const el = h('div', { class: `ks-card ${setClass}${item.back ? ' back' : ''}${item.unplayed ? ' unplayed' : ''}` });
      const hit = h('div', { class: 'ks-hit', attrs: { tabindex: '0', role: 'button', 'aria-label': card.n ? `Card ${card.n}` : 'The ending' } });
      // Grow toward the middle of the board when lifted, so it stays on screen.
      const origin = `${item.x < BOARD_W / 3 ? 'left' : item.x > (BOARD_W * 2) / 3 ? 'right' : 'center'} ${item.y > BOARD_H * 0.6 ? 'bottom' : 'center'}`;
      for (const node of [el, hit]) {
        node.style.left = `${item.x}px`;
        node.style.top = `${item.y}px`;
        node.style.zIndex = String(10 + item.z);
        node.style.setProperty('--rot', `${item.rot}deg`);
        node.style.transformOrigin = origin; // same origin, so the footprints line up
      }
      this.bindHit(hit, el);
      this.hits.append(hit);
      if (item.back) {
        el.append(h('span', { class: 'ks-emblem', text: p.set === 'finale' ? '☾' : ROMAN[p.set] }), h('span', { class: 'ks-passed', text: 'passed' }));
      } else {
        el.append(
          h('span', { class: 'ks-num', text: card.n ?? '☾' }),
          h('p', { class: 'ks-text', text: cardText(card) }),
        );
      }
      for (const [seat, emoji] of Object.entries(p.stickers || {})) {
        const pos = stickerPlacement(p.cardId, Number(seat));
        el.append(h('span', {
          class: 'ks-sticker emoji',
          text: emoji,
          style: { left: `${pos.left}%`, top: `${pos.top}%`, transform: `rotate(${pos.rotate}deg)` },
        }));
      }
      this.cards.append(el);
    }
  }

  bindHit(hit, el) {
    hit.addEventListener('pointerdown', (e) => { this.pointerType = e.pointerType; });
    hit.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(this.liftTimer);
      this.liftTimer = setTimeout(() => this.lift(el), LIFT_DELAY_MS);
    });
    hit.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.drop(el);
    });
    // A click (mouse) lifts straight away; a tap (touch, pen) toggles.
    hit.addEventListener('click', () => {
      if (this.pointerType === 'mouse' || this.lifted !== el) this.lift(el);
      else this.drop(el);
    });
    hit.addEventListener('focus', () => { if (hit.matches(':focus-visible')) this.lift(el); });
    hit.addEventListener('blur', () => this.drop(el));
  }

  lift(el) {
    clearTimeout(this.liftTimer);
    if (this.lifted && this.lifted !== el) this.lifted.classList.remove('lifted');
    this.lifted = el;
    el.classList.add('lifted');
  }

  /** Put down `el` (or whichever card is lifted). */
  drop(el = null) {
    clearTimeout(this.liftTimer);
    if (!this.lifted || (el && this.lifted !== el)) return;
    this.lifted.classList.remove('lifted');
    this.lifted = null;
  }

  renderRestart(view, you) {
    const key = JSON.stringify([view.proposal, you]);
    if (key === this.restartKey) return;
    this.restartKey = key;
    clear(this.restartArea);
    const p = view.proposal;
    if (p && p.kind === 'restart') {
      if (p.by === you) {
        this.restartArea.append(h('span', { class: 'foot-text', text: 'Waiting for them to agree...' }),
          h('button', { class: 'link', text: 'Cancel', on: { click: () => this.deps.act({ type: 'cancel' }) } }));
      } else {
        const who = view.seats[p.by] ? view.seats[p.by].name : 'They';
        this.restartArea.append(h('span', { class: 'foot-text', text: `${who} wants to start over.` }),
          h('button', { class: 'btn primary small', text: 'Start over', on: { click: () => this.deps.act({ type: 'respond', accept: true }) } }),
          h('button', { class: 'btn quiet small', text: 'Not yet', on: { click: () => this.deps.act({ type: 'respond', accept: false }) } }));
      }
    } else {
      this.restartArea.append(h('button', { class: 'btn quiet', text: 'Start over', on: { click: () => this.deps.act({ type: 'propose', kind: 'restart' }) } }));
    }
  }

  async save() {
    const label = this.saveBtn.querySelector('span:last-child');
    label.textContent = 'Saving...';
    try {
      const blob = await renderKeepsakeImage(this.view);
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `thirty-six-${new Date(this.view.finishedAt || Date.now()).toISOString().slice(0, 10)}.png` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      label.textContent = 'Saved';
    } catch (err) {
      console.error(err);
      label.textContent = "Couldn't save";
    }
    setTimeout(() => { label.textContent = 'Save image'; }, 2000);
  }
}

// ─── Image export ─────────────────────────────────────────────────────────────

function themeVars() {
  const cs = getComputedStyle(document.body);
  const v = (name, fallback) => (cs.getPropertyValue(name).trim() || fallback);
  return {
    bg: v('--x-bg', '#f6efe3'),
    bg2: v('--x-bg2', '#efe4d2'),
    ink: v('--x-ink', '#3d3346'),
    muted: v('--x-muted', '#8a7f8f'),
    face: v('--x-face', '#fffdf8'),
    faceInk: v('--x-face-ink', '#3d3346'),
    edge: v('--x-edge', 'rgba(61,51,70,0.18)'),
    sets: [v('--x-set0', '#bfe6d3'), v('--x-set1', '#f9cfab'), v('--x-set2', '#f6b0bf')],
    finale: v('--x-setf', '#c9c3f2'),
    shadow: v('--x-shadow', 'rgba(61,51,70,0.18)'),
  };
}

async function loadFonts() {
  if (!document.fonts) return;
  await Promise.allSettled([
    document.fonts.load('600 40px "Fraunces"'),
    document.fonts.load('400 20px "Fraunces"'),
    document.fonts.load('700 20px "Nunito"'),
    document.fonts.load('40px "Noto Color Emoji"', '😂✨'),
  ]);
}

export async function renderKeepsakeImage(view) {
  await loadFonts();
  const S = EXPORT_SCALE;
  const canvas = document.createElement('canvas');
  canvas.width = BOARD_W * S;
  canvas.height = BOARD_H * S;
  const ctx = canvas.getContext('2d');
  const t = themeVars();
  ctx.scale(S, S);

  const grad = ctx.createLinearGradient(0, 0, 0, BOARD_H);
  grad.addColorStop(0, t.bg);
  grad.addColorStop(1, t.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, BOARD_W, BOARD_H);

  const summary = keepsakeSummary(view);
  ctx.textAlign = 'center';
  ctx.fillStyle = t.ink;
  ctx.font = '600 54px "Fraunces", Georgia, serif';
  ctx.fillText(DECK.title, BOARD_W / 2, 96);
  ctx.font = '600 20px "Nunito", system-ui, sans-serif';
  ctx.fillStyle = t.muted;
  ctx.fillText([summary.names, summary.date, summary.duration, summary.tally].filter(Boolean).join('   ·   '), BOARD_W / 2, 134);

  ctx.font = '700 16px "Nunito", system-ui, sans-serif';
  ROMAN.forEach((r, i) => ctx.fillText(`SET ${r}`, CLUSTER_X[i], LABEL_Y + 16));

  for (const item of keepsakeLayout(view)) drawCard(ctx, item, t);

  ctx.textAlign = 'right';
  ctx.font = '600 14px "Nunito", system-ui, sans-serif';
  ctx.fillStyle = t.muted;
  ctx.fillText(`${location.host}/thirty-six`, BOARD_W - 32, BOARD_H - 24);

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
}

function drawCard(ctx, item, t) {
  const { p, card } = item;
  const color = p.set === 'finale' ? t.finale : t.sets[p.set];
  ctx.save();
  ctx.translate(item.x + CARD_W / 2, item.y + CARD_H / 2);
  ctx.rotate((item.rot * Math.PI) / 180);
  ctx.translate(-CARD_W / 2, -CARD_H / 2);

  ctx.shadowColor = item.unplayed ? 'rgba(0,0,0,0.12)' : t.shadow;
  ctx.shadowBlur = item.unplayed ? 6 : 14;
  ctx.shadowOffsetY = item.unplayed ? 2 : 5;
  roundRect(ctx, 0, 0, CARD_W, CARD_H, 14);
  if (item.unplayed) {
    // Same as the screen: the set colour mixed into the background, solid.
    ctx.fillStyle = t.bg;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = t.bg2;
    ctx.fill();
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 0.5; // the emblem and label below
  } else {
    ctx.fillStyle = item.back ? color : t.face;
    ctx.fill();
  }
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = t.edge;
  ctx.stroke();

  if (item.back) {
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '600 44px "Fraunces", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText(p.set === 'finale' ? '☾' : ROMAN[p.set], CARD_W / 2, CARD_H / 2 + 12);
    ctx.font = '700 12px "Nunito", system-ui, sans-serif';
    ctx.fillText('PASSED', CARD_W / 2, CARD_H - 16);
  } else {
    ctx.fillStyle = color;
    roundRect(ctx, 0, 0, CARD_W, 10, { tl: 14, tr: 14, bl: 0, br: 0 });
    ctx.fill();
    ctx.fillStyle = t.faceInk;
    ctx.textAlign = 'left';
    ctx.font = '600 22px "Fraunces", Georgia, serif';
    ctx.fillText(String(card.n ?? '☾'), 14, 38);
    ctx.font = '400 12.5px "Fraunces", Georgia, serif';
    wrapText(ctx, cardText(card), 14, 58, CARD_W - 28, 15, 5);
  }

  ctx.font = '32px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
  ctx.textAlign = 'center';
  for (const [seat, emoji] of Object.entries(p.stickers || {})) {
    const pos = stickerPlacement(p.cardId, Number(seat));
    const sx = (pos.left / 100) * CARD_W + 20;
    const sy = (pos.top / 100) * CARD_H + 20;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate((pos.rotate * Math.PI) / 180);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillText(emoji, 0, 11);
    ctx.restore();
  }
  ctx.restore();
}

function roundRect(ctx, x, y, w, hgt, r) {
  const rad = typeof r === 'number' ? { tl: r, tr: r, br: r, bl: r } : r;
  ctx.beginPath();
  ctx.moveTo(x + rad.tl, y);
  ctx.lineTo(x + w - rad.tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad.tr);
  ctx.lineTo(x + w, y + hgt - rad.br);
  ctx.quadraticCurveTo(x + w, y + hgt, x + w - rad.br, y + hgt);
  ctx.lineTo(x + rad.bl, y + hgt);
  ctx.quadraticCurveTo(x, y + hgt, x, y + hgt - rad.bl);
  ctx.lineTo(x, y + rad.tl);
  ctx.quadraticCurveTo(x, y, x + rad.tl, y);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines) {
    let last = shown[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last.length) last = last.slice(0, -1);
    shown[maxLines - 1] = `${last.trimEnd()}…`;
  }
  shown.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
}

