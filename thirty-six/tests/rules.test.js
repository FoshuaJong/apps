// Run from the repo root:  node --test thirty-six/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DECK } from '../deck.js';
import {
  addSeat, applyAction, cardById, cardText, cleanName, createRoom, isOutOfCards,
  nextDrawer, publicView, RuleError, setCards, STICKERS, textSegments, timerRemaining,
  canProposeMoveOn, canProposeWrapUp, moveOnTarget, upcomingCard, wrapUpPlan,
} from '../rules.js';

const T0 = 1_700_000_000_000;

function seated({ finale = false } = {}) {
  let state = createRoom({ code: 'ABC234', now: T0, finale });
  state = addSeat(state, { name: 'Joshua', color: 'sky' }, T0).state;
  state = addSeat(state, { name: 'Hana', color: 'pink' }, T0).state;
  return state;
}

function act(state, seat, action, now = T0) {
  return applyAction(state, seat, action, now);
}

function throwsCode(fn, code) {
  assert.throws(fn, (err) => err instanceof RuleError && err.code === code, `expected ${code}`);
}

/** Seated room where seat `winner` won rock-paper-scissors. */
function playing(winner = 0, opts) {
  let s = seated(opts);
  const hands = winner === 0 ? ['rock', 'scissors'] : ['scissors', 'rock'];
  s = act(s, 0, { type: 'rps', hand: hands[0] });
  s = act(s, 1, { type: 'rps', hand: hands[1] });
  return s;
}

/** Draw + flip + both answer, in whatever mode the card uses. */
function playCard(s, now = T0) {
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' }, now);
  s = act(s, drawer, { type: 'flip' }, now);
  if (s.current.mode === 'together') return act(s, 0, { type: 'done', target: 'together' }, now);
  while (!s.current.resolved) s = act(s, 0, { type: 'done', target: s.current.active }, now);
  return s;
}

// ─── Deck ─────────────────────────────────────────────────────────────────────

test('deck has 36 numbered questions in three sets of twelve', () => {
  const cards = DECK.sets.flatMap((set) => set.cards);
  assert.equal(cards.length, 36);
  assert.deepEqual(cards.map((c) => c.n), Array.from({ length: 36 }, (_, i) => i + 1));
  assert.equal(new Set(cards.map((c) => c.id)).size, 36);
  DECK.sets.forEach((set) => assert.equal(set.cards.length, 12));
});

test('deck wording is neutral: no partner, no him-or-her, names only where approved', () => {
  const all = [...DECK.sets.flatMap((s) => s.cards), DECK.finale];
  for (const card of all) {
    assert.doesNotMatch(card.text, /partner/i, `card ${card.id}`);
    assert.doesNotMatch(card.text, /him or her|he or she/i, `card ${card.id}`);
  }
  const named = all.filter((c) => c.text.includes('{other}')).map((c) => c.n);
  assert.deepEqual(named, [8, 11, 27, 28, 29, 31, 36]);
  assert.equal(cardById('q22').mode, 'together');
  assert.equal(cardById('q11').timer.type, 'each');
  assert.equal(DECK.finale.timer.type, 'shared');
  assert.match(cardById('q25').text, /here right now/);
});

test('card text fills names, or falls back to neutral wording', () => {
  const q36 = cardById('q36');
  assert.equal(
    cardText(q36, 'Hana'),
    'Share a personal problem and ask Hana’s advice on how they might handle it. Also, ask Hana to reflect back to you how you seem to be feeling about the problem you have chosen.',
  );
  assert.match(cardText(q36), /ask the other person’s advice/);
  assert.deepEqual(textSegments('Tell {other} what you like about them.'), [
    { text: 'Tell ' }, { name: true }, { text: ' what you like about them.' },
  ]);
});

// ─── Seating ──────────────────────────────────────────────────────────────────

test('names are cleaned and validated', () => {
  assert.equal(cleanName('  Jo​shua   Fong  '), 'Joshua Fong');
  assert.equal(cleanName('a'.repeat(40)).length, 20);
  assert.equal(cleanName('‮evil'), 'evil');
  assert.equal(cleanName(42), '');
});

