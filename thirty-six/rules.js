// ─── Thirty-Six — game rules ──────────────────────────────────────────────────
//
// Pure, deterministic state machine shared by the Durable Object (which is the
// only thing allowed to change room state) and the browser (which uses the
// selectors to decide what to show and which buttons to offer).
//
// `applyAction(state, seat, action, now)` returns a NEW state object or throws
// a RuleError with a short machine-readable code. It never mutates its input.
//
// Seats are an ordered array so the same rules extend to group play later;
// MAX_SEATS is the only place that pins the game to two people.

import { DECK, NEUTRAL_OTHER } from './deck.js';

export const MAX_SEATS = 2;
export const NAME_MAX = 20;

/** Player colours. Same hue in every theme; ids are what the server stores. */
export const COLORS = Object.freeze([
  { id: 'coral', hex: '#f0765a', label: 'Coral' },
  { id: 'amber', hex: '#eaa632', label: 'Amber' },
  { id: 'mint', hex: '#35b58f', label: 'Mint' },
  { id: 'sky', hex: '#4b9be8', label: 'Sky' },
  { id: 'violet', hex: '#9b7cf0', label: 'Violet' },
  { id: 'pink', hex: '#ec6fa9', label: 'Pink' },
]);
const COLOR_IDS = new Set(COLORS.map((c) => c.id));

/** Curated sticker set (rendered with one emoji font on every device). */
export const STICKERS = Object.freeze([
  '😂', '🥹', '🤯', '💛', '🫶', '😳', '🤔', '🔥',
  '😭', '✨', '👀', '🙈', '💀', '🌱', '🎯', '🫠',
  '🥲', '😌', '🤝', '💫', '🍵', '🌙', '🎉', '🫂',
]);
const STICKER_SET = new Set(STICKERS);

export const HANDS = Object.freeze(['rock', 'paper', 'scissors']);
const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };

export const PHASES = Object.freeze(['lobby', 'rps', 'play', 'done']);

export class RuleError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'RuleError';
    this.code = code;
  }
}

function fail(code) {
  throw new RuleError(code);
}

// ─── Deck helpers ─────────────────────────────────────────────────────────────

const CARD_INDEX = new Map();
DECK.sets.forEach((set, setIdx) => {
  set.cards.forEach((card) => CARD_INDEX.set(card.id, { card, setIdx }));
});
CARD_INDEX.set(DECK.finale.id, { card: DECK.finale, setIdx: 'finale' });

export const SET_COUNT = DECK.sets.length;

export function cardById(id) {
  const entry = CARD_INDEX.get(id);
  return entry ? entry.card : null;
}

/** Ordered card ids for a set, honouring an optional per-room subset. */
export function setCards(state, setIdx) {
  const all = DECK.sets[setIdx].cards.map((c) => c.id);
  const subset = state.settings.subset && state.settings.subset[setIdx];
  if (!Array.isArray(subset)) return all;
  const wanted = new Set(subset);
  return all.filter((id) => wanted.has(id)); // keep deck order regardless of subset order
}

export function cardMode(card) {
  return card.mode === 'together' ? 'together' : 'turns';
}

/**
 * Split card text into segments so the UI can animate names independently.
 * Returns e.g. [{ text: 'Tell ' }, { name: true }, { text: ' what you…' }].
 */
export function textSegments(text) {
  const parts = text.split('{other}');
  const segments = [];
  parts.forEach((part, i) => {
    if (part) segments.push({ text: part });
    if (i < parts.length - 1) segments.push({ name: true });
  });
  return segments;
}

/** Plain card text with `{other}` filled in (neutral wording when null). */
export function cardText(card, otherName = null) {
  return card.text.split('{other}').join(otherName || NEUTRAL_OTHER);
}

export function cardHasName(card) {
  return card.text.includes('{other}');
}

// ─── Validation helpers ───────────────────────────────────────────────────────

// Control, zero-width and bidi-override characters have no place in a name.
const INVISIBLE = /[\u0000-\u001F\u007F-\u009F­​-‏‪-‮⁠-⁯﻿]/g;

export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  return Array.from(collapsed).slice(0, NAME_MAX).join('').trim();
}

function isSeat(state, seat) {
  return Number.isInteger(seat) && seat >= 0 && seat < state.seats.length;
}

// ─── Room lifecycle ───────────────────────────────────────────────────────────

