// ─── Thirty-Six — deck data ───────────────────────────────────────────────────
//
// Shared by the browser (served as a static module) and the Worker (bundled by
// wrangler via a relative import). Keep this file dependency-free.
//
// Card fields
//   id     stable id used in room state ('q1'…'q36', 'finale')
//   n      question number shown on the card (null for the finale)
//   text   card text; `{other}` is replaced with the other person's name
//          (whoever isn't answering right now), or "the other person" when
//          there's no answerer (history, keepsake)
//   mode   'turns' (default): drawer answers first, then the other person
//          'together': one shared turn, both people take part, one "done"
//   timer  optional { type: 'each' | 'shared', ms } — 'each' gives every
//          answerer their own countdown, 'shared' gives the card one
//
// Group mode later: `{other}` will need a group phrasing ("someone in the
// group"), and rooms can store a per-set subset of card ids (see rules.js
// `setCards`). Nothing here assumes exactly two players.

export const FOUR_MINUTES = 4 * 60 * 1000;

export const DECK = deepFreeze({
  id: 'aron-36',
  title: 'Thirty-Six',
  intro: 'Thirty-six questions in three sets, each a little more personal than the last. Take turns drawing — you both answer every card.',
  credit: 'Questions from Arthur Aron and colleagues, “The Experimental Generation of Interpersonal Closeness” (1997).',
  sets: [
    {
      id: 'I',
      label: 'Set I',
      cards: [
        { id: 'q1', n: 1, text: 'Given the choice of anyone in the world, whom would you want as a dinner guest?' },
        { id: 'q2', n: 2, text: 'Would you like to be famous? In what way?' },
        { id: 'q3', n: 3, text: 'Before making a telephone call, do you ever rehearse what you are going to say? Why?' },
        { id: 'q4', n: 4, text: 'What would constitute a “perfect” day for you?' },
        { id: 'q5', n: 5, text: 'When did you last sing to yourself? To someone else?' },
        { id: 'q6', n: 6, text: 'If you were able to live to the age of 90 and retain either the mind or body of a 30-year-old for the last 60 years of your life, which would you want?' },
        { id: 'q7', n: 7, text: 'Do you have a secret hunch about how you will die?' },
        { id: 'q8', n: 8, text: 'Name three things you and {other} appear to have in common.' },
        { id: 'q9', n: 9, text: 'For what in your life do you feel most grateful?' },
        { id: 'q10', n: 10, text: 'If you could change anything about the way you were raised, what would it be?' },
        { id: 'q11', n: 11, text: 'Take four minutes and tell {other} your life story in as much detail as possible.', timer: { type: 'each', ms: FOUR_MINUTES } },
        { id: 'q12', n: 12, text: 'If you could wake up tomorrow having gained any one quality or ability, what would it be?' },
      ],
    },
    {
      id: 'II',
      label: 'Set II',
      cards: [
        { id: 'q13', n: 13, text: 'If a crystal ball could tell you the truth about yourself, your life, the future or anything else, what would you want to know?' },
        { id: 'q14', n: 14, text: 'Is there something that you’ve dreamed of doing for a long time? Why haven’t you done it?' },
        { id: 'q15', n: 15, text: 'What is the greatest accomplishment of your life?' },
        { id: 'q16', n: 16, text: 'What do you value most in a friendship?' },
        { id: 'q17', n: 17, text: 'What is your most treasured memory?' },
        { id: 'q18', n: 18, text: 'What is your most terrible memory?' },
        { id: 'q19', n: 19, text: 'If you knew that in one year you would die suddenly, would you change anything about the way you are now living? Why?' },
        { id: 'q20', n: 20, text: 'What does friendship mean to you?' },
        { id: 'q21', n: 21, text: 'What roles do love and affection play in your life?' },
        { id: 'q22', n: 22, text: 'Alternate sharing something you consider a positive characteristic of each other. Share a total of five items.', mode: 'together' },
        { id: 'q23', n: 23, text: 'How close and warm is your family? Do you feel your childhood was happier than most other people’s?' },
        { id: 'q24', n: 24, text: 'How do you feel about your relationship with your mother?' },
      ],
    },
    {
      id: 'III',
      label: 'Set III',
      cards: [
        { id: 'q25', n: 25, text: 'Make three true “we” statements each. For instance, “We are both here right now feeling …”' },
        { id: 'q26', n: 26, text: 'Complete this sentence: “I wish I had someone with whom I could share …”' },
        { id: 'q27', n: 27, text: 'If you were going to become a close friend with {other}, please share what would be important for them to know.' },
        { id: 'q28', n: 28, text: 'Tell {other} what you like about them; be very honest this time, saying things that you might not say to someone you’ve just met.' },
        { id: 'q29', n: 29, text: 'Share with {other} an embarrassing moment in your life.' },
        { id: 'q30', n: 30, text: 'When did you last cry in front of another person? By yourself?' },
        { id: 'q31', n: 31, text: 'Tell {other} something that you like about them already.' },
        { id: 'q32', n: 32, text: 'What, if anything, is too serious to be joked about?' },
        { id: 'q33', n: 33, text: 'If you were to die this evening with no opportunity to communicate with anyone, what would you most regret not having told someone? Why haven’t you told them yet?' },
        { id: 'q34', n: 34, text: 'Your house, containing everything you own, catches fire. After saving your loved ones and pets, you have time to safely make a final dash to save any one item. What would it be? Why?' },
        { id: 'q35', n: 35, text: 'Of all the people in your family, whose death would you find most disturbing? Why?' },
        { id: 'q36', n: 36, text: 'Share a personal problem and ask {other}’s advice on how they might handle it. Also, ask {other} to reflect back to you how you seem to be feeling about the problem you have chosen.' },
      ],
    },
  ],
  finale: {
    id: 'finale',
    n: null,
    label: 'The ending',
    text: 'Look into each other’s eyes for four minutes, without talking.',
    mode: 'together',
    timer: { type: 'shared', ms: FOUR_MINUTES },
  },
});

/** Phrase used for `{other}` when nobody in particular is answering. */
export const NEUTRAL_OTHER = 'the other person';

function deepFreeze(obj) {
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') deepFreeze(value);
  }
  return Object.freeze(obj);
}