test('seating enforces names, colours and two seats, then starts rock-paper-scissors', () => {
  let s = createRoom({ code: 'ABC234', now: T0 });
  throwsCode(() => addSeat(s, { name: '   ', color: 'sky' }, T0), 'NAME_REQUIRED');
  throwsCode(() => addSeat(s, { name: 'Jo', color: 'beige' }, T0), 'BAD_COLOR');
  const first = addSeat(s, { name: 'Joshua', color: 'sky' }, T0);
  assert.equal(first.seat, 0);
  assert.equal(first.state.phase, 'lobby');
  s = first.state;
  throwsCode(() => addSeat(s, { name: 'joshua', color: 'pink' }, T0), 'NAME_TAKEN');
  throwsCode(() => addSeat(s, { name: 'Hana', color: 'sky' }, T0), 'COLOR_TAKEN');
  s = addSeat(s, { name: 'Hana', color: 'pink' }, T0).state;
  assert.equal(s.phase, 'rps');
  throwsCode(() => addSeat(s, { name: 'Sam', color: 'mint' }, T0), 'GAME_STARTED');
});

// ─── Rock-paper-scissors ──────────────────────────────────────────────────────

test('rock-paper-scissors: a tie replays, a win picks the first drawer', () => {
  let s = seated();
  s = act(s, 0, { type: 'rps', hand: 'rock' });
  throwsCode(() => act(s, 0, { type: 'rps', hand: 'paper' }), 'ALREADY_PICKED');
  s = act(s, 1, { type: 'rps', hand: 'rock' });
  assert.equal(s.phase, 'rps');
  assert.equal(s.rps.reveal.winner, null);
  assert.equal(s.rps.round, 2);
  assert.deepEqual(s.rps.picks, {});

  s = act(s, 0, { type: 'rps', hand: 'scissors' });
  s = act(s, 1, { type: 'rps', hand: 'paper' });
  assert.equal(s.phase, 'play');
  assert.equal(s.rps.reveal.winner, 0);
  assert.equal(nextDrawer(s), 0);
  throwsCode(() => act(s, 0, { type: 'rps', hand: 'rock' }), 'WRONG_PHASE');
});

// ─── Turns ────────────────────────────────────────────────────────────────────

test('drawer reads and answers first, the other person second, then the draw alternates', () => {
  let s = playing(1);
  throwsCode(() => act(s, 0, { type: 'draw' }), 'NOT_YOUR_DRAW');
  s = act(s, 1, { type: 'draw' });
  assert.equal(s.current.cardId, 'q1');
  assert.equal(s.current.flipped, false);
  throwsCode(() => act(s, 0, { type: 'flip' }), 'NOT_YOUR_CARD');
  throwsCode(() => act(s, 1, { type: 'done', target: 1 }), 'NOT_FLIPPED');
  s = act(s, 1, { type: 'flip' });
  assert.equal(s.current.active, 1);
  assert.deepEqual(s.current.status, { 1: 'answering', 0: 'waiting' });
  throwsCode(() => act(s, 1, { type: 'draw' }), 'NOT_YOUR_DRAW');

  // Either person can tap done for whoever is answering.
  s = act(s, 0, { type: 'done', target: 1 });
  assert.equal(s.current.active, 0);
  // A second tap for the same person (both pressed at once) is stale.
  throwsCode(() => act(s, 1, { type: 'done', target: 1 }), 'STALE');
  s = act(s, 0, { type: 'done', target: 0 });
  assert.equal(s.current.resolved, true);
  assert.equal(nextDrawer(s), 0);

  s = act(s, 0, { type: 'draw' });
  assert.equal(s.current.cardId, 'q2');
  assert.equal(s.played.length, 1);
  assert.equal(s.played[0].cardId, 'q1');
});

test('a full game plays every card in order and alternates drawers', () => {
  let s = playing(0);
  const drawers = [];
  while (upcomingCard(s)) {
    drawers.push(nextDrawer(s));
    s = playCard(s);
  }
  assert.ok(isOutOfCards(s));
  s = act(s, 1, { type: 'finish' }, T0 + 1000);
  assert.equal(s.phase, 'done');
  assert.equal(s.played.length, 36);
  assert.deepEqual(s.played.map((p) => p.cardId), DECK.sets.flatMap((set) => set.cards.map((c) => c.id)));
  assert.deepEqual(drawers, Array.from({ length: 36 }, (_, i) => i % 2));
  throwsCode(() => act(s, 0, { type: 'draw' }), 'WRONG_PHASE');
});