export function createRoom({ code, now, finale = false }) {
  return {
    v: 1,
    code,
    createdAt: now,
    updatedAt: now,
    settings: { finale: Boolean(finale), subset: null },
    seats: [],
    phase: 'lobby',
    rps: { round: 1, picks: {}, reveal: null },
    drawer: null,
    setIdx: 0,
    sets: DECK.sets.map(() => ({ next: 0, skipped: [] })),
    finaleDrawn: false,
    wrapped: [], // [{ cardId, set }] cards nobody drew because the game was wrapped up; they count as passed
    current: null,
    played: [],
    proposal: null,
    startedAt: null,
    finishedAt: null,
    seq: 0,
  };
}

/**
 * Seat a new player. Returns { state, seat }.
 * Profiles are validated here so the server and the join form agree.
 */
export function addSeat(state, profile, now) {
  if (state.phase !== 'lobby') fail('GAME_STARTED');
  if (state.seats.length >= MAX_SEATS) fail('ROOM_FULL');
  const name = cleanName(profile && profile.name);
  if (!name) fail('NAME_REQUIRED');
  if (state.seats.some((s) => s.name.toLocaleLowerCase() === name.toLocaleLowerCase())) fail('NAME_TAKEN');
  const color = profile && profile.color;
  if (!COLOR_IDS.has(color)) fail('BAD_COLOR');
  if (state.seats.some((s) => s.color === color)) fail('COLOR_TAKEN');

  const next = structuredClone(state);
  next.seats.push({ name, color, joinedAt: now });
  if (next.seats.length === MAX_SEATS) next.phase = 'rps';
  touch(next, now);
  return { state: next, seat: next.seats.length - 1 };
}

function touch(state, now) {
  state.updatedAt = now;
  state.seq += 1;
}

// ─── Selectors ────────────────────────────────────────────────────────────────

export function nextSeat(state, seat) {
  return (seat + 1) % state.seats.length;
}

/** Answer order for a card drawn by `drawer`: drawer first, then round the table. */
export function answerOrder(state, drawer) {
  const order = [];
  for (let i = 0; i < state.seats.length; i++) order.push((drawer + i) % state.seats.length);
  return order;
}

/** The next card that would be drawn, or null when the game has run out. */
export function upcomingCard(state) {
  for (let i = state.setIdx; i < SET_COUNT; i++) {
    const ids = setCards(state, i);
    if (state.sets[i].next < ids.length) return { setIdx: i, cardId: ids[state.sets[i].next] };
  }
  if (state.settings.finale && !state.finaleDrawn) return { setIdx: 'finale', cardId: DECK.finale.id };
  return null;
}

/** Cards still to come in a set (after the draw pointer). */
export function remainingInSet(state, setIdx) {
  return Math.max(0, setCards(state, setIdx).length - state.sets[setIdx].next);
}

/** Whose turn it is to draw, or null when nobody can draw right now. */
export function nextDrawer(state) {
  if (state.phase !== 'play') return null;
  const cur = state.current;
  if (!cur) return state.drawer;
  if (!cur.resolved) return null;
  const anyAnswered = Object.values(cur.status).some((s) => s === 'answered');
  return anyAnswered ? nextSeat(state, cur.drawer) : cur.drawer;
}

export function canDraw(state, seat) {
  return state.phase === 'play' && !state.proposal && nextDrawer(state) === seat && upcomingCard(state) !== null;
}

/** True once every card that can be played has been. */
export function isOutOfCards(state) {
  return state.phase === 'play' && upcomingCard(state) === null && (!state.current || state.current.resolved);
}

/** The seat whose perspective card text uses right now (for `{other}`). */
export function perspectiveSeat(state) {
  const cur = state.current;
  if (!cur) return null;
  if (cur.active !== null && cur.active !== undefined) return cur.active;
  return cur.lastAnswerer;
}

/** Name to use for `{other}` on the current card, or null for neutral text. */
export function otherNameFor(state, answererSeat) {
  if (!isSeat(state, answererSeat) || state.seats.length !== 2) return null; // groups: neutral for now
  return state.seats[nextSeat(state, answererSeat)].name;
}

/** Can `seat` propose moving on to the next set right now? */
export function canProposeMoveOn(state) {
  if (state.phase !== 'play' || state.proposal) return false;
  if (state.current && !state.current.resolved) return false;
  if (state.current && state.current.set === 'finale') return false;
  const setIdx = currentSetForMoveOn(state);
  if (setIdx === null) return false;
  const laterSet = setIdx < SET_COUNT - 1 && hasCardsAfter(state, setIdx);
  const toFinale = state.settings.finale && !state.finaleDrawn;
  return laterSet || toFinale;
}

