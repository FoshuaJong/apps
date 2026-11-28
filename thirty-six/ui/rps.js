// Rock, paper, scissors to decide who draws first. Picks stay hidden by the
// server until both are in; then both screens play the same 3-2-1 shake and
// reveal before the table opens.

import { HANDS } from '../rules.js';
import { animate, h, setText, toggle, wait } from './dom.js';
import { sfx } from './sound.js';

const HAND_EMOJI = { rock: '✊', paper: '✋', scissors: '✌️' };
const HAND_LABEL = { rock: 'Rock', paper: 'Paper', scissors: 'Scissors' };

export class RpsPanel {
  /**
   * @param {object} deps
   * @param {(action: object) => void} deps.act
   * @param {(on: boolean) => void} deps.setHold  keep the panel up during the reveal
   */
  constructor(deps) {
    this.deps = deps;
    this.myPick = null;
    this.pending = false; // sent a pick the server hasn't confirmed yet
    this.seenReveal = undefined;
    this.animating = false;

    this.title = h('h2', { class: 'panel-title', text: 'Rock, paper, scissors' });
    this.sub = h('p', { class: 'panel-sub', text: 'Winner draws the first card.' });
    this.buttons = HANDS.map((hand) => h('button', {
      class: 'hand-btn',
      dataset: { anchor: `rps-${hand}` },
      attrs: { 'aria-label': HAND_LABEL[hand] },
      on: { click: () => this.pick(hand) },
    }, h('span', { class: 'emoji hand', text: HAND_EMOJI[hand] }), h('span', { class: 'hand-label', text: HAND_LABEL[hand] })));
    this.picker = h('div', { class: 'hands' }, this.buttons);
    this.status = h('p', { class: 'panel-status' });

    this.leftHand = h('span', { class: 'emoji duel-hand left', text: '✊' });
    this.rightHand = h('span', { class: 'emoji duel-hand right', text: '✊' });
    this.count = h('span', { class: 'duel-count' });
    this.duel = h('div', { class: 'duel', hidden: true }, this.leftHand, this.count, this.rightHand);
    this.result = h('p', { class: 'duel-result' });

    this.el = h('div', { class: 'rps-panel' }, this.title, this.sub, this.picker, this.duel, this.status, this.result);
  }

  pick(hand) {
    if (this.myPick || this.animating) return;
    this.myPick = hand;
    this.pending = true;
    sfx.tick();
    this.deps.act({ type: 'rps', hand });
    this.render();
  }

  update(view, you) {
    this.view = view;
    this.you = you;
    const reveal = view.rps.reveal;
    const key = reveal ? `${reveal.at}` : null;
    if (this.seenReveal === undefined) {
      this.seenReveal = key; // first sight: don't replay an old reveal
    } else if (key !== this.seenReveal) {
      this.seenReveal = key;
      this.pending = false; // the round we picked in is over
      if (reveal) this.playReveal(reveal);
    }
    // Keep our highlighted hand only while the server has it (or is about to).
    if (view.rps.picks[you]) this.pending = false;
    else if (!this.pending) this.myPick = null;
    this.render();
  }

  render() {
    if (!this.view || this.animating) return;
    const v = this.view;
    const you = this.you;
    const otherSeat = you === 0 ? 1 : 0;
    const other = v.seats[otherSeat];
    const iPicked = Boolean(v.rps.picks[you]) || Boolean(this.myPick);
    this.duel.hidden = true;
    this.picker.hidden = false;
    this.buttons.forEach((btn, i) => {
      toggle(btn, 'chosen', this.myPick === HANDS[i]);
      btn.disabled = iPicked;
    });
    let status;
    if (!iPicked) status = v.rps.round > 1 ? 'Tie! Pick again.' : 'Pick one.';
    else if (other && v.rps.picks[otherSeat]) status = 'Both picked...';
    else status = `Waiting for ${other ? other.name : 'them'} to pick...`;
    setText(this.status, status);
    setText(this.result, '');
  }

  async playReveal(reveal) {
    const v = this.view;
    const seats = v.seats;
    this.animating = true;
    this.deps.setHold(true);
    this.picker.hidden = true;
    this.duel.hidden = false;
    setText(this.status, '');
    setText(this.result, '');
    this.leftHand.textContent = '✊';
    this.rightHand.textContent = '✊';
    this.leftHand.style.setProperty('--pc', seatColor(seats, 0));
    this.rightHand.style.setProperty('--pc', seatColor(seats, 1));

    for (const n of ['3', '2', '1']) {
      setText(this.count, n);
      sfx.tick();
      const shake = [
        { transform: 'translateY(0) rotate(0deg)' },
        { transform: 'translateY(-26px) rotate(-8deg)', offset: 0.45 },
        { transform: 'translateY(0) rotate(0deg)' },
      ];
      await Promise.all([
        animate(this.leftHand, shake, { duration: 420, easing: 'ease-in-out' }),
        animate(this.rightHand, shake, { duration: 420, easing: 'ease-in-out' }),
        wait(460),
      ]);
    }
    this.leftHand.textContent = HAND_EMOJI[reveal.picks[0]];
    this.rightHand.textContent = HAND_EMOJI[reveal.picks[1]];
    setText(this.count, '');
    sfx.reveal();
    const pop = [{ transform: 'scale(0.6)' }, { transform: 'scale(1.18)', offset: 0.6 }, { transform: 'scale(1)' }];
    animate(this.leftHand, pop, { duration: 360, easing: 'cubic-bezier(.3,1.4,.5,1)' });
    animate(this.rightHand, pop, { duration: 360, easing: 'cubic-bezier(.3,1.4,.5,1)' });

    if (reveal.winner === null) {
      setText(this.result, 'Tie! Go again.');
      await wait(1500);
      this.myPick = null;
    } else {
      const winner = seats[reveal.winner];
      toggle(this.leftHand, 'lost', reveal.winner !== 0);
      toggle(this.rightHand, 'lost', reveal.winner !== 1);
      setText(this.result, reveal.winner === this.you ? 'You draw first!' : `${winner ? winner.name : 'They'} draws first!`);
      await wait(1700);
      toggle(this.leftHand, 'lost', false);
      toggle(this.rightHand, 'lost', false);
    }
    this.animating = false;
    this.deps.setHold(false);
    this.render();
  }
}

function seatColor(seats, i) {
  const s = seats[i];
  return s ? `var(--c-${s.color})` : 'currentColor';
}
