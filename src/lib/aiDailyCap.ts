import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/admin';

/** One document, reset each day; no client rule matches it, so browsers cannot read or write it. */
const USAGE_PATH = { collection: 'serverUsage', doc: 'aiDaily' };
const DAY_MS = 24 * 60 * 60_000;

/** The configured cap, or null when unset. An unusable value throws: a typo must not mean "no cap". */
function dailyLimit(): number | null {
  const value = process.env.JOKEHUB_AI_DAILY_LIMIT?.trim();
  if (!value) return null;
  if (!/^\d{1,9}$/.test(value)) throw new Error('JOKEHUB_AI_DAILY_LIMIT must be a whole number, or unset for no limit.');
  return Number(value);
}

/**
 * Cap on paid AI requests per UTC day, over all users and API-token callers.
 * Counts the request and returns null, or returns the 429 to send instead.
 * Off, without any Firestore access, while `JOKEHUB_AI_DAILY_LIMIT` is unset.
 *
 * `@/lib/rateLimit` counts per server instance, which cannot hold a cap over
 * all of them, so this one counts in a Firestore transaction. When Firestore
 * fails it throws: with a cap configured, an uncounted AI call is the worse
 * outcome. Call it last, right before the AI work: a counted request stays
 * counted even when the AI call fails.
 */
export async function aiDailyCapResponse(headers: Record<string, string> = {}): Promise<NextResponse | null> {
  const limit = dailyLimit();
  if (limit === null) return null;
  const ref = adminDb.collection(USAGE_PATH.collection).doc(USAGE_PATH.doc);
  const allowed = await adminDb.runTransaction(async tx => {
    const day = new Date().toISOString().slice(0, 10);
    const usage = (await tx.get(ref)).data();
    const used = usage?.day === day && typeof usage.count === 'number' ? usage.count : 0;
    if (used >= limit) return false;
    tx.set(ref, { day, count: used + 1 });
    return true;
  });
  if (allowed) return null;
  const retryAfterSeconds = Math.ceil((DAY_MS - (Date.now() % DAY_MS)) / 1000);
  return NextResponse.json(
    { error: 'Jokehub has reached its AI limit for today. It resets at midnight UTC.', code: 'AI_DAILY_LIMIT' },
    { status: 429, headers: { ...headers, 'Retry-After': String(retryAfterSeconds) } },
  );
}