/**
 * The set "move on" would leave: the set currently in play, if it still has
 * cards. Once a set runs out, the next draw opens the next set by itself, so
 * there's nothing to move on from (and no way to skip a set nobody started).
 */
function currentSetForMoveOn(state) {
  return remainingInSet(state, state.setIdx) > 0 ? state.setIdx : null;
}

function hasCardsAfter(state, setIdx) {
  for (let i = setIdx + 1; i < SET_COUNT; i++) {
    if (setCards(state, i).length > 0) return true;
  }
  return false;
}

/**
 * What wrapping up would do right now, or null when there's nothing to wrap
 * up (not playing, or every card has been played and the table is next).
 *   cards:  undrawn question cards that would count as passed
 *   ending: null (room has none), 'keep' (it still comes last) or 'pass'
 * The ending survives a wrap-up while questions are left, so it still gets
 * its moment; wrapping up again once it's the only thing left passes it too.
 */
export function wrapUpPlan(state) {
  if (state.phase !== 'play' || isOutOfCards(state)) return null;
  const cur = state.current;
  let cards = 0;
  for (let i = 0; i < SET_COUNT; i++) cards += remainingInSet(state, i);
  if (cur && !cur.flipped && cur.set !== 'finale') cards += 1;
  let ending = null;
  if (state.settings.finale) {
    const questionInPlay = Boolean(cur && cur.set !== 'finale' && !cur.resolved);
    const endingInPlay = Boolean(cur && cur.set === 'finale');
    ending = !endingInPlay && (cards > 0 || questionInPlay) ? 'keep' : 'pass';
  }
  return { cards, ending };
}

export function canProposeWrapUp(state) {
  return !state.proposal && wrapUpPlan(state) !== null;
}

/** Where "move on" leads: a set index or 'finale'. Used for the prompt wording. */
export function moveOnTarget(state) {
  const from = currentSetForMoveOn(state);
  if (from === null) return null;
  for (let i = from + 1; i < SET_COUNT; i++) {
    if (setCards(state, i).length > 0) return i;
  }
  return state.settings.finale && !state.finaleDrawn ? 'finale' : null;
}

// ─── Actions ──────────────────────────────────────────────────────────────────

/**
 * Apply `action` from `seat`. Actions:
 *   { type: 'rps', hand }
 *   { type: 'draw' } { type: 'flip' }
 *   { type: 'done', target }       target = answering seat, or 'together'
 *   { type: 'pass', target }       target = self (pass) or the answerer (let them skip)
 *   { type: 'undo' }
 *   { type: 'timer', target }      start / pause / resume; target = seat or 'shared'
 *   { type: 'sticker', emoji }     emoji from STICKERS, or null to remove
 *   { type: 'propose', kind }      kind = 'moveOn' | 'wrapUp' | 'restart'
 *   { type: 'respond', accept }    answer the other person's proposal
 *   { type: 'cancel' }             withdraw your own proposal
 *   { type: 'color', color }       change your colour (any time; not one already taken)
 *   { type: 'finish' }             show the end table once the cards run out
 *
 * Wrapping up (agreed by both, any time during play) counts every card not
 * yet answered as passed and goes to the end table, or to the ending first
 * when the room has one and it hasn't come up yet. See wrapUpPlan.
 *
 * The eye-contact ending is chosen by whoever creates the room
 * (createRoom({ finale })) and can't be changed afterwards.
 */
export function applyAction(state, seat, action, now) {
  if (!action || typeof action.type !== 'string') fail('BAD_ACTION');
  if (!isSeat(state, seat)) fail('NOT_SEATED');
  const handler = HANDLERS[action.type];
  if (!handler) fail('BAD_ACTION');
  const next = structuredClone(state);
  handler(next, seat, action, now);
  touch(next, now);
  return next;
}

