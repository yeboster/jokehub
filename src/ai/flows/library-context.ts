/**
 * Picks which saved jokes the models see. The full library can hold 1,000
 * jokes, so original mode sends only the relevant part of it.
 */
import { jokeFingerprint, jokeSimilarity, type JokeFingerprint, type JokeMode } from '@/lib/jokeGenerationContract';
import type { Candidate } from './joke-selection';

export type LibraryJoke = { text: string; fingerprint: JokeFingerprint };

/** Saved jokes listed to the generator in original mode. */
const PROMPT_LIBRARY_LIMIT = 40;
const CLOSEST_PER_CANDIDATE = 2;
/** Below the duplicate threshold (0.6): worth a look by the critic, not an automatic drop. */
const CLOSE_SIMILARITY = 0.3;
/** Topic words that describe the request rather than the subject. */
const REQUEST_WORDS = new Set('joke jokes about funny short pun puns dad liner liners one write make give some please something'.split(' '));

export const prepareLibrary = (texts: readonly string[]): LibraryJoke[] =>
  texts.map(text => ({ text, fingerprint: jokeFingerprint(text) }));

/** Crude plural folding, so "cats" finds "cat". */
const stem = (word: string) => (word.length > 3 ? word.replace(/s$/u, '') : word);

/**
 * Classic mode lists everything (recalled jokes collide often). Original mode
 * lists saved jokes on the requested topic, or the newest ones without a topic.
 */
export function libraryForPrompt(library: readonly LibraryJoke[], mode: JokeMode = 'original', topic?: string): string[] {
  if (mode === 'classic') return library.map(joke => joke.text);
  if (!topic?.trim()) return library.slice(0, PROMPT_LIBRARY_LIMIT).map(joke => joke.text);
  const subject = new Set([...jokeFingerprint(topic).words].filter(word => !REQUEST_WORDS.has(word)).map(stem));
  return library
    .filter(joke => [...joke.fingerprint.words].some(word => subject.has(stem(word))))
    .slice(0, PROMPT_LIBRARY_LIMIT).map(joke => joke.text);
}

/** Saved jokes that share a candidate's punchline or much of its wording, for the critic's originality check. */
export function closestLibraryJokes(candidates: readonly Candidate[], library: readonly LibraryJoke[]): string[] {
  const found = new Set<string>();
  for (const candidate of candidates) {
    const fingerprint = jokeFingerprint(candidate.jokeText);
    const hinge = candidate.hinge ? jokeFingerprint(candidate.hinge) : undefined;
    library
      .map(joke => ({
        text: joke.text,
        closeness: jokeSimilarity(fingerprint, joke.fingerprint)
          + (hinge?.words.size && ` ${joke.fingerprint.key} `.includes(` ${hinge.key} `) ? 1 : 0),
      }))
      .filter(match => match.closeness >= CLOSE_SIMILARITY)
      .sort((a, b) => b.closeness - a.closeness)
      .slice(0, CLOSEST_PER_CANDIDATE)
      .forEach(match => found.add(match.text));
  }
  return [...found];
}
