// Thirty-Six — app entry. Routes between the start screen and a room, owns the
// connection, and hands each server update to the UI modules.

import { MAX_SEATS } from './rules.js';
import { Connection, createRoom } from './net.js';
import { prefs } from './prefs.js';
import { h } from './ui/dom.js';
import { HistoryDrawer } from './ui/history.js';
import { Keepsake } from './ui/keepsake.js';
import { errorText, fullScreen, homeScreen, joinScreen, messageScreen, WaitingPanel } from './ui/lobby.js';
import { Presence } from './ui/presence.js';
import { RpsPanel } from './ui/rps.js';
import { SettingsPopover } from './ui/settings.js';
import { sfx, unlockAudio } from './ui/sound.js';
import { BOARD_H, BOARD_W, Table } from './ui/table.js';

const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWX]{6}$/;
// Errors worth telling the person about. Everything else is a harmless race
// (both tapped at once, a button pressed just as the state moved on): the next
// state update already shows the right thing.
const LOUD_ERRORS = {
  INTERNAL: 'Something went wrong on the server. Try that again.',
  NOT_SEATED: "You're not seated in this room any more. Reload to rejoin.",
  BAD_TOKEN: 'Your browser storage looks broken. Try reloading.',
};

const app = document.getElementById('app');
const decor = document.getElementById('decor');

let conn = null;
let screen = null; // { kind, el, form? , key? }
let room = null; // UI for a seated player
let latest = null;
let autoJoin = null;

// ─── Theme ────────────────────────────────────────────────────────────────────

function applyTheme(theme) {
  prefs.set({ theme });
  document.body.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.body).getPropertyValue('--x-bg').trim() || '#f6efe3';
}

function buildDecor() {
  // Stars for the night theme; doodles for stationery. CSS shows the right set.
  const stars = h('div', { class: 'stars' });
  for (let i = 0; i < 70; i++) {
    const s = h('span', { class: `star${i % 9 === 0 ? ' big' : ''}` });
    s.style.left = `${Math.random() * 100}%`;
    s.style.top = `${Math.random() * 100}%`;
    s.style.animationDelay = `${(Math.random() * 6).toFixed(2)}s`;
    s.style.animationDuration = `${(3 + Math.random() * 4).toFixed(2)}s`;
    stars.append(s);
  }
  decor.append(stars, h('div', { class: 'moon' }), h('div', { class: 'lamp' }), h('div', { class: 'doodles' }));
}

// ─── Screens ──────────────────────────────────────────────────────────────────

function mount(next) {
  if (screen && screen.el !== next.el) screen.el.remove();
  screen = next;
  if (!next.el.isConnected) app.append(next.el);
}

function showMessage(title, body, action) {
  teardownRoom();
  mount({ kind: 'message', ...messageScreen(title, body, action) });
}

function showHome() {
  const s = homeScreen({
    onTheme: applyTheme,
    onCreate: async (profile) => {
      s.form.busy(true);
      unlockAudio();
      try {
        const code = await createRoom(profile.finale);
        history.pushState({}, '', `/thirty-six/r/${code}`);
        enterRoom(code, profile);
      } catch (err) {
        s.form.setError(err.code && errorText(err.code) !== errorText('?') ? err.code : 'OFFLINE');
      }
    },
  });
  mount({ kind: 'home', ...s });
  s.form.focus();
}

function enterRoom(code, joinProfile = null) {
  if (!CODE_RE.test(code)) {
    showMessage("That link doesn't look right", `Room links look like ${location.host}/thirty-six/r/K7QX7Z. Check the link, or start a new room.`);
    return;
  }
  autoJoin = joinProfile;
  mount({ kind: 'loading', el: h('main', { class: 'lobby loading' }, h('p', { class: 'lobby-intro', text: 'Finding the room...' })) });
  conn = new Connection(code, {
    onState,
    onError,
    onPresence: (msg) => room && room.presence.onMessage(msg, latest && latest.view),
    onStatus: (status) => document.body.classList.toggle('reconnecting', status === 'reconnecting'),
    onGone: (reason) => showMessage(
      reason === 'EXPIRED' ? 'This room has expired' : "Couldn't find that room",
      reason === 'EXPIRED' ? 'Rooms clear themselves after 30 days without anyone playing.' : 'It may have expired, or the link is missing a character.',
    ),
  }, () => prefs.token);
}