test('cannot finish while cards remain or a card is still being answered', () => {
  let s = playing(0);
  throwsCode(() => act(s, 0, { type: 'finish' }), 'CARDS_LEFT');
});

// ─── Passing ──────────────────────────────────────────────────────────────────

test('one person can pass while the other answers; the draw still alternates', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  s = act(s, 0, { type: 'pass', target: 0 }); // drawer passes on their own answer
  assert.equal(s.current.status[0], 'passed');
  assert.equal(s.current.active, 1);
  s = act(s, 1, { type: 'done', target: 1 });
  assert.equal(s.current.resolved, true);
  assert.equal(nextDrawer(s), 1);
});

test('the person waiting can pass before their turn comes', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  s = act(s, 1, { type: 'pass', target: 1 });
  assert.equal(s.current.active, 0);
  s = act(s, 0, { type: 'done', target: 0 });
  assert.equal(s.current.resolved, true);
});

test('the listener can let the answerer skip, but only while they are answering', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  throwsCode(() => act(s, 0, { type: 'pass', target: 1 }), 'STALE'); // Hana is only waiting
  s = act(s, 1, { type: 'pass', target: 0 });
  assert.equal(s.current.status[0], 'passed');
  assert.equal(publicView(s).current.undoLabel.type, 'letoff');
});

test('if both pass, nobody answered, so the same drawer draws again', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  s = act(s, 0, { type: 'pass', target: 0 });
  s = act(s, 1, { type: 'pass', target: 1 });
  assert.equal(s.current.resolved, true);
  assert.equal(nextDrawer(s), 0);
  s = act(s, 0, { type: 'draw' });
  assert.equal(s.played[0].status[0], 'passed');
  assert.equal(s.played[0].status[1], 'passed');
});

// ─── Undo ─────────────────────────────────────────────────────────────────────

test('undo steps back through the current card, including after it resolves', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  throwsCode(() => act(s, 0, { type: 'undo' }), 'NOTHING_TO_UNDO'); // the flip is the floor
  s = act(s, 1, { type: 'pass', target: 0 }); // Hana lets Joshua skip
  s = act(s, 1, { type: 'done', target: 1 });
  assert.equal(s.current.resolved, true);
  assert.equal(publicView(s).current.undoCount, 2);

  // Joshua decides he does want to answer: undo twice, by either person.
  s = act(s, 0, { type: 'undo' });
  assert.equal(s.current.resolved, false);
  assert.equal(s.current.active, 1);
  s = act(s, 1, { type: 'undo' });
  assert.equal(s.current.active, 0);
  assert.equal(s.current.status[0], 'answering');
  assert.equal(publicView(s).current.undoCount, 0);
});

test('undo is not possible once the next card is drawn', () => {
  let s = playing(0);
  s = playCard(s);
  s = act(s, 1, { type: 'draw' });
  throwsCode(() => act(s, 0, { type: 'undo' }), 'NOTHING_TO_UNDO');
  assert.equal(s.played.length, 1);
});

test('stickers survive undo', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  s = act(s, 0, { type: 'done', target: 0 });
  s = act(s, 1, { type: 'sticker', emoji: '🔥' });
  s = act(s, 0, { type: 'undo' });
  assert.equal(s.current.stickers[1], '🔥');
});

// ─── Together cards ───────────────────────────────────────────────────────────

test('together cards light up both people and resolve with one shared done', () => {
  let s = playing(0);
  for (let i = 0; i < 21; i++) s = playCard(s);
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' });
  assert.equal(s.current.cardId, 'q22');
  s = act(s, drawer, { type: 'flip' });
  assert.equal(s.current.mode, 'together');
  assert.equal(s.current.active, null);
  assert.deepEqual(Object.values(s.current.status), ['answering', 'answering']);
  throwsCode(() => act(s, 0, { type: 'done', target: 0 }), 'STALE');
  s = act(s, 1, { type: 'pass', target: 1 }); // one sits it out
  assert.equal(s.current.resolved, false);
  s = act(s, 0, { type: 'done', target: 'together' });
  assert.equal(s.current.resolved, true);
  assert.equal(s.current.status[0], 'answered');
  assert.equal(s.current.status[1], 'passed');
});

