
import { Joke } from "@/lib/types";
import { Firestore, Timestamp } from 'firebase-admin/firestore';

export default async function migrateOwnerRatings(db: Firestore) {
  const jokesCollectionRef = db.collection("jokes");
  const jokesSnapshot = await jokesCollectionRef.get()
  const jokeRatingsCollectionRef = db.collection("jokeRatings");

  for (const jokeDoc of jokesSnapshot.docs) {
    console.log(`Processing joke ${jokeDoc.id}`)
    const joke = jokeDoc.data() as Joke;
    if (joke.funnyRate > 0 && !joke.userId) {
      console.log(`- Skipping joke ${jokeDoc.id}, it has no owner.`);
      continue;
    }
    if (joke.funnyRate > 0) {
      const existingRatingQuery = jokeRatingsCollectionRef
        .where('jokeId', '==', jokeDoc.id)
        .where('userId', '==', joke.userId)
        .limit(1)
      const existingRatingSnapshot = await existingRatingQuery.get();
      if (existingRatingSnapshot.empty) {
        const newRating = {
          jokeId: jokeDoc.id,
          userId: joke.userId,
          stars: joke.funnyRate,
          comment: null,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        };
        // The id the app uses (ratingService.ratingDocId). Under any other id
        // the owner's next rating would count as a second one.
        await jokeRatingsCollectionRef.doc(`${jokeDoc.id}_${joke.userId}`).set(newRating);
      }

      // Update the rating totals of the joke, in the form submitUserRating keeps them
      const allRatingsQuery = jokeRatingsCollectionRef.where('jokeId', '==', jokeDoc.id);
      const allRatingsSnapshot = await allRatingsQuery.get();
      let totalRating = 0;
      allRatingsSnapshot.docs.forEach(ratingDoc => {
        totalRating += ratingDoc.data().stars;
      });
      const ratingCount = allRatingsSnapshot.docs.length;
      await jokeDoc.ref.update({
        averageRating: Math.round((totalRating / ratingCount) * 10) / 10,
        ratingCount,
        ratingSum: totalRating,
      });
    }
  }
  console.log("Migration complete!");
}
