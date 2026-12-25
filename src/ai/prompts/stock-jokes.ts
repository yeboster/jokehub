/**
 * Famous jokes that models keep retelling as new ones. One list serves the
 * prompts (`premise`) and the lint check (`cues`), so they cannot drift apart.
 */
type StockJoke = {
  premise: string;
  /** Words that only occur together in this joke: subject plus punchline, so a fresh joke on the subject passes. */
  cues: readonly string[];
};

export const STOCK_JOKES: readonly StockJoke[] = [
  { premise: 'chicken crossing the road', cues: ['chicken', 'cross', 'road'] },
  { premise: 'computer cold because it left its Windows open', cues: ['computer', 'cold', 'window'] },
  { premise: 'elephant afraid of the mouse', cues: ['elephant', 'mouse'] },
  { premise: 'atoms make everything up', cues: ['atom', 'make', 'everything'] },
  { premise: 'scarecrow outstanding in his field', cues: ['scarecrow', 'field'] },
  { premise: 'skeleton with no guts', cues: ['skeleton', 'gut'] },
  { premise: 'the anti-gravity book that is impossible to put down', cues: ['antigravity', 'down'] },
  { premise: 'parallel lines that never meet', cues: ['parallel', 'meet'] },
  { premise: 'playing piano by ear', cues: ['piano', 'ear'] },
  { premise: 'arm broken in two places', cues: ['arm', 'two', 'place'] },
  { premise: 'seagulls and bagels', cues: ['seagull', 'bagel'] },
  { premise: 'alligator in a vest', cues: ['alligator', 'vest'] },
  { premise: 'cows with bells because their horns do not work', cues: ['cow', 'bell', 'horn'] },
  { premise: 'calendar factory and days off', cues: ['calendar', 'day', 'off'] },
  { premise: 'fog that is mist', cues: ['fog', 'mist'] },
  { premise: 'anyone who kneads (needs) something', cues: ['knead'] },
  { premise: 'hide-and-seek players who are hard to find', cues: ['hide', 'seek', 'find'] },
  { premise: 'flamingo putting a foot down', cues: ['flamingo', 'foot'] },
  { premise: 'shoes laced by a drug dealer', cues: ['dealer', 'laced'] },
  { premise: 'stolen antidepressants', cues: ['antidepressant', 'happy'] },
  { premise: 'waiting for the sun until it dawned on me', cues: ['sun', 'dawned'] },
  { premise: 'heart of a lion and a ban from the zoo', cues: ['lion', 'zoo', 'ban'] },
];