// ─── Timers ───────────────────────────────────────────────────────────────────

test('Q11 timers: the answerer starts theirs, either pauses, done readies the next', () => {
  let s = playing(0);
  for (let i = 0; i < 10; i++) s = playCard(s);
  s = act(s, 0, { type: 'draw' });
  assert.equal(s.current.cardId, 'q11');
  s = act(s, 0, { type: 'flip' });
  assert.deepEqual(Object.keys(s.current.timers).sort(), ['0', '1']);
  throwsCode(() => act(s, 1, { type: 'timer', target: 0 }), 'NOT_YOUR_TIMER');
  throwsCode(() => act(s, 1, { type: 'timer', target: 1 }), 'STALE'); // Hana isn't answering yet

  s = act(s, 0, { type: 'timer', target: 0 }, T0);
  s = act(s, 1, { type: 'timer', target: 0 }, T0 + 60_000); // Hana pauses it
  assert.equal(timerRemaining(s.current.timers[0], T0 + 90_000), 180_000);
  s = act(s, 1, { type: 'timer', target: 0 }, T0 + 90_000); // and resumes
  assert.equal(timerRemaining(s.current.timers[0], T0 + 300_000), -30_000); // overtime

  s = act(s, 0, { type: 'done', target: 0 }, T0 + 300_000);
  assert.equal(s.current.timers[0].at, null);
  assert.equal(s.current.timers[1].at, null); // ready, not started
  s = act(s, 1, { type: 'timer', target: 1 }, T0 + 301_000);
  assert.equal(timerRemaining(s.current.timers[1], T0 + 302_000), 239_000);
});

// ─── Moving on ────────────────────────────────────────────────────────────────

test('moving on needs both people and skips the rest of the set', () => {
  let s = playing(0);
  s = playCard(s);
  s = playCard(s);
  assert.ok(canProposeMoveOn(s));
  assert.equal(moveOnTarget(s), 1);
  s = act(s, 1, { type: 'propose', kind: 'moveOn' });
  throwsCode(() => act(s, 0, { type: 'draw' }), 'PROPOSAL_PENDING');
  throwsCode(() => act(s, 1, { type: 'respond', accept: true }), 'OWN_PROPOSAL');
  s = act(s, 0, { type: 'respond', accept: false });
  assert.equal(s.proposal, null);

  s = act(s, 1, { type: 'propose', kind: 'moveOn' });
  s = act(s, 0, { type: 'respond', accept: true });
  assert.equal(s.setIdx, 1);
  assert.deepEqual(s.sets[0].skipped, setCards(s, 0).slice(2));
  assert.equal(nextDrawer(s), 0); // card 2 was drawn by Hana, so it's Joshua's turn
  s = act(s, 0, { type: 'draw' });
  assert.equal(s.current.cardId, 'q13');
});

test('cannot move on mid-card, or once a set has run out', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  throwsCode(() => act(s, 0, { type: 'propose', kind: 'moveOn' }), 'CANNOT_MOVE_ON');
  s = act(s, 0, { type: 'flip' });
  s = act(s, 0, { type: 'done', target: 0 });
  s = act(s, 0, { type: 'done', target: 1 });
  for (let i = 0; i < 11; i++) s = playCard(s);
  assert.equal(canProposeMoveOn(s), false); // Set I is finished; next draw opens Set II
});

test('the proposer can cancel', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'propose', kind: 'moveOn' });
  throwsCode(() => act(s, 1, { type: 'cancel' }), 'NOT_YOUR_PROPOSAL');
  s = act(s, 0, { type: 'cancel' });
  assert.equal(s.proposal, null);
});

// ─── The ending ───────────────────────────────────────────────────────────────

test('with the ending on, a shared-timer together card follows Set III', () => {
  let s = playing(0, { finale: true });
  for (let i = 0; i < 36; i++) s = playCard(s);
  assert.equal(isOutOfCards(s), false);
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' });
  assert.equal(s.current.cardId, 'finale');
  s = act(s, drawer, { type: 'flip' });
  assert.ok(s.current.timers.shared);
  s = act(s, 1 - drawer, { type: 'timer', target: 'shared' }, T0); // either can start it
  s = act(s, drawer, { type: 'done', target: 'together' }, T0 + 240_000);
  assert.equal(s.current.timers.shared.at, null);
  assert.ok(isOutOfCards(s));
  s = act(s, 0, { type: 'finish' });
  assert.equal(s.played.at(-1).set, 'finale');
});

