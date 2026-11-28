// The history drawer: every card in the order it was played, per set, with who
// answered or passed and the stickers. Clicking a card shows it large on your
// screen only.

import { cardById, cardText, SET_COUNT } from '../rules.js';
import { clear, h, icon } from './dom.js';
import { colorHex, setLabel } from './table.js';

export class HistoryDrawer {
  constructor() {
    this.list = h('div', { class: 'drawer-list' });
    this.closeBtn = h('button', { class: 'tool', attrs: { 'aria-label': 'Close history' }, on: { click: () => this.close() } }, icon('close'));
    this.title = h('h2', { text: 'Cards so far' });
    this.el = h('aside', { class: 'drawer', hidden: true, attrs: { 'aria-label': 'Cards so far' } },
      h('div', { class: 'drawer-head' }, this.title, this.closeBtn),
      this.list);
    this.big = h('div', { class: 'bigcard-backdrop', hidden: true, on: { click: () => { this.big.hidden = true; } } });
    this.key = '';
    this.view = null;
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!this.big.hidden) this.big.hidden = true;
      else if (!this.el.hidden) this.close();
    });
  }

  open() {
    this.el.hidden = false;
    this.render(true);
    requestAnimationFrame(() => this.el.classList.add('open'));
  }

  close() {
    this.el.classList.remove('open');
    setTimeout(() => { if (!this.el.classList.contains('open')) this.el.hidden = true; }, 260);
  }

  toggle() {
    if (this.el.hidden) this.open();
    else this.close();
  }

  update(view) {
    this.view = view;
    // "So far" while playing; once the game is over it's the whole history.
    const title = view.phase === 'done' ? 'Card history' : 'Cards so far';
    if (this.title.textContent !== title) {
      this.title.textContent = title;
      this.el.setAttribute('aria-label', title);
    }
    if (!this.el.hidden) this.render(false);
  }

  render(force) {
    const v = this.view;
    if (!v) return;
    const key = JSON.stringify([v.played, v.current && v.current.flipped ? [v.current.cardId, v.current.status, v.current.stickers] : null, v.sets, v.wrapped, v.seats]);
    if (!force && key === this.key) return;
    this.key = key;
    clear(this.list);

    const entries = v.played.map((p) => ({ ...p, live: false }));
    if (v.current && v.current.flipped) entries.push({ ...v.current, live: true });
    const wrapped = v.wrapped || [];
    if (!entries.length && !wrapped.length) {
      this.list.append(h('p', { class: 'drawer-empty', text: 'Nothing yet. The first card will show up here.' }));
      return;
    }

    const groups = [...Array(SET_COUNT).keys(), 'finale'];
    for (const set of groups) {
      const items = entries.filter((e) => e.set === set);
      const skipped = set === 'finale' ? [] : v.sets[set].skipped;
      const passedAtEnd = wrapped.filter((w) => w.set === set).map((w) => w.cardId);
      if (!items.length && !skipped.length && !passedAtEnd.length) continue;
      const section = h('section', { class: `drawer-set set-${set === 'finale' ? 'finale' : set}` }, h('h3', { text: setLabel(set) }));
      for (const e of items) section.append(this.entry(e));
      if (skipped.length) section.append(h('p', { class: 'drawer-skipped', text: skippedText(skipped) }));
      if (passedAtEnd.length) section.append(h('p', { class: 'drawer-skipped', text: wrappedText(passedAtEnd) }));
      this.list.append(section);
    }
  }

  entry(e) {
    const v = this.view;
    const card = cardById(e.cardId);
    const outcomes = v.seats.map((s, i) => {
      const st = e.status[i];
      const label = st === 'answered' ? 'answered' : st === 'passed' ? 'passed' : st === 'answering' ? 'answering' : 'waiting';
      return h('span', { class: `outcome ${st || ''}`, style: { '--pc': colorHex(s.color) } }, `${s.name}: ${label}`);
    });
    const stickers = Object.entries(e.stickers || {}).map(([seat, emoji]) => h('span', {
      class: 'emoji drawer-sticker', text: emoji, attrs: { title: v.seats[seat] ? v.seats[seat].name : '' },
    }));
    const drawer = v.seats[e.drawer];
    return h('button', { class: `drawer-entry${e.live ? ' live' : ''}`, on: { click: () => this.showBig(card, e) } },
      h('div', { class: 'entry-top' },
        h('span', { class: 'entry-num', text: card.n ? `#${card.n}` : '☾' }),
        h('span', { class: 'entry-meta', text: e.live ? 'on the table' : `drawn by ${drawer ? drawer.name : 'someone'}` }),
        h('span', { class: 'entry-stickers' }, stickers)),
      h('p', { class: 'entry-text', text: cardText(card) }),
      h('div', { class: 'entry-outcomes' }, outcomes));
  }

  showBig(card, e) {
    clear(this.big);
    const set = e.set === 'finale' ? 'finale' : e.set;
    const stickers = Object.values(e.stickers || {}).map((emoji) => h('span', { class: 'emoji', text: emoji }));
    this.big.append(h('div', { class: `bigcard set-${set}`, attrs: { role: 'dialog', 'aria-label': `Card ${card.n || ''}` } },
      h('div', { class: 'meta' }, h('span', { class: 'num', text: card.n ?? '☾' }), h('span', { class: 'setname', text: setLabel(e.set) })),
      h('p', { class: 'q-text len-m', text: cardText(card) }),
      h('div', { class: 'bigcard-stickers' }, stickers),
      h('p', { class: 'bigcard-hint', text: 'Only you can see this. Click anywhere to close.' })));
    this.big.hidden = false;
  }
}

/** "Card 5", "Cards 9 to 12" or "Cards 3, 7"; "The ending" for the ending. */
function cardRange(ids) {
  const nums = ids.map((id) => cardById(id).n).filter(Boolean);
  if (!nums.length) return ids.length ? { text: 'The ending', one: true } : null;
  const first = nums[0];
  const last = nums[nums.length - 1];
  const contiguous = last - first + 1 === nums.length;
  const text = nums.length === 1 ? `Card ${first}` : contiguous ? `Cards ${first} to ${last}` : `Cards ${nums.join(', ')}`;
  return { text, one: nums.length === 1 };
}

function skippedText(ids) {
  const r = cardRange(ids);
  if (!r) return '';
  return `${r.text} ${r.one ? "wasn't" : "weren't"} drawn. You moved on.`;
}

function wrappedText(ids) {
  const r = cardRange(ids);
  if (!r) return '';
  return `${r.text} ${r.one ? "wasn't" : "weren't"} drawn. You wrapped up, so ${r.one ? 'it counts' : 'they count'} as passed.`;
}

