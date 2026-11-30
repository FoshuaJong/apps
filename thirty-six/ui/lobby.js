// Screens before you're at the table: start a room, join one, rejoin a seat,
// and the waiting panel shown in the middle of the table until both arrive.

import { DECK } from '../deck.js';
import { cleanName, COLORS, MAX_SEATS, NAME_MAX } from '../rules.js';
import { prefs, THEMES } from '../prefs.js';
import { h, icon, setText } from './dom.js';
import { colorHex, initial } from './table.js';

export const THEME_INFO = {
  stationery: { label: 'Stationery', note: 'cream paper' },
  tabletop: { label: 'Tabletop', note: 'lamp-lit wood' },
  stargazing: { label: 'Stargazing', note: 'night sky' },
};

const ERROR_TEXT = {
  NAME_REQUIRED: "Add a name so the other person knows it's you.",
  NAME_TAKEN: 'Someone in this room already has that name. Try another.',
  COLOR_TAKEN: 'That colour was just taken. Pick another.',
  BAD_COLOR: 'Pick a colour.',
  ROOM_FULL: 'This room just filled up.',
  GAME_STARTED: 'This room has already started.',
  RATE_LIMITED: 'Too many new rooms from here just now. Try again in a few minutes.',
  CREATE_FAILED: "Couldn't create a room. Try again.",
  OFFLINE: "Couldn't reach the server. Check your connection and try again.",
};

export function errorText(code) {
  return ERROR_TEXT[code] || 'Something went wrong. Try again.';
}

/** Three small previews of the themes; picking one applies it straight away. */
export function themePicker(onPick) {
  const tiles = THEMES.map((theme) => h('button', {
    class: `theme-tile tp-${theme}`,
    type: 'button',
    dataset: { theme },
    attrs: { 'aria-pressed': String(prefs.theme === theme), 'aria-label': `${THEME_INFO[theme].label} theme` },
    on: { click: () => { onPick(theme); sync(); } },
  },
  h('span', { class: 'tp-scene', attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'tp-card c1' }), h('span', { class: 'tp-card c2' }), h('span', { class: 'tp-card c3' }), h('span', { class: 'tp-deco' })),
  h('span', { class: 'tp-label', text: THEME_INFO[theme].label })));
  function sync() {
    tiles.forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.theme === prefs.theme)));
  }
  return { el: h('div', { class: 'theme-picker', attrs: { role: 'group', 'aria-label': 'Theme' } }, tiles), sync };
}

/**
 * Colour swatches. `taken` colours are disabled. `sync()` re-applies the state
 * (used by settings when the other player changes colour, or a pick is refused).
 */
export function colorPicker({ selected = null, taken = [], onPick = () => {} }) {
  let current = selected;
  let takenSet = new Set(taken);
  const swatches = COLORS.map((c) => h('button', {
    class: 'swatch',
    type: 'button',
    style: { '--sw': c.hex },
    on: {
      click: () => {
        if (takenSet.has(c.id)) return;
        sync(c.id, [...takenSet]);
        onPick(c.id);
      },
    },
  }));
  function sync(nextSelected, nextTaken) {
    current = nextSelected;
    takenSet = new Set(nextTaken);
    swatches.forEach((sw, i) => {
      const c = COLORS[i];
      const isTaken = takenSet.has(c.id);
      sw.disabled = isTaken;
      sw.setAttribute('aria-label', `${c.label}${isTaken ? ' (taken)' : ''}`);
      sw.setAttribute('aria-pressed', String(c.id === current));
    });
  }
  sync(selected, taken);
  return {
    el: h('div', { class: 'swatches', attrs: { role: 'group', 'aria-label': 'Colour' } }, swatches),
    sync,
    get value() { return current; },
  };
}

/**
 * Name + colour + theme (+ optional ending checkbox) form.
 * `taken` = colour ids already used in the room.
 */
function profileForm({ submitLabel, taken = [], takenNames = [], withFinale = false, onTheme, onSubmit }) {
  const name = h('input', {
    class: 'field',
    type: 'text',
    value: prefs.name,
    maxLength: NAME_MAX,
    autocomplete: 'nickname',
    attrs: { 'aria-label': 'Your name', placeholder: 'Your name', spellcheck: 'false' },
  });
  const initialColor = COLORS.find((c) => c.id === prefs.color && !taken.includes(c.id)) || COLORS.find((c) => !taken.includes(c.id));
  const colors = colorPicker({ selected: initialColor ? initialColor.id : null, taken });
  const themes = themePicker(onTheme);
  const finale = withFinale ? h('input', { type: 'checkbox', class: 'check', id: 'finale-check' }) : null;
  const error = h('p', { class: 'form-error', attrs: { role: 'alert' } });
  const submit = h('button', { class: 'btn primary big', type: 'submit', text: submitLabel });

  const form = h('form', {
    class: 'profile-form',
    attrs: { novalidate: true },
    on: {
      submit: (e) => {
        e.preventDefault();
        const clean = cleanName(name.value);
        if (!clean) return setError('NAME_REQUIRED');
        if (takenNames.some((n) => n.toLocaleLowerCase() === clean.toLocaleLowerCase())) return setError('NAME_TAKEN');
        const color = colors.value;
        if (!color) return setError('BAD_COLOR');
        setError(null);
        prefs.set({ name: clean, color });
        onSubmit({ name: clean, color, finale: finale ? finale.checked : false });
      },
    },
  },
  h('label', { class: 'form-label', text: 'Your name' }), name,
  h('span', { class: 'form-label', text: 'Your colour' }), colors.el,
  h('span', { class: 'form-label', text: 'Theme (just for your screen, change it any time)' }), themes.el,
  finale ? h('label', { class: 'finale-option', attrs: { for: 'finale-check' } }, finale,
    h('span', {}, h('span', { class: 'finale-main', text: "You'll be able to see each other (in person or on camera)" }),
      h('span', { class: 'finale-note', text: 'Ends with a quiet four-minute eye-contact moment.' }))) : null,
  error, submit);

  function setError(code) {
    setText(error, code ? errorText(code) : '');
    submit.disabled = false;
  }
  return {
    el: form,
    setError,
    busy(on) { submit.disabled = on; },
    focus() { if (!name.value) name.focus(); },
  };
}