const HANDLERS = {
  rps(state, seat, { hand }, now) {
    if (state.phase !== 'rps') fail('WRONG_PHASE');
    if (!HANDS.includes(hand)) fail('BAD_HAND');
    if (state.rps.picks[seat]) fail('ALREADY_PICKED');
    state.rps.picks[seat] = hand;
    if (Object.keys(state.rps.picks).length < state.seats.length) return;

    const picks = state.rps.picks;
    const winner = rpsWinner(picks);
    state.rps.reveal = { round: state.rps.round, picks: { ...picks }, winner, at: now };
    state.rps.picks = {};
    if (winner === null) {
      state.rps.round += 1;
    } else {
      state.phase = 'play';
      state.drawer = winner;
    }
  },

  draw(state, seat, _action, now) {
    if (state.phase !== 'play') fail('WRONG_PHASE');
    if (state.proposal) fail('PROPOSAL_PENDING');
    if (nextDrawer(state) !== seat) fail('NOT_YOUR_DRAW');
    const upcoming = upcomingCard(state);
    if (!upcoming) fail('NO_CARDS');
    finalizeCurrent(state);

    const card = cardById(upcoming.cardId);
    if (upcoming.setIdx === 'finale') {
      state.finaleDrawn = true;
    } else {
      state.setIdx = upcoming.setIdx;
      state.sets[upcoming.setIdx].next += 1;
    }
    state.drawer = seat;
    state.current = {
      cardId: card.id,
      set: upcoming.setIdx,
      drawer: seat,
      mode: cardMode(card),
      flipped: false,
      drawnAt: now,
      flippedAt: null,
      resolved: false,
      resolvedAt: null,
      order: answerOrder(state, seat),
      status: {},
      active: null,
      lastAnswerer: seat,
      timers: null,
      stickers: {},
      undo: [],
    };
  },

  flip(state, seat, _action, now) {
    const cur = requireCurrent(state);
    if (cur.drawer !== seat) fail('NOT_YOUR_CARD');
    if (cur.flipped) fail('ALREADY_FLIPPED');
    const card = cardById(cur.cardId);
    cur.flipped = true;
    cur.flippedAt = now;
    if (state.startedAt === null) state.startedAt = now;

    if (cur.mode === 'together') {
      for (const s of cur.order) cur.status[s] = 'answering';
      cur.active = null;
    } else {
      cur.order.forEach((s, i) => { cur.status[s] = i === 0 ? 'answering' : 'waiting'; });
      cur.active = cur.order[0];
    }
    if (card.timer) {
      const make = () => ({ ms: card.timer.ms, acc: 0, at: null });
      cur.timers = {};
      if (card.timer.type === 'shared') cur.timers.shared = make();
      else for (const s of cur.order) cur.timers[s] = make();
    }
  },

  done(state, seat, { target }, now) {
    const cur = requireOpenCard(state);
    if (cur.mode === 'together') {
      if (target !== 'together') fail('STALE');
      if (!cur.order.some((s) => cur.status[s] === 'answering')) fail('STALE');
      pushUndo(cur, { type: 'done', seat: 'together', by: seat });
      for (const s of cur.order) if (cur.status[s] === 'answering') cur.status[s] = 'answered';
      stopTimer(cur, 'shared', now);
      resolveIfFinished(cur, now);
      return;
    }
    // `target` guards against double taps: both people may press at once.
    if (target !== cur.active) fail('STALE');
    pushUndo(cur, { type: 'done', seat: target, by: seat });
    cur.status[target] = 'answered';
    cur.lastAnswerer = target;
    stopTimer(cur, target, now);
    advance(cur, now);
  },

  pass(state, seat, { target }, now) {
    const cur = requireOpenCard(state);
    if (!isSeat(state, target)) fail('BAD_TARGET');
    const status = cur.status[target];
    if (target === seat) {
      if (status !== 'waiting' && status !== 'answering') fail('STALE');
      pushUndo(cur, { type: 'pass', seat: target, by: seat });
    } else {
      // "Let them skip" — only for someone who is answering right now.
      if (status !== 'answering') fail('STALE');
      pushUndo(cur, { type: 'letoff', seat: target, by: seat });
    }
    cur.status[target] = 'passed';
    if (cur.mode === 'together') {
      resolveIfFinished(cur, now);
      if (cur.resolved) stopTimer(cur, 'shared', now);
      return;
    }
    if (cur.active === target) {
      stopTimer(cur, target, now);
      advance(cur, now);
    } else {
      resolveIfFinished(cur, now);
    }
  },

  undo(state) {
    const cur = state.current;
    if (!cur || !cur.undo.length) fail('NOTHING_TO_UNDO');
    const { snapshot } = cur.undo.pop();
    Object.assign(cur, snapshot);
  },

  timer(state, seat, { target }, now) {
    const cur = requireCurrent(state);
    if (!cur.flipped || !cur.timers) fail('NO_TIMER');
    const key = target === 'shared' ? 'shared' : target;
    const t = cur.timers[key];
    if (!t) fail('NO_TIMER');
    if (t.at !== null) {
      // Running → pause. Either person can pause.
      t.acc += now - t.at;
      t.at = null;
      return;
    }
    if (cur.resolved) fail('STALE');
    if (t.acc === 0 && key !== 'shared') {
      // First start: only the person answering taps Start, and only on their turn.
      if (seat !== key) fail('NOT_YOUR_TIMER');
      if (cur.status[key] !== 'answering') fail('STALE');
    } else if (key !== 'shared' && cur.status[key] !== 'answering') {
      fail('STALE');
    }
    t.at = now;
  },

  sticker(state, seat, { emoji }) {
    const cur = requireCurrent(state);
    if (!cur.flipped) fail('NOT_FLIPPED');
    if (emoji === null || emoji === undefined) {
      delete cur.stickers[seat];
      return;
    }
    if (!STICKER_SET.has(emoji)) fail('BAD_STICKER');
    cur.stickers[seat] = emoji;
  },

  propose(state, seat, { kind }) {
    if (state.proposal) fail('PROPOSAL_PENDING');
    if (kind === 'moveOn') {
      if (!canProposeMoveOn(state)) fail('CANNOT_MOVE_ON');
    } else if (kind === 'wrapUp') {
      if (!wrapUpPlan(state)) fail('CANNOT_WRAP_UP');
    } else if (kind === 'restart') {
      if (state.phase !== 'done') fail('WRONG_PHASE');
    } else {
      fail('BAD_ACTION');
    }
    state.proposal = { kind, by: seat };
  },

  respond(state, seat, { accept }, now) {
    const p = state.proposal;
    if (!p) fail('NO_PROPOSAL');
    if (p.by === seat) fail('OWN_PROPOSAL');
    state.proposal = null;
    if (!accept) return;
    if (p.kind === 'moveOn') moveOn(state);
    else if (p.kind === 'wrapUp') wrapUp(state, now);
    else if (p.kind === 'restart') restart(state, now);
  },

  cancel(state, seat) {
    if (!state.proposal) fail('NO_PROPOSAL');
    if (state.proposal.by !== seat) fail('NOT_YOUR_PROPOSAL');
    state.proposal = null;
  },

  color(state, seat, { color }) {
    if (!COLOR_IDS.has(color)) fail('BAD_COLOR');
    if (state.seats.some((s, i) => i !== seat && s.color === color)) fail('COLOR_TAKEN');
    state.seats[seat].color = color;
  },

  finish(state, _seat, _action, now) {
    if (!isOutOfCards(state)) fail('CARDS_LEFT');
    if (state.proposal) fail('PROPOSAL_PENDING');
    finalizeCurrent(state);
    state.phase = 'done';
    state.finishedAt = now;
  },
};

