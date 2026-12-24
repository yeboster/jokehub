/** Collects one rater's blind preferences, case by case. Sees only blind.json. */
import { blindSchema, ratingsSchema, type Ratings } from './types';

const PREFERENCES = { a: 'A', b: 'B', t: 'tie', s: 'unrateable' } as const;

export async function rateBlind(rawBlind: unknown, raterId: string, ask: (question: string) => Promise<string>, print: (line: string) => void): Promise<Ratings> {
  const blind = blindSchema.parse(rawBlind);
  const rows: Ratings['rows'] = [];
  for (const [index, item] of blind.cases.entries()) {
    const { A, B } = item;
    if (A.status !== 'success' || B.status !== 'success') { rows.push({ caseId: item.caseId, raterId, preference: 'unrateable' }); continue; }
    print(`\n=== ${index + 1} of ${blind.cases.length} · Request: ${item.request.topicHint ?? '(no topic)'}`);
    for (const [label, slot] of [['A', A], ['B', B]] as const) {
      print(`\n--- Batch ${label}`);
      slot.jokes.forEach((joke, i) => print(`${i + 1}. ${joke.jokeText}`));
    }
    let answer = '';
    while (!(answer in PREFERENCES) && answer !== 'q') {
      answer = (await ask('\nWhich batch is funnier? a, b, t (tie), s (cannot say), q (save and quit): ')).trim().toLowerCase();
    }
    if (answer === 'q') break;
    const reason = (await ask('Why? (optional) ')).trim().slice(0, 2000);
    rows.push({ caseId: item.caseId, raterId, preference: PREFERENCES[answer as keyof typeof PREFERENCES], ...(reason ? { reason } : {}) });
  }
  return ratingsSchema.parse({ schemaVersion: 1, packetId: blind.packetId, ratingKind: 'human', rows });
}