function shell(...children) {
  return h('main', { class: 'lobby' },
    // The standalone build marks its page with <meta name="standalone"> and has no index to go back to.
    document.querySelector('meta[name="standalone"]') ? null : h('a', { class: 'back-link', href: '/', text: '← apps' }),
    h('div', { class: 'lobby-card' }, ...children));
}

function heading(sub) {
  return [
    h('h1', { class: 'lobby-title', text: DECK.title }),
    sub ? h('p', { class: 'lobby-intro', text: sub }) : null,
  ];
}

const credit = () => h('p', { class: 'credit', text: DECK.credit });

export function homeScreen({ onCreate, onTheme }) {
  const form = profileForm({ submitLabel: 'Start a room', withFinale: true, onTheme, onSubmit: onCreate });
  const el = shell(...heading(DECK.intro), form.el,
    h('p', { class: 'lobby-hint', text: "You'll get a link to send the other person." }), credit());
  return { el, form };
}

export function joinScreen(view, { onJoin, onTheme }) {
  const host = view.seats[0];
  const form = profileForm({
    submitLabel: host ? `Join ${host.name}` : 'Join',
    taken: view.seats.map((s) => s.color),
    takenNames: view.seats.map((s) => s.name),
    onTheme,
    onSubmit: onJoin,
  });
  const intro = host ? `${host.name} invited you to ${DECK.title}. ${DECK.intro}` : DECK.intro;
  const el = shell(...heading(intro), form.el, credit());
  return { el, form };
}

/** Room is full: offer any offline seat back (switching device, cleared storage). */
export function fullScreen(view, online, { onClaim }) {
  const offline = view.seats.map((s, i) => ({ s, i })).filter(({ i }) => !online[i]);
  const children = [...heading(null)];
  if (offline.length && view.seats.length >= MAX_SEATS) {
    children.push(h('p', { class: 'lobby-intro', text: 'This room is full. If one of these is you on another device, pick up where you left off:' }));
    children.push(h('div', { class: 'rejoin-list' }, offline.map(({ s, i }) => h('button', {
      class: 'rejoin',
      style: { '--pc': colorHex(s.color) },
      on: { click: () => onClaim(i) },
    }, h('span', { class: 'rejoin-avatar', text: initial(s.name) }), `Rejoin as ${s.name}`))));
  } else {
    children.push(h('p', { class: 'lobby-intro', text: 'This room is full. Both seats are taken and both people are here.' }));
  }
  children.push(h('a', { class: 'btn quiet', href: '/thirty-six/', text: 'Start your own room' }));
  return { el: shell(...children) };
}

export function messageScreen(title, body, action = { href: '/thirty-six/', label: 'Start a new room' }) {
  return {
    el: shell(...heading(null), h('h2', { class: 'lobby-sub', text: title }), h('p', { class: 'lobby-intro', text: body }),
      action ? h('a', { class: 'btn primary', href: action.href, text: action.label }) : null),
  };
}

/** Shown in the middle of the table while waiting for the second person. */
export class WaitingPanel {
  constructor({ copyLink }) {
    this.url = h('span', { class: 'share-url' });
    this.copyBtn = h('button', { class: 'btn primary', on: { click: () => this.copy() } }, icon('link', 16), h('span', { text: 'Copy link' }));
    this.copyLink = copyLink;
    this.el = h('div', { class: 'waiting-panel' },
      h('h2', { class: 'panel-title', text: 'Send this to them' }),
      h('p', { class: 'panel-sub', text: 'Paste it in your call chat. The game starts when they join.' }),
      h('div', { class: 'share-box' }, this.url, this.copyBtn));
  }

  update(view) {
    setText(this.url, `${location.host}/thirty-six/r/${view.code}`);
  }

  async copy() {
    const ok = await this.copyLink();
    const label = this.copyBtn.querySelector('span:last-child');
    label.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { label.textContent = 'Copy link'; }, 1600);
  }
}
