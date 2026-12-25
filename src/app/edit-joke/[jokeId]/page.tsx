
"use client";

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Loader2, Save, ArrowLeft, ShieldAlert, Trash2 } from 'lucide-react';

import type { Joke } from '@/lib/types';
import { useAuth } from '@/contexts/AuthContext';
import { useJokes } from '@/contexts/JokeContext';
import Header from '@/components/header';
import PageLoading from '@/components/PageLoading';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { sessionStorageOrNull } from '@/lib/browserStorage';
import { readFeedUrl, requestFeedPosition } from '@/lib/feedReturn';
import { CategoryCombobox } from '@/components/CategoryCombobox';
import StarRating from '@/components/StarRating';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"

const editJokeFormSchema = z.object({
  text: z.string().min(1, 'Joke text cannot be empty.'),
  category: z.string().trim().min(1, 'Category cannot be empty. Type a new one or select from suggestions.'),
  source: z.string().optional(),
  // Mirrors the `funnyRate >= 0 && funnyRate <= 5` create rule in
  // `firestore.rules`. 0 means unrated, which is also the value every joke
  // added through the app has carried until now — the field was filterable from
  // the moment it existed and settable from no screen in the app.
  funnyRate: z.number().min(0).max(5).default(0),
  used: z.boolean().optional().default(false),
});

type EditJokeFormValues = z.infer<typeof editJokeFormSchema>;

