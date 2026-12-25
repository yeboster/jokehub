import { NextRequest, NextResponse } from 'next/server';
import { verifyApiToken } from '@/lib/auth';
import { adminDb } from '@/lib/admin';
import { readJson } from '@/lib/requestBody';
import { generateKeywords, reuseCasing } from '@/lib/text';
import { z } from 'zod';
import { FieldValue } from 'firebase-admin/firestore';

const AddJokeSchema = z.object({
  // Trimmed: the feed filters on the exact category name.
  text: z.string().trim().min(1).describe('The joke text'),
  category: z.string().trim().min(1).describe('The category'),
  source: z.string().trim().optional().describe('Source of the joke'),
});

// POST /api/jokes/add
export async function POST(request: NextRequest) {
  try {
    // Verify API token
    const authResult = await verifyApiToken(request);
    if (!authResult.success) {
      // 500 when the server itself is unconfigured (see `verifyApiToken`).
      return NextResponse.json({ error: authResult.error ?? 'Unauthorized' }, { status: authResult.status ?? 401 });
    }

    const body = await readJson(request);
    if (body === undefined) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }
    const parsedInput = AddJokeSchema.safeParse(body);

    if (!parsedInput.success) {
      return NextResponse.json({ error: 'Invalid input', details: parsedInput.error.format() }, { status: 400 });
    }

    const { text, category, source } = parsedInput.data;

    const userId = process.env.JOKEHUB_JARVIS_USER_ID;
    if (!userId) {
      console.error('JOKEHUB_JARVIS_USER_ID env var is not set');
      return NextResponse.json({ error: 'Server misconfiguration: JOKEHUB_JARVIS_USER_ID is not set' }, { status: 500 });
    }

    // Generate keywords from text
    const keywords = generateKeywords(text);

    // Add joke using Admin SDK (bypasses security rules). The category goes with
    // it, like every save in the app: the owner's category list and the feed's
    // category filter read the `categories` collection. One transaction, so
    // simultaneous adds cannot create the same category twice.
    const jokeRef = adminDb.collection('jokes').doc();
    const categories = adminDb.collection('categories');
    const savedCategory = await adminDb.runTransaction(async (tx) => {
      const owned = await tx.get(categories.where('userId', '==', userId));
      const names = owned.docs
        .map((doc) => doc.data().name)
        .filter((name): name is string => typeof name === 'string' && name.trim() !== '')
        .map((name) => name.trim())
        .sort();
      const name = reuseCasing(category, names);
      if (!names.includes(name)) {
        tx.set(categories.doc(), { name, userId });
      }
      tx.set(jokeRef, {
        text,
        category: name,
        source: source || 'Jarvis AI',
        userId,
        funnyRate: 0,
        averageRating: 0,
        ratingCount: 0,
        ratingSum: 0,
        dateAdded: FieldValue.serverTimestamp(),
        used: false,
        keywords,
      });
      return name;
    });

    return NextResponse.json({ id: jokeRef.id, text, category: savedCategory }, { status: 201 });
  } catch (error) {
    // Logged only: Admin SDK messages may carry project details.
    console.error('Error adding joke:', error);
    return NextResponse.json({ error: 'Could not add the joke.' }, { status: 500 });
  }
}
