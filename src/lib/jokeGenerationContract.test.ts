// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GenerationResultSchema, JOKE_GENERATION_LIMITS, JOKE_MODES, isNearDuplicateJoke, jokeFingerprint, mergeUniqueJokeTexts, normalizeJokeKey } from './jokeGenerationContract';

describe('jokeGenerationContract', () => {
  it('publishes exact browser-safe shared caps', () => {
    expect(JOKE_GENERATION_LIMITS).toEqual({
      topicHintChars: 500, contextTextChars: 2000, prefilledJokes: 25, exemplarJokes: 25, recentGeneratedJokes: 12, avoidJokes: 8, libraryJokes: 1000,
      minCount: 1, maxCount: 5, defaultCount: 3, tasteSamples: 10, tasteLiked: 10, tasteDisliked: 10, tasteReasonChars: 200,
    });
    expect(JOKE_MODES).toEqual(['original', 'classic']);
  });
  it('accepts partial results up to the max count and rejects empty or oversized batches', () => {
    const joke = { jokeText: 'A joke', category: 'Puns' };
    expect(GenerationResultSchema.safeParse({ jokes: [joke], model: 'm', requestedCount: 3 }).success).toBe(true);
    expect(GenerationResultSchema.safeParse({ jokes: Array(5).fill(joke), model: 'm', requestedCount: 5 }).success).toBe(true);
    expect(GenerationResultSchema.safeParse({ jokes: [], model: 'm', requestedCount: 3 }).success).toBe(false);
    expect(GenerationResultSchema.safeParse({ jokes: Array(6).fill(joke), model: 'm', requestedCount: 5 }).success).toBe(false);
    expect(GenerationResultSchema.safeParse({ jokes: [{ jokeText: '!!!', category: 'x' }], model: 'm', requestedCount: 1 }).success).toBe(false);
    expect(GenerationResultSchema.safeParse({ jokes: [{ jokeText: 'ok', category: ' ' }], model: 'm', requestedCount: 1 }).success).toBe(false);
  });
  it.each([
    ['Hello world', 'hello world!', true],
    ["Why do crabs never volunteer? Because they're shell-fish", "Why don't crabs ever volunteer? They are shellfish!", true],
    ['Why did the computer go to the dentist? It had a Bluetooth infection', 'Why was the computer cold? It left its Windows open', false],
    ['Candidate 0', 'Candidate 1', false],
    ['Never trust a statistician. They are always plotting something.', 'Never trust an atom. They make up everything.', false],
    // The knock-knock frame is not material: only what follows it counts.
    ["Knock knock. Who's there? Olive. Olive who? Olive you.", "Knock knock. Who's there? Iva. Iva who? Iva who.", false],
    ["Knock knock. Who's there? Lettuce. Lettuce who? Lettuce in, it's cold out here.", "Knock, knock! Who's there? Lettuce. Lettuce who? Lettuce in, it's freezing cold out here!", true],
  ])('near-duplicate %j vs %j is %s', (a, b, expected) => {
    expect(isNearDuplicateJoke(a, b)).toBe(expected);
    expect(isNearDuplicateJoke(b, a)).toBe(expected);
    expect(isNearDuplicateJoke(jokeFingerprint(a), b)).toBe(expected);
  });
  it.each([
    [' ＨＥＬＬＯ!!!\n World  ', 'hello world'],
    ['one-two', 'onetwo'], ['One, two?', 'one two'], ['!!! \t', ''],
    ['École  中文  １２', 'école 中文 12'], ['e\u0301cole', 'école'], ['  A\tB\nC ', 'a b c'],
  ])('normalizes %j to %j', (text, key) => { expect(normalizeJokeKey(text)).toBe(key); });
  it('preserves primary priority, original text and stable order while skipping empty keys', () => {
    expect(mergeUniqueJokeTexts(['!!!', ' Ａ joke!', 'Second'], ['a joke', 'SECOND!!', 'Third', 'Fourth'], 3)).toEqual([' Ａ joke!', 'Second', 'Third']);
  });
  it('handles empty lists, zero cap and exhausted unique pool without padding', () => {
    expect(mergeUniqueJokeTexts([], [], 10)).toEqual([]);
    expect(mergeUniqueJokeTexts(['one'], ['two'], 0)).toEqual([]);
    expect(mergeUniqueJokeTexts(['one'], ['ONE!'], 10)).toEqual(['one']);
  });
  it('does not silently truncate oversized text; input owners must validate', () => {
    const long = 'x'.repeat(2001);
    expect(mergeUniqueJokeTexts([long], [], 1)).toEqual([long]);
  });
});

describe('retellings that share the punchline', () => {
  const lamp = 'Why did the lamp fail its exam? It was not very bright.';
  it.each([
    [lamp, 'My lamp failed the exam because it just was not bright.', true],
    ['The kettle left the band after it lost its steam.', 'My kettle quit the band. It ran out of steam!', true],
    // Same subject, another punchline.
    [lamp, 'Why did the lamp fail its exam? It burned out.', false],
    // Same ending and stock phrasing, another subject.
    ['Never trust a lamp. It always seems bright.', 'Never trust the morning sun because it always gets bright.', false],
    // Same ending and one shared subject word.
    ['My lamp and I finally broke up, the future was bright.', 'A lamp salesman never sleeps, the office stays too bright.', false],
  ])('%j / %j → %s', (a, b, expected) => {
    expect(isNearDuplicateJoke(a, b)).toBe(expected);
    expect(isNearDuplicateJoke(b, a)).toBe(expected);
  });
});