function rpsWinner(picks) {
  const seats = Object.keys(picks).map(Number);
  if (seats.length !== 2) return null; // group RPS isn't designed yet; treat as a tie
  const [a, b] = seats;
  if (picks[a] === picks[b]) return null;
  return BEATS[picks[a]] === picks[b] ? a : b;
}

function requireCurrent(state) {
  if (state.phase !== 'play') fail('WRONG_PHASE');
  if (!state.current) fail('NO_CARD');
  return state.current;
}

function requireOpenCard(state) {
  const cur = requireCurrent(state);
  if (!cur.flipped) fail('NOT_FLIPPED');
  if (cur.resolved) fail('STALE');
  return cur;
}

function pushUndo(cur, label) {
  const snapshot = {
    status: { ...cur.status },
    active: cur.active,
    lastAnswerer: cur.lastAnswerer,
    resolved: cur.resolved,
    resolvedAt: cur.resolvedAt,
    timers: cur.timers ? structuredClone(cur.timers) : null,
  };
  cur.undo.push({ label, snapshot });
}

function stopTimer(cur, key, now) {
  const t = cur.timers && cur.timers[key];
  if (t && t.at !== null) {
    t.acc += now - t.at;
    t.at = null;
  }
}

/** Hand the turn to the next person still waiting, or resolve the card. */
function advance(cur, now) {
  const nextUp = cur.order.find((s) => cur.status[s] === 'waiting');
  if (nextUp === undefined) {
    cur.active = null;
    resolveIfFinished(cur, now);
    return;
  }
  cur.status[nextUp] = 'answering';
  cur.active = nextUp;
}