function onState(msg) {
  const prev = latest;
  latest = msg;
  const { view, you, online } = msg;
  if (you === null) {
    if (autoJoin && view.seats.length < MAX_SEATS && view.phase === 'lobby') {
      conn.sendRaw({ t: 'join', token: prefs.token, name: autoJoin.name, color: autoJoin.color });
      autoJoin = null;
      return;
    }
    showPreSeat(view, online);
    return;
  }
  autoJoin = null;
  if (prev && prev.you !== null && prev.view.seats.length < view.seats.length) sfx.join();
  showRoom(msg);
}

function onError(msg) {
  if (screen && screen.kind === 'loading' && latest && latest.you === null) {
    // The automatic join after creating a room failed: fall back to the form.
    showPreSeat(latest.view, latest.online);
  }
  if (screen && screen.form && (screen.kind === 'join' || screen.kind === 'home')) {
    screen.form.setError(msg.code);
    return;
  }
  // A refused colour pick (the other person just took it) snaps back to the truth.
  if (room) room.settings.sync();
  if (LOUD_ERRORS[msg.code]) toast(LOUD_ERRORS[msg.code]);
  else if (msg.code !== 'NOT_FOUND') console.debug('thirty-six: ignored', msg.code);
}

function showPreSeat(view, online) {
  const canJoin = view.seats.length < MAX_SEATS && view.phase === 'lobby';
  const key = JSON.stringify([canJoin, view.seats, canJoin ? null : online]);
  if (screen && screen.key === key) return;
  teardownRoom();
  if (canJoin) {
    const s = joinScreen(view, {
      onTheme: applyTheme,
      onJoin: (profile) => {
        unlockAudio();
        s.form.busy(true);
        if (!conn.sendRaw({ t: 'join', token: prefs.token, name: profile.name, color: profile.color })) s.form.setError('OFFLINE');
      },
    });
    mount({ kind: 'join', key, ...s });
    s.form.focus();
  } else {
    mount({
      kind: 'full',
      key,
      ...fullScreen(view, online, { onClaim: (seat) => conn.sendRaw({ t: 'claim', token: prefs.token, seat }) }),
    });
  }
}

// ─── The room (seated) ────────────────────────────────────────────────────────

function showRoom(msg) {
  const first = !room;
  if (first) room = buildRoom();
  const { view, you, online } = msg;
  const { table } = room;

  table.update(view, you, online, { initial: first });
  // Middle panel before the game: waiting for a guest, then rock-paper-scissors.
  const panel = room.hold ? 'rps' : view.phase === 'lobby' ? 'waiting' : view.phase === 'rps' ? 'rps' : null;
  if (panel !== room.panel) {
    room.panel = panel;
    table.panel.replaceChildren(...(panel === 'waiting' ? [room.waiting.el] : panel === 'rps' ? [room.rps.el] : []));
  }
  table.panel.hidden = !panel;
  room.waiting.update(view);
  if (view.phase === 'rps' || room.hold || view.rps.reveal) room.rps.update(view, you);
  room.keepsake.update(view, you);
  room.history.update(view);
  room.settings.update(view, you);
  room.presence.syncOnline(online);
  room.presence.syncColors(view);
  room.presence.setPrivate(view.phase === 'rps' && !room.hold);
  table.board.classList.toggle('holding', Boolean(room.hold));
  mount({ kind: 'room', el: room.stage });
  fit();
}