test('moving on from Set III goes to the ending only when the room has one', () => {
  let off = playing(0, { finale: false });
  for (let i = 0; i < 25; i++) off = playCard(off);
  assert.equal(canProposeMoveOn(off), false);

  let on = playing(0, { finale: true });
  for (let i = 0; i < 25; i++) on = playCard(on);
  assert.equal(moveOnTarget(on), 'finale');
  on = act(on, 0, { type: 'propose', kind: 'moveOn' });
  on = act(on, 1, { type: 'respond', accept: true });
  assert.equal(upcomingCard(on).cardId, 'finale');
});

test('the ending is fixed when the room is created; players cannot toggle it', () => {
  const s = playing(0, { finale: true });
  throwsCode(() => act(s, 1, { type: 'finale', on: false }), 'BAD_ACTION');
  assert.equal(createRoom({ code: 'ABC234', now: T0 }).settings.finale, false);
});

// ─── Wrapping up ──────────────────────────────────────────────────────────────

function wrapUp(s, by = 0, now = T0) {
  s = act(s, by, { type: 'propose', kind: 'wrapUp' }, now);
  return act(s, 1 - by, { type: 'respond', accept: true }, now);
}

const ids = (s) => (s.wrapped || []).map((w) => w.cardId);

test('wrapping up needs both people, then every card left counts as passed', () => {
  let s = playing(0);
  for (let i = 0; i < 14; i++) s = playCard(s); // all of Set I, two of Set II
  assert.ok(canProposeWrapUp(s));
  assert.deepEqual(wrapUpPlan(s), { cards: 22, ending: null });

  s = act(s, 1, { type: 'propose', kind: 'wrapUp' }, T0 + 1000);
  throwsCode(() => act(s, 0, { type: 'draw' }), 'PROPOSAL_PENDING');
  throwsCode(() => act(s, 1, { type: 'propose', kind: 'moveOn' }), 'PROPOSAL_PENDING');
  s = act(s, 0, { type: 'respond', accept: false });
  assert.equal(s.phase, 'play');
  assert.deepEqual(s.wrapped, []);

  s = wrapUp(s, 1, T0 + 2000);
  assert.equal(s.phase, 'done');
  assert.equal(s.finishedAt, T0 + 2000);
  assert.equal(s.played.length, 14);
  assert.deepEqual(ids(s), [...setCards(s, 1).slice(2), ...setCards(s, 2)]);
  assert.deepEqual(s.wrapped[0], { cardId: 'q15', set: 1 });
  s.sets.forEach((entry, i) => assert.equal(entry.next, setCards(s, i).length));
  assert.equal(canProposeWrapUp(s), false);
});

test('wrapping up mid-card keeps the answers given and passes the rest', () => {
  let s = playing(0);
  for (let i = 0; i < 10; i++) s = playCard(s);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  assert.equal(s.current.cardId, 'q11');
  s = act(s, 0, { type: 'timer', target: 0 }, T0);
  s = act(s, 0, { type: 'done', target: 0 }, T0 + 60_000);
  s = act(s, 1, { type: 'timer', target: 1 }, T0 + 61_000);
  s = act(s, 0, { type: 'sticker', emoji: STICKERS[0] });
  s = wrapUp(s, 0, T0 + 90_000);

  assert.equal(s.phase, 'done');
  const q11 = s.played.at(-1);
  assert.equal(q11.cardId, 'q11');
  assert.deepEqual(q11.status, { 0: 'answered', 1: 'passed' });
  assert.equal(q11.stickers[0], STICKERS[0]);
  assert.equal(q11.resolvedAt, T0 + 90_000);
  assert.equal(ids(s)[0], 'q12');
  assert.equal(s.current, null);
});

test('a drawn card nobody has flipped goes back with the rest', () => {
  let s = playing(0);
  s = playCard(s);
  s = act(s, 1, { type: 'draw' });
  assert.equal(wrapUpPlan(s).cards, 35);
  s = wrapUp(s, 0);
  assert.equal(s.played.length, 1);
  assert.deepEqual(ids(s).slice(0, 2), ['q2', 'q3']);
  assert.equal(ids(s).length, 35);
});

