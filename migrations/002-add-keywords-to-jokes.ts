
import { Firestore } from 'firebase-admin/firestore';

const MAX_BATCH_WRITES = 500;

// Helper function to create keywords from a string, copied from jokeService.
const generateKeywords = (text: string): string[] => {
  if (!text) return [];
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map(word => word.replace(/[.,!?;:()"'`]/g, ''))
    .filter(word => word.length > 2);
  return Array.from(new Set(words)); // Return unique keywords
};

export default async function migrateKeywords(db: Firestore) {
  console.log("Starting migration to add 'keywords' to jokes...");

  const jokesCollectionRef = db.collection("jokes");
  const jokesSnapshot = await jokesCollectionRef.get();
  
  if (jokesSnapshot.empty) {
    console.log("No jokes found to migrate.");
    return;
  }

  // A Firestore batch holds at most 500 writes and cannot be reused once committed.
  let batch = db.batch();
  let pending = 0;
  let operations = 0;

  for (const jokeDoc of jokesSnapshot.docs) {
    const jokeData = jokeDoc.data();

    // Check if joke has text and if keywords are already present.
    // We only want to process documents that have text and are missing keywords.
    if (jokeData.text && !jokeData.keywords) {
      const keywords = generateKeywords(jokeData.text);
      batch.update(jokeDoc.ref, { keywords: keywords });
      operations++;
      pending++;
      console.log(`- Queued update for joke ID: ${jokeDoc.id}`);

      if (pending === MAX_BATCH_WRITES) {
        await batch.commit();
        console.log(`Committed a batch of ${pending} updates.`);
        batch = db.batch();
        pending = 0;
      }
    } else if (jokeData.keywords) {
        console.log(`- Skipping joke ID ${jokeDoc.id}, keywords already exist.`);
    } else {
        console.log(`- Skipping joke ID ${jokeDoc.id}, no text found.`);
    }
  }

  // Commit any remaining operations in the batch.
  if (pending > 0) {
    await batch.commit();
    console.log(`Committed the final batch of ${pending} updates.`);
  }

  console.log(`Migration complete! Processed ${jokesSnapshot.size} documents and updated ${operations} of them.`);
}