function buildRoom() {
  const act = (action) => {
    unlockAudio();
    if (action.type === 'sticker' && action.emoji && !prefs.stickerUsed) prefs.set({ stickerUsed: true });
    if (!conn.act(action)) toast('Reconnecting. Try again in a moment.');
  };
  const drawer = new HistoryDrawer();
  const settings = new SettingsPopover({
    act,
    onTheme: applyTheme,
    onColor: (color) => {
      prefs.set({ color }); // default for the next room too
      act({ type: 'color', color });
    },
    toggleMute,
    isMuted: () => prefs.muted,
    copyLink,
  });
  const table = new Table({
    act,
    now: () => conn.now(),
    openHistory: () => drawer.toggle(),
    openSettings: (anchor) => settings.open(anchor),
    toggleMute,
    isMuted: () => prefs.muted,
    sendHover: (on) => conn.sendRaw({ t: 'hover', on }),
    copyLink,
    stickerNudge: {
      due: (code) => !prefs.stickerUsed && prefs.nudgedRoom !== code,
      shown: (code) => prefs.set({ nudgedRoom: code }),
    },
  });
  const r = {
    table,
    history: drawer,
    settings,
    hold: false,
    panel: undefined,
    waiting: new WaitingPanel({ copyLink }),
    keepsake: new Keepsake({ act, openHistory: () => drawer.toggle() }),
  };
  r.rps = new RpsPanel({
    act,
    setHold: (on) => {
      r.hold = on;
      table.setHold(on);
      if (latest && latest.you !== null) showRoom(latest);
    },
  });
  r.presence = new Presence({
    table,
    send: (p) => conn.sendRaw(p),
    isCompact: () => room && room.stage.classList.contains('compact'),
    isOtherOnline: () => Boolean(latest && latest.you !== null && latest.online.some((on, i) => on && i !== latest.you)),
  });
  table.board.append(r.keepsake.el, settings.el);
  r.toast = h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite' } });
  r.offline = h('div', { class: 'offline-bar', text: 'Reconnecting...' });
  r.stage = h('div', { class: 'stage' }, table.board, drawer.el, drawer.big, r.toast, r.offline);
  return r;
}

function teardownRoom() {
  if (!room) return;
  room.table.destroy();
  room.presence.destroy();
  room.stage.remove();
  room = null;
}

function toggleMute() {
  prefs.set({ muted: !prefs.muted });
  if (room) {
    room.table.renderMute();
    room.settings.sync();
  }
}

async function copyLink() {
  if (!latest) return false;
  const url = `${location.origin}/thirty-six/r/${latest.view.code}`;
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    const ta = h('textarea', { value: url, style: { position: 'fixed', opacity: '0' } });
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

let toastTimer = null;
function toast(text) {
  if (!room) return;
  room.toast.textContent = text;
  room.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => room && room.toast.classList.remove('show'), 2600);
}

// ─── Layout: scale the 16:10 table to fit, or stack it on narrow phones ───────

function fit() {
  if (!room) return;
  const w = window.innerWidth;
  const hgt = window.innerHeight;
  const done = latest && latest.view.phase === 'done';
  const compact = !done && w < 760 && hgt > w;
  room.stage.classList.toggle('compact', compact);
  const scale = compact ? 1 : Math.min(w / BOARD_W, hgt / BOARD_H);
  room.table.board.style.setProperty('--s', String(scale));
}

window.addEventListener('resize', fit);

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat || !room) return;
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
  if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
  if (room.table.runPrimary()) e.preventDefault();
});

window.addEventListener('popstate', () => location.reload());

// ─── Start ────────────────────────────────────────────────────────────────────

applyTheme(prefs.theme);
buildDecor();
const match = location.pathname.match(/^\/thirty-six\/r\/([^/]+)\/?$/);
if (match) enterRoom(decodeURIComponent(match[1]).toUpperCase());
else showHome();