test('with the ending on, wrapping up keeps it for last; wrapping up again passes it', () => {
  let s = playing(0, { finale: true });
  for (let i = 0; i < 5; i++) s = playCard(s);
  assert.deepEqual(wrapUpPlan(s), { cards: 31, ending: 'keep' });
  s = wrapUp(s);
  assert.equal(s.phase, 'play');
  assert.equal(ids(s).length, 31);
  assert.equal(upcomingCard(s).cardId, 'finale');
  assert.equal(nextDrawer(s), 1); // Joshua drew card 5, so it's Hana's turn
  assert.equal(canProposeMoveOn(s), false);

  // Only the ending is left now, so another wrap-up passes it.
  assert.deepEqual(wrapUpPlan(s), { cards: 0, ending: 'pass' });
  s = wrapUp(s, 1, T0 + 5000);
  assert.equal(s.phase, 'done');
  assert.deepEqual(s.wrapped.at(-1), { cardId: 'finale', set: 'finale' });
  assert.equal(s.finaleDrawn, true);
});

test('after wrapping up, the ending plays as normal and can be sat out', () => {
  let s = playing(0, { finale: true });
  s = playCard(s);
  s = wrapUp(s);
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' });
  assert.equal(s.current.cardId, 'finale');
  s = act(s, drawer, { type: 'flip' });
  s = act(s, 0, { type: 'pass', target: 0 });
  s = act(s, 1, { type: 'pass', target: 1 });
  assert.ok(isOutOfCards(s));
  assert.equal(canProposeWrapUp(s), false); // nothing left; "finish" shows the table
  s = act(s, 0, { type: 'finish' });
  assert.equal(s.phase, 'done');
  assert.deepEqual(s.played.at(-1).status, { 0: 'passed', 1: 'passed' });
  assert.ok(!ids(s).includes('finale'));
});

test('wrapping up while the ending is on the table passes whatever is left of it', () => {
  let s = playing(0, { finale: true });
  for (let i = 0; i < 36; i++) s = playCard(s);
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' });
  s = act(s, drawer, { type: 'flip' });
  s = act(s, 0, { type: 'timer', target: 'shared' }, T0);
  assert.deepEqual(wrapUpPlan(s), { cards: 0, ending: 'pass' });
  s = wrapUp(s, 0, T0 + 30_000);
  assert.equal(s.phase, 'done');
  const ending = s.played.at(-1);
  assert.equal(ending.cardId, 'finale');
  assert.deepEqual(ending.status, { 0: 'passed', 1: 'passed' });
  assert.deepEqual(s.wrapped, []);
});

test('wrapping up only happens during play, once there is something left', () => {
  throwsCode(() => act(seated(), 0, { type: 'propose', kind: 'wrapUp' }), 'CANNOT_WRAP_UP');
  let s = playing(0);
  assert.ok(canProposeWrapUp(s)); // even before the first card
  for (let i = 0; i < 36; i++) s = playCard(s);
  throwsCode(() => act(s, 0, { type: 'propose', kind: 'wrapUp' }), 'CANNOT_WRAP_UP');
  s = act(s, 0, { type: 'finish' });
  throwsCode(() => act(s, 0, { type: 'propose', kind: 'wrapUp' }), 'CANNOT_WRAP_UP');
});

test('if the last card finishes while a wrap-up is waiting, agreeing just shows the table', () => {
  let s = playing(0);
  for (let i = 0; i < 35; i++) s = playCard(s);
  const drawer = nextDrawer(s);
  s = act(s, drawer, { type: 'draw' });
  s = act(s, drawer, { type: 'flip' });
  s = act(s, 0, { type: 'propose', kind: 'wrapUp' });
  while (!s.current.resolved) s = act(s, 0, { type: 'done', target: s.current.active });
  s = act(s, 1, { type: 'respond', accept: true }, T0 + 1);
  assert.equal(s.phase, 'done');
  assert.equal(s.played.length, 36);
  assert.deepEqual(s.wrapped, []);
});

test('rooms saved before wrap-up existed can still wrap up', () => {
  let s = playing(0);
  s = playCard(s);
  delete s.wrapped;
  s = wrapUp(s);
  assert.equal(ids(s).length, 35);
});