export default function EditJokePage() {
  const params = useParams();
  const router = useRouter();
  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();
  const { getJokeById, updateJoke, deleteJoke, loadingCategories } = useJokes();
  const [joke, setJoke] = useState<Joke | null>(null);
  const [loadingJokeData, setLoadingJokeData] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  /** The feed the user came from, with its filters and position. */
  const returnToFeed = () => {
    const url = readFeedUrl(sessionStorageOrNull());
    requestFeedPosition(url);
    router.push(url);
  };

  const jokeId = Array.isArray(params.jokeId) ? params.jokeId[0] : params.jokeId;

  const form = useForm<EditJokeFormValues>({
    resolver: zodResolver(editJokeFormSchema),
    defaultValues: { text: '', category: '', source: '', funnyRate: 0, used: false },
  });

  useEffect(() => {
    async function fetchJokeAndCheckOwnership() {
      if (!jokeId || !user) {
        setLoadingJokeData(false);
        if (!user && !authLoading) router.push(`/auth?redirect=/edit-joke/${jokeId}`);
        return;
      }
      setLoadingJokeData(true);
      setFetchError(null);
      try {
        const fetchedJoke = await getJokeById(jokeId);
        if (fetchedJoke) {
          if (fetchedJoke.userId !== user.uid) {
            setFetchError('You do not have permission to edit this joke.');
            toast({ title: 'Not your joke', description: 'You can only edit jokes you added.', variant: 'destructive' });
            setJoke(null);
          } else {
            setJoke(fetchedJoke);
            form.reset({
              text: fetchedJoke.text,
              category: fetchedJoke.category,
              source: fetchedJoke.source || '',
              funnyRate: fetchedJoke.funnyRate ?? 0,
              used: fetchedJoke.used,
            });
          }
        } else {
           setFetchError('Joke not found.');
           toast({ title: "Couldn't load that joke", description: 'It may have been deleted.', variant: 'destructive' });
        }
      } catch (error) {
        console.error('Error fetching joke for editing:', error);
        setFetchError('Failed to load joke data.');
        toast({ title: "Couldn't load that joke", description: 'Please reload and try again.', variant: 'destructive' });
      } finally {
        setLoadingJokeData(false);
      }
    }

    if (!authLoading) {
         if (!user) {
             router.push(`/auth?redirect=/edit-joke/${jokeId}`);
         } else {
            fetchJokeAndCheckOwnership();
         }
    }
  }, [jokeId, user, authLoading, getJokeById, form, router, toast]);

  const onSubmit: SubmitHandler<EditJokeFormValues> = async (data) => {
    if (!user || !joke || joke.userId !== user.uid) {
        toast({ title: "Couldn't save", description: 'Please reload and try again.', variant: 'destructive'});
        return;
    }

     if (
       data.text === joke.text &&
       data.category === joke.category &&
       // The form loads a missing source as '', so compare the same way.
       (data.source ?? '') === (joke.source ?? '') &&
       data.funnyRate === (joke.funnyRate ?? 0) &&
       data.used === joke.used
     ) {
         toast({ title: 'Nothing to save', description: "You haven't changed anything." });
         returnToFeed();
         return;
     }

    setIsSubmitting(true);
    try {
      await updateJoke(joke.id, data);
      returnToFeed();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to update joke:', error);
      // Same suppression as the add form: these two never reached the user.
      // Anything else was announced by JokeContext's error toast, and the form
      // keeps every field either way.
      if (message.includes('Category')) {
        form.setError('category', { message });
      } else if (message.includes('permission denied')) {
        form.setError('root', { message: 'You can only edit jokes you added.' });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!user || !joke) {
      toast({ title: "Couldn't delete", description: 'Please reload and try again.', variant: 'destructive' });
      return;
    }
    setIsDeleting(true);
    try {
      await deleteJoke(joke.id);
      setIsDeleteOpen(false);
      returnToFeed();
    } catch (error) {
      // The dialog stays open on purpose: it is the surface the action was
      // started from, so it is where the failure belongs. JokeContext has
      // already toasted the reason; pressing the button again retries.
      console.error('Failed to delete joke:', error);
    } finally {
       setIsDeleting(false);
    }
  };

  const isFormDisabled = authLoading || loadingJokeData || loadingCategories || isSubmitting || isDeleting || !user || !!fetchError || (joke !== null && joke.userId !== user?.uid);

  if (authLoading) {
      return <PageLoading label="Checking your sign-in…" />;
  }
   if (loadingJokeData || loadingCategories) {
    return <PageLoading label="Loading this joke…" />;
   }

    if (fetchError) {
        return (
            <div className="container mx-auto px-4 py-8 sm:px-6 md:py-12">
                 <Header title="Edit Joke" />
                 <Card className="max-w-2xl mx-auto">
                    <CardHeader> <CardTitle as="h2" className="text-error">Error</CardTitle> </CardHeader>
                    <CardContent>
                        <div className="mb-4 p-3 rounded-md bg-error/10 border border-error/30 text-error flex items-center">
                             <ShieldAlert className="mr-2 h-5 w-5 flex-shrink-0" /> <p>{fetchError}</p>
                        </div>
                        <Button variant="outline" onClick={returnToFeed}>
                            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Jokes
                        </Button>
                    </CardContent>
                 </Card>
            </div>
        );
    }
    if (!joke) {
         return (
            <div className="container mx-auto px-4 py-8 sm:px-6 md:py-12">
                 <Header title="Edit Joke" />
                 <Card className="max-w-2xl mx-auto"> <CardHeader><CardTitle as="h2">Joke Not Editable</CardTitle></CardHeader>
                    <CardContent>
                        <p className="text-muted-foreground mb-4">This joke cannot be edited or was not found.</p>
                        <Button variant="outline" onClick={returnToFeed}>
                            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Jokes
                        </Button>
                    </CardContent>
                 </Card>
            </div>
        );
    }


  return (
    <div className="container mx-auto px-4 py-8 sm:px-6 md:py-12">
      <Header title="Edit Your Joke" />
      <Card className="max-w-2xl mx-auto">
        <CardHeader>
          <CardTitle as="h2">Update Joke Details</CardTitle>
          <CardDescription>Make changes to the joke text, category, or usage status.</CardDescription>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <FormField control={form.control} name="text" render={({ field }) => (
                  <FormItem> <FormLabel>Joke Text</FormLabel> <FormControl>
                      <Textarea placeholder="Enter the joke text…" {...field} disabled={isFormDisabled} rows={5} aria-required />
                  </FormControl> <FormMessage /> </FormItem>
              )} />
              <FormField control={form.control} name="category" render={({ field }) => (
                 <FormItem className="flex flex-col"> <FormLabel>Category</FormLabel>
                    <FormControl>
                      <CategoryCombobox
                        value={field.value}
                        onChange={(category) => form.setValue('category', category, { shouldValidate: true })}
                        disabled={isFormDisabled}
                        aria-required
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
              )} />
              <FormField control={form.control} name="source" render={({ field }) => (
                <FormItem>
                  <FormLabel>Source (Optional)</FormLabel>
                  <FormControl>
                    <Input placeholder="e.g., A friend, a book" {...field} disabled={isFormDisabled} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="funnyRate" render={({ field }) => (
                <FormItem>
                  <FormLabel>Your own rating (Optional)</FormLabel>
                  {/* Round 7 pointed this at the feed's rating filter, which
                      read this field at the time. That filter follows the
                      community average now, so the description says where the
                      score does and does not show up instead of naming a
                      control that would send the user somewhere unrelated. */}
                  <FormDescription>
                    Your own score for this joke, kept for your reference. The stars on the
                    feed are the community average, which this does not affect.
                  </FormDescription>
                  <FormControl>
                    {/* The same widget the community rating uses: one radio
                        group, one tab stop, arrow keys (round 6, Task 14).
                        `size={28}` matches `RatingForm`, so the two rating
                        controls in the app are the same size and shape. */}
                    <StarRating
                      rating={field.value}
                      onRatingChange={field.onChange}
                      maxStars={5}
                      size={28}
                      disabled={isFormDisabled}
                      starClassName="text-primary"
                      label="Your own rating for this joke"
                      // Only while the field is unset, and only while the hint
                      // below is rendered: a dangling idref announces nothing.
                      describedBy={field.value === 0 ? 'own-rating-hint' : undefined}
                    />
                  </FormControl>
                  {field.value === 0 ? (
                    <p id="own-rating-hint" className="text-xs text-muted-foreground">
                      Unrated. Choose a star, or use the arrow keys.
                    </p>
                  ) : (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs"
                      disabled={isFormDisabled}
                      onClick={() => form.setValue('funnyRate', 0, { shouldValidate: true, shouldDirty: true })}
                    >
                      Clear rating
                    </Button>
                  )}
                  <FormMessage />
                </FormItem>
              )} />
               <FormField
                control={form.control}
                name="used"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3 shadow-sm">
                    <div className="space-y-0.5">
                      <FormLabel>Joke Used</FormLabel>
                      <FormDescription>
                        Mark this joke as used (e.g., told in a show).
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={isFormDisabled}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              {form.formState.errors.root && (
                /*
                  Not <FormMessage>: that reads FormFieldContext, which does not
                  exist out here. It rendered with the id
                  `undefined-form-item-message`, was referenced by no control and
                  carried no role — so the message was announced by nothing at
                  all. A root error is a statement about the whole form, which is
                  what role="alert" is for; it fires the moment the element
                  appears.
                */
                <p role="alert" className="text-sm font-medium text-error">
                  {form.formState.errors.root.message}
                </p>
              )}
              <div className="flex flex-col sm:flex-row gap-2 justify-between items-center">
                <AlertDialog
                  open={isDeleteOpen}
                  // While a delete is in flight the dialog cannot be dismissed
                  // — neither by Escape, nor by the overlay, nor by Cancel.
                  // Closing mid-request would leave the user on a form whose
                  // joke may or may not still exist.
                  onOpenChange={(nextOpen) => { if (!isDeleting) setIsDeleteOpen(nextOpen); }}
                >
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="destructive" disabled={isFormDisabled}>
                        <Trash2 className="mr-2 h-4 w-4" /> Delete Joke
                    </Button>
                  </AlertDialogTrigger>
                  {/* `aria-busy` belongs on the action button, not here: on the
                      content it covers the status paragraph below, and a live
                      region inside a busy subtree is held back until busy
                      clears — which for a successful delete never happens,
                      because the dialog unmounts. */}
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this joke?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This cannot be undone. The joke and every rating on it are deleted permanently.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={isDeleting}>Keep it</AlertDialogCancel>
                      <AlertDialogAction
                        // `preventDefault` is what keeps the dialog open:
                        // Radix closes on click by default, which unmounted
                        // this button before its own pending state could ever
                        // render, and dropped the user back on an unchanged
                        // form when the delete failed.
                        onClick={(event) => {
                          event.preventDefault();
                          handleDelete();
                        }}
                        disabled={isDeleting}
                        aria-busy={isDeleting}
                        className="bg-destructive hover:bg-destructive/90"
                      >
                         {isDeleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                         {isDeleting ? 'Deleting…' : 'Delete joke'}
                      </AlertDialogAction>
                      {/* The action button's label changes to "Deleting…"
                          while it holds focus, and a label change on the
                          focused element is not reliably announced. This is. */}
                      <p role="status" className="sr-only">
                        {isDeleting ? 'Deleting the joke…' : ''}
                      </p>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>

                <div className="flex flex-col sm:flex-row gap-2">
                    <Button type="button" variant="outline" onClick={returnToFeed} disabled={isFormDisabled}>
                        <ArrowLeft className="mr-2 h-4 w-4" /> Cancel
                    </Button>
                    <Button type="submit" disabled={isFormDisabled}>
                    {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                    {isSubmitting ? 'Saving…' : 'Save Changes'}
                    </Button>
                </div>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