function resolveIfFinished(cur, now) {
  const finished = cur.order.every((s) => cur.status[s] === 'answered' || cur.status[s] === 'passed');
  if (!finished) return;
  cur.resolved = true;
  cur.resolvedAt = now;
  cur.active = null;
}

/** Move a resolved card from the middle of the table into history. */
function finalizeCurrent(state) {
  const cur = state.current;
  if (!cur) return;
  if (!cur.resolved) fail('CARD_IN_PLAY');
  state.drawer = nextDrawer(state);
  state.played.push({
    cardId: cur.cardId,
    set: cur.set,
    drawer: cur.drawer,
    status: { ...cur.status },
    stickers: { ...cur.stickers },
    drawnAt: cur.drawnAt,
    resolvedAt: cur.resolvedAt,
  });
  state.current = null;
}

function moveOn(state) {
  if (state.current) finalizeCurrent(state);
  const from = currentSetForMoveOn(state);
  if (from === null) return;
  const ids = setCards(state, from);
  const entry = state.sets[from];
  entry.skipped = entry.skipped.concat(ids.slice(entry.next));
  entry.next = ids.length;
  // Point at the next set with cards; if there is none, the next draw is the
  // ending (moveOnTarget only allows that when the ending is switched on).
  let to = from + 1;
  while (to < SET_COUNT && setCards(state, to).length === 0) to += 1;
  state.setIdx = Math.min(to, SET_COUNT - 1);
}

function wrapUp(state, now) {
  if (state.phase !== 'play') return;
  // The plan is null if the last card finished while the proposal was open;
  // then this just shows the table, same as "finish".
  const plan = wrapUpPlan(state) || { cards: 0, ending: null };
  const wrapped = state.wrapped || []; // rooms from before wrap-up existed have no list
  const cur = state.current;
  if (cur && !cur.flipped) {
    // Nobody has read it yet, so it goes back with the rest of its set.
    // The same person draws next if the ending is still to come.
    wrapped.push({ cardId: cur.cardId, set: cur.set });
    state.current = null;
  } else if (cur) {
    if (!cur.resolved) {
      for (const s of cur.order) if (cur.status[s] !== 'answered') cur.status[s] = 'passed';
      for (const key of Object.keys(cur.timers || {})) stopTimer(cur, key, now);
      cur.resolved = true;
      cur.resolvedAt = now;
      cur.active = null;
    }
    finalizeCurrent(state);
  }
  for (let i = 0; i < SET_COUNT; i++) {
    const ids = setCards(state, i);
    const entry = state.sets[i];
    for (const cardId of ids.slice(entry.next)) wrapped.push({ cardId, set: i });
    entry.next = ids.length;
  }
  if (plan.ending === 'pass' && !state.finaleDrawn) {
    wrapped.push({ cardId: DECK.finale.id, set: 'finale' });
    state.finaleDrawn = true;
  }
  state.wrapped = wrapped;
  if (upcomingCard(state) === null) {
    state.phase = 'done';
    state.finishedAt = now;
  }
}

function restart(state, now) {
  const fresh = createRoom({ code: state.code, now, finale: state.settings.finale });
  fresh.createdAt = state.createdAt;
  fresh.seats = state.seats;
  fresh.settings = state.settings;
  fresh.phase = 'rps';
  fresh.seq = state.seq;
  Object.assign(state, fresh);
}

// ─── Public view ──────────────────────────────────────────────────────────────

/**
 * State as sent to browsers: undo snapshots replaced by a count and a label,
 * and rock-paper-scissors picks reduced to "has picked" until the reveal.
 */
export function publicView(state) {
  const view = structuredClone(state);
  view.rps.picks = Object.fromEntries(Object.keys(view.rps.picks).map((seat) => [seat, true]));
  if (view.current) {
    const stack = view.current.undo;
    view.current.undoCount = stack.length;
    view.current.undoLabel = stack.length ? stack[stack.length - 1].label : null;
    delete view.current.undo;
  }
  return view;
}

/** Remaining milliseconds on a timer (negative = overtime). */
export function timerRemaining(t, now) {
  const elapsed = t.acc + (t.at !== null ? now - t.at : 0);
  return t.ms - elapsed;
}
