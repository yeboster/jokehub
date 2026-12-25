
import { NextRequest, NextResponse } from 'next/server';
import { explainJoke } from '@/ai/flows/explain-joke-flow';
import { adminDb } from '@/lib/admin';
import { aiDailyCapResponse } from '@/lib/aiDailyCap';
import { verifyRequestAuth } from '@/lib/auth';
import { rateLimit, rateLimitKeyFor } from '@/lib/rateLimit';
import { readJson } from '@/lib/requestBody';
import type { DocumentReference } from 'firebase-admin/firestore';
import { z } from 'zod';

/**
 * Rate limit for explanations — one Gemini call per request. Keyed by uid for
 * signed-in users, by IP otherwise; see the single-instance caveat in
 * `@/lib/rateLimit`.
 */
const RATE_LIMIT = { limit: 20, windowMs: 5 * 60_000 };

/** Seconds the hosting platform may keep this route alive. */
export const maxDuration = 60;

/** A stalled model stream is ended here, before `maxDuration` kills the route. */
const EXPLANATION_TIMEOUT_MS = 50_000;

// Only the joke id is accepted: the text that gets explained (and persisted) is
// always read from Firestore, so a caller can't have the model explain — and
// then store — arbitrary text against someone else's joke.
//
// Deliberately no ownership gate: any signed-in user may request an explanation
// for any joke. Jokes are already readable by all, the explained text is read
// server-side rather than supplied by the caller, and the stored output is
// model-generated from that text — so a non-owner can't inject content into
// someone else's joke, only trigger a (rate-limited) explanation of it. This is
// the fix prescribed by audit §1.3; add an owner check only if explanations
// later become caller-influenced.
const ExplainJokeInputSchema = z.object({
  // No slash: Firestore would read the value as a path below `jokes`.
  jokeId: z.string().regex(/^[^/]+$/).describe('The id of the joke to be explained.'),
});

/**
 * Saves the explanation unless the joke was deleted or its text was edited
 * while the model was writing: the stored text would then be explained by an
 * answer about the old one.
 */
async function saveExplanation(jokeRef: DocumentReference, explainedText: string, explanation: string): Promise<void> {
  await adminDb.runTransaction(async tx => {
    const current = await tx.get(jokeRef);
    if (current.exists && current.get('text') === explainedText) tx.update(jokeRef, { explanation });
  });
}

export async function POST(request: NextRequest) {
  try {
    // This route writes to `jokes/{jokeId}` through the Admin SDK, bypassing
    // security rules, so it must authenticate for itself.
    const authResult = await verifyRequestAuth(request);
    if (!authResult.success) {
      // 500 when we couldn't verify the credential at all (see `verifyRequestAuth`).
      return NextResponse.json({ error: authResult.error ?? 'Unauthorized' }, { status: authResult.status ?? 401 });
    }

    // Trusted server-to-server callers holding the shared token are exempt;
    // browser callers are throttled per user.
    if (authResult.via !== 'api-token') {
      const { allowed, retryAfterSeconds } = rateLimit(
        rateLimitKeyFor(request, 'explain-joke', authResult.userId),
        RATE_LIMIT,
      );
      if (!allowed) {
        return NextResponse.json(
          { error: 'Too many explanation requests. Please try again shortly.' },
          { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
        );
      }
    }

    const body = await readJson(request);
    if (body === undefined) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }
    const parsedInput = ExplainJokeInputSchema.safeParse(body);

    if (!parsedInput.success) {
      return NextResponse.json({ error: 'Invalid input', details: parsedInput.error.format() }, { status: 400 });
    }

    const { jokeId } = parsedInput.data;

    // Existence check before anything is generated or written.
    const jokeRef = adminDb.collection('jokes').doc(jokeId);
    const jokeSnap = await jokeRef.get();
    if (!jokeSnap.exists) {
      return NextResponse.json({ error: 'Joke not found' }, { status: 404 });
    }

    const storedText = jokeSnap.get('text');
    if (typeof storedText !== 'string' || storedText.trim().length === 0) {
      return NextResponse.json({ error: 'Joke has no text to explain' }, { status: 422 });
    }

    // The caller already left: don't pay for an answer nobody reads.
    if (request.signal.aborted) return new NextResponse(null, { status: 499 });

    const capped = await aiDailyCapResponse();
    if (capped) return capped;

    const sourceStream = await explainJoke({ jokeText: storedText });
    const reader = sourceStream.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let fullExplanation = '';
    let disconnected = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Preserve live streaming while retaining the complete response for persistence.
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Explanation timed out')), EXPLANATION_TIMEOUT_MS);
        });
        const forward = (chunk: string) => {
          if (!chunk) return;
          fullExplanation += chunk;
          controller.enqueue(encoder.encode(chunk));
        };

        try {
          while (true) {
            const { done, value } = await Promise.race([reader.read(), deadline]);
            // Cancelling the reader also ends the read above with `done`, so
            // check first: a partial explanation must not be saved.
            if (disconnected) return;
            if (done) break;
            forward(decoder.decode(value, { stream: true }));
          }
          forward(decoder.decode());
          clearTimeout(timer);

          if (fullExplanation.trim().length > 0) {
            try {
              await saveExplanation(jokeRef, storedText, fullExplanation);
            } catch (error) {
              console.warn('Failed to persist AI joke explanation:', error);
            }
          }
          if (!disconnected) controller.close();
        } catch (error) {
          console.error('Joke explanation stream failed:', error);
          controller.error(error);
          reader.cancel(error).catch(() => {});
        } finally {
          clearTimeout(timer);
        }
      },
      cancel(reason) {
        disconnected = true;
        clearTimeout(timer);
        return reader.cancel(reason);
      },
    });

    return new NextResponse(stream, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });

  } catch (error) {
    // Logged only: provider and Admin SDK messages may carry project details.
    console.error('API Error explaining joke:', error);
    return NextResponse.json({ error: 'Failed to get joke explanation.' }, { status: 500 });
  }
}