test('starting over clears the wrapped-up cards', () => {
  let s = wrapUp(playing(0));
  s = act(s, 0, { type: 'propose', kind: 'restart' });
  s = act(s, 1, { type: 'respond', accept: true });
  assert.deepEqual(s.wrapped, []);
  assert.equal(s.phase, 'rps');
});

// ─── Colours ──────────────────────────────────────────────────────────────────

test('players can change colour during the game, but not to one already taken', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 1, { type: 'color', color: 'mint' });
  assert.equal(s.seats[1].color, 'mint');
  throwsCode(() => act(s, 0, { type: 'color', color: 'mint' }), 'COLOR_TAKEN');
  throwsCode(() => act(s, 0, { type: 'color', color: 'beige' }), 'BAD_COLOR');
  s = act(s, 0, { type: 'color', color: 'pink' }); // Hana's old colour is free again
  assert.equal(s.seats[0].color, 'pink');
  s = act(s, 0, { type: 'color', color: 'pink' }); // re-picking your own is fine
  assert.equal(s.current.cardId, 'q1'); // the game carries on untouched
});

// ─── Stickers ─────────────────────────────────────────────────────────────────

test('stickers: one per person per card, from the curated set, changeable until the next draw', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  throwsCode(() => act(s, 0, { type: 'sticker', emoji: '🔥' }), 'NOT_FLIPPED');
  s = act(s, 0, { type: 'flip' });
  throwsCode(() => act(s, 0, { type: 'sticker', emoji: '🍕' }), 'BAD_STICKER');
  s = act(s, 0, { type: 'sticker', emoji: STICKERS[0] });
  s = act(s, 0, { type: 'sticker', emoji: STICKERS[1] });
  s = act(s, 1, { type: 'sticker', emoji: STICKERS[2] });
  assert.deepEqual(s.current.stickers, { 0: STICKERS[1], 1: STICKERS[2] });
  s = act(s, 1, { type: 'sticker', emoji: null });
  assert.deepEqual(s.current.stickers, { 0: STICKERS[1] });
});

// ─── Restart, purity, view ────────────────────────────────────────────────────

test('start over needs both people and keeps seats and settings', () => {
  let s = playing(0, { finale: true });
  for (let i = 0; i < 37; i++) s = playCard(s);
  s = act(s, 0, { type: 'finish' });
  s = act(s, 1, { type: 'propose', kind: 'restart' });
  s = act(s, 0, { type: 'respond', accept: true }, T0 + 5);
  assert.equal(s.phase, 'rps');
  assert.equal(s.played.length, 0);
  assert.equal(s.seats.length, 2);
  assert.equal(s.settings.finale, true);
  assert.equal(s.code, 'ABC234');
});

test('applyAction never mutates its input', () => {
  const s = playing(0);
  const before = JSON.stringify(s);
  act(s, 0, { type: 'draw' });
  assert.equal(JSON.stringify(s), before);
});

test('unknown actions and seats are rejected', () => {
  const s = playing(0);
  throwsCode(() => act(s, 0, { type: 'nope' }), 'BAD_ACTION');
  throwsCode(() => act(s, 0, null), 'BAD_ACTION');
  throwsCode(() => act(s, 2, { type: 'draw' }), 'NOT_SEATED');
});

test('public view hides a rock-paper-scissors pick until both have picked', () => {
  let s = seated();
  s = act(s, 0, { type: 'rps', hand: 'paper' });
  assert.deepEqual(publicView(s).rps.picks, { 0: true });
  assert.equal(JSON.stringify(publicView(s)).includes('paper'), false);
  s = act(s, 1, { type: 'rps', hand: 'rock' });
  assert.equal(publicView(s).rps.reveal.picks[0], 'paper');
});

test('public view hides undo snapshots', () => {
  let s = playing(0);
  s = act(s, 0, { type: 'draw' });
  s = act(s, 0, { type: 'flip' });
  s = act(s, 0, { type: 'done', target: 0 });
  const view = publicView(s);
  assert.equal(view.current.undo, undefined);
  assert.equal(view.current.undoCount, 1);
  assert.deepEqual(view.current.undoLabel, { type: 'done', seat: 0, by: 0 });
});
