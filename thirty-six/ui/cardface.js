// Card text with live names. When the turn passes, each name is "erased and
// rewritten" letter by letter with a few sparkles. Only opacity and transform
// are animated, so it stays on the compositor and keeps a smooth frame rate.

import { NEUTRAL_OTHER } from '../deck.js';
import { textSegments } from '../rules.js';
import { animate, h, reducedMotion } from './dom.js';
import { sfx } from './sound.js';

const OUT_STAGGER = 26;
const IN_STAGGER = 40;

/** Font-size class by length, so long questions still fit the card. */
export function lengthClass(text) {
  const n = text.length;
  if (n < 70) return 'len-s';
  if (n < 130) return 'len-m';
  if (n < 190) return 'len-l';
  return 'len-xl';
}

function charSpans(name) {
  return Array.from(name).map((ch) => h('span', { class: 'ch', text: ch === ' ' ? ' ' : ch }));
}

export class CardText {
  constructor() {
    this.el = h('p', { class: 'q-text' });
    this.cardId = null;
    this.name = null;
    this.gen = 0;
  }

  /** Render `card` with `name` filling `{other}` (null = neutral wording). */
  set(card, name, { animate: allowAnimation = true } = {}) {
    const display = name || NEUTRAL_OTHER;
    if (this.cardId !== card.id) {
      this.gen += 1;
      this.cardId = card.id;
      this.name = display;
      this.build(card, display);
      return;
    }
    if (this.name === display) return;
    this.name = display;
    if (!allowAnimation || reducedMotion()) {
      this.gen += 1;
      for (const nm of this.el.querySelectorAll('.nm')) nm.replaceChildren(...charSpans(display));
      return;
    }
    this.rewrite(display);
  }

  build(card, display) {
    const filled = card.text.split('{other}').join(display);
    this.el.className = `q-text ${lengthClass(filled)}`;
    const children = textSegments(card.text).map((seg) => (seg.name ? h('span', { class: 'nm' }, charSpans(display)) : seg.text));
    this.el.replaceChildren(...children);
  }

  async rewrite(display) {
    const gen = ++this.gen;
    const names = [...this.el.querySelectorAll('.nm')];

    // Erase: right to left, lifting and shrinking each letter away.
    const outs = [];
    for (const nm of names) {
      const chars = [...nm.children];
      chars.forEach((ch, i) => {
        const delay = (chars.length - 1 - i) * OUT_STAGGER;
        outs.push(animate(ch, [
          { opacity: 1, transform: 'none' },
          { opacity: 0, transform: 'translateY(-0.28em) scale(0.55) rotate(-10deg)' },
        ], { duration: 190, delay, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' }));
        if (i % 3 === 1) setTimeout(() => this.gen === gen && sparkle(ch, 'out'), delay);
      });
    }
    await Promise.all(outs);
    if (gen !== this.gen) return;

    // Rewrite: left to right, like a pen putting each letter down.
    sfx.name();
    for (const nm of names) {
      const chars = charSpans(display);
      nm.replaceChildren(...chars);
      chars.forEach((ch, i) => {
        const delay = i * IN_STAGGER;
        animate(ch, [
          { opacity: 0, transform: 'translateY(0.32em) scale(0.7)' },
          { opacity: 1, transform: 'translateY(-0.04em) scale(1.06)', offset: 0.7 },
          { opacity: 1, transform: 'none' },
        ], { duration: 280, delay, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' });
        if (i % 2 === 0 || i === chars.length - 1) setTimeout(() => this.gen === gen && sparkle(ch, 'in'), delay + 90);
      });
    }
  }
}

/** A tiny four-point star that pops beside a letter and fades. */
function sparkle(anchor, direction) {
  if (!anchor.isConnected) return;
  const star = h('span', { class: 'spark', text: '✦', attrs: { 'aria-hidden': 'true' } });
  const dx = (Math.random() * 0.6 + 0.2) * (direction === 'out' ? -1 : 1);
  star.style.left = `${50 + Math.random() * 40}%`;
  star.style.top = `${-10 + Math.random() * 30}%`;
  anchor.append(star);
  animate(star, [
    { opacity: 0, transform: 'translate(0,0) scale(0.2) rotate(0deg)' },
    { opacity: 1, transform: `translate(${dx * 0.4}em, -0.35em) scale(1) rotate(45deg)`, offset: 0.35 },
    { opacity: 0, transform: `translate(${dx}em, -0.8em) scale(0.3) rotate(90deg)` },
  ], { duration: 620, easing: 'ease-out' }).then(() => star.remove());
}
