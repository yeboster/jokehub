"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Loader2, Wand2, PlusCircle, ArrowLeft, ShieldAlert } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import type { User } from 'firebase/auth';

import { useAuth } from '@/contexts/AuthContext';
import { useJokes } from '@/contexts/JokeContext';
import Header from '@/components/header';
import AddJokeForm, { type JokeFormDraft, type JokeFormPrefill, type JokeFormValues } from '@/components/add-joke-form';
import PageLoading from '@/components/PageLoading';
import GenerationControls from '@/components/joke-studio/GenerationControls';
import GeneratedBatch, { modelLabel } from '@/components/joke-studio/GeneratedBatch';
import SamplesPanel from '@/components/joke-studio/SamplesPanel';
import TastePanel from '@/components/joke-studio/TastePanel';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { ToastAction } from '@/components/ui/toast';
import { useToast } from '@/hooks/use-toast';
import { useGenerationFeedback } from '@/hooks/useGenerationFeedback';
import { useJokeGeneration } from '@/hooks/useJokeGeneration';
import { useJokeSamples } from '@/hooks/useJokeSamples';
import { useRememberedModel } from '@/hooks/useRememberedModel';
import { useStudioBatches } from '@/hooks/useStudioBatches';
import { normalizeJokeKey, type JokeMode } from '@/lib/jokeGenerationContract';
import { GENERATION_STAGE_LABELS } from '@/lib/generationProgress';
import { clearAllStoredBatches, isBatchListFull, readStoredDraft, readStoredSettings, recentGeneratedHistory, savesInFlight, sessionStorageOrNull, studioDraftKey, studioId, writeStoredDraft, writeStoredSettings, type StudioBatch, type StudioJoke, type StudioSettings } from '@/lib/studioBatches';
import type { FeedbackUpsertInput, FeedbackVote } from '@/lib/tasteProfile';

const AI_SOURCE = 'AI Assistant';

/** Context a feedback record carries about the batch a joke came from. */
function batchContext(batch: Pick<StudioBatch, 'mode' | 'model' | 'topicHint' | 'requestId'>) {
  return {
    mode: batch.mode,
    model: batch.model,
    ...(batch.topicHint ? { topicHint: batch.topicHint } : {}),
    ...(batch.requestId ? { requestId: batch.requestId } : {}),
  };
}

export default function AddJokePage() {
  const { user, loading } = useAuth();
  // Signing out on this page drops the batches, form draft and settings kept in this tab.
  const signedIn = useRef(false);
  useEffect(() => {
    if (user) signedIn.current = true;
    else if (!loading && signedIn.current) {
      clearAllStoredBatches(sessionStorageOrNull());
      signedIn.current = false;
    }
  }, [user, loading]);
  if (loading) return <PageLoading label="Checking your sign-in…" />;
  // UID-keyed lifecycle keeps request authority and memory local to one session.
  return <AddJokeSession key={user ? `uid:${user.uid}` : 'signed-out'} />;
}

function AddJokeSession() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/auth?redirect=/add-joke');
    }
  }, [user, authLoading, router]);

  if (authLoading) {
    return <PageLoading label="Checking your sign-in…" />;
  }

  if (!user) {
     return (
        <div className="container mx-auto px-4 py-8 sm:px-6 md:py-12">
            <Header title="Add New Joke" />
            <Card className="max-w-md mx-auto">
                <CardHeader>
                    <CardTitle as="h2" className="text-error">Access Denied</CardTitle>
                </CardHeader>
                <CardContent>
                    <div className="mb-4 p-3 rounded-md bg-error/10 border border-error/30 text-error flex items-center">
                        <ShieldAlert className="mr-2 h-5 w-5 flex-shrink-0" />
                        <p>You must be logged in to add a new joke.</p>
                    </div>
                    <Button onClick={() => router.push('/auth?redirect=/add-joke')}>
                        Log In or Sign Up
                    </Button>
                </CardContent>
            </Card>
        </div>
     );
  }

  return <JokeStudio user={user} />;
}

type EditLink = { jokeId: string; batch: Pick<StudioBatch, 'mode' | 'model' | 'topicHint' | 'requestId'> };
function editLinkFor(batch: StudioBatch, joke: StudioJoke): EditLink {
  return { jokeId: joke.id, batch: { mode: batch.mode, model: batch.model, topicHint: batch.topicHint, requestId: batch.requestId } };
}
/** What the server should hold for one card's generated text. */
type CardFeedback = { vote: FeedbackVote | null; reason?: string; saved: boolean };

function savedAsGenerated(joke: StudioJoke) {
  return joke.status === 'saved' && normalizeJokeKey(joke.savedText ?? joke.jokeText) === normalizeJokeKey(joke.jokeText);
}

function JokeStudio({ user }: { user: User }) {
  const { addJoke } = useJokes();
  const router = useRouter();
  const { toast } = useToast();

  const [model, chooseModel] = useRememberedModel();
  // Kept for the tab: a visit to a saved joke must not reset the next batch.
  const [settings, setSettings] = useState(() => readStoredSettings(sessionStorageOrNull(), user.uid));
  useEffect(() => { writeStoredSettings(sessionStorageOrNull(), user.uid, settings); }, [user.uid, settings]);
  const changeSettings = (change: Partial<StudioSettings>) => setSettings(previous => ({ ...previous, ...change }));
  const { temperature, topicHint, mode, count, useTasteProfile } = settings;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [prefill, setPrefill] = useState<JokeFormPrefill | null>(null);
  const [formSaving, setFormSaving] = useState(false);

  const { batches, addBatch, removeBatch, restoreBatch, updateJoke, updateJokes, findJoke } = useStudioBatches(user.uid);
  const [restoredDraft] = useState(() => readStoredDraft(sessionStorageOrNull(), user.uid));
  // A restored draft keeps its card, unless that card was saved or dropped meanwhile.
  const [editing, setEditing] = useState<EditLink | null>(() => {
    const batch = batches.find(entry => entry.jokes.some(joke => joke.id === restoredDraft?.jokeId));
    const joke = batch?.jokes.find(entry => entry.id === restoredDraft?.jokeId);
    return batch && joke?.status === 'idle' ? editLinkFor(batch, joke) : null;
  });
  const feedback = useGenerationFeedback(user);
  const samples = useJokeSamples(user);
  const generation = useJokeGeneration(user, ({ result, request, requestId }) => {
    const batch: StudioBatch = {
      id: studioId('batch'),
      createdAt: new Date().toISOString(),
      topicHint: request.topicHint,
      mode: request.mode,
      model: result.model,
      requestId,
      requestedCount: result.requestedCount,
      jokes: result.jokes.map(joke => ({ id: studioId('joke'), jokeText: joke.jokeText, category: joke.category, status: 'idle', vote: null })),
    };
    // A batch holding focus (a reason being typed, a focused button) stays open.
    const focusedBatch = document.activeElement?.closest('[data-batch-id]')?.getAttribute('data-batch-id');
    addBatch(batch);
    // The new batch opens; older ones fold away.
    setExpanded({ [batch.id]: true, ...(focusedBatch ? { [focusedBatch]: true } : {}) });
  });

  // The buttons that start a run elsewhere disappear or disable; focus moves here.
  const generateButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const editLink = useRef<EditLink | null>(editing);
  // Edit links waiting for the form to accept their prefill.
  const pendingLinks = useRef(new Map<string, EditLink>());
  const feedbackOps = useRef(new Map<string, number>());
  // Per card: the state the server should end with, and a write queue so
  // writes land in order. Each write sends the whole state.
  const desiredFeedback = useRef(new Map<string, CardFeedback>());
  const feedbackQueue = useRef(new Map<string, Promise<unknown>>());

  const announceSaved = useCallback((id: string) => {
    toast({
      title: 'Joke saved',
      description: 'It is in your collection now.',
      action: <ToastAction altText="View the saved joke" asChild><Link href={`/joke/${id}`}>View</Link></ToastAction>,
    });
  }, [toast]);

  const feedbackFailed = useCallback(() => {
    toast({ title: "Couldn't save feedback", description: 'Your vote was not recorded. Please try again.', variant: 'destructive' });
  }, [toast]);

  const recordSave = useCallback(async (input: FeedbackUpsertInput) => {
    try {
      await feedback.record(input);
    } catch (error) {
      console.error('Error recording saved-joke feedback:', error);
      if (mounted.current) feedbackFailed();
    }
  }, [feedback, feedbackFailed]);

  const startGeneration = (settings: { topicHint: string; mode: JokeMode; count: number }) => {
    void generation.generate({
      ...settings, model, temperature, useTasteProfile,
      recentGeneratedJokes: recentGeneratedHistory(batches),
    });
  };
  const handleGenerate = () => startGeneration({ topicHint: topicHint.trim(), mode, count });
  // The short batch's own topic and style: the controls may have changed since.
  const handleGenerateMissing = (batch: StudioBatch, missing: number) => {
    generateButton.current?.focus();
    startGeneration({ topicHint: batch.topicHint, mode: batch.mode, count: missing });
  };
  const handleRetry = () => {
    generateButton.current?.focus();
    handleGenerate();
  };

  const currentFeedback = (joke: StudioJoke): CardFeedback =>
    desiredFeedback.current.get(joke.id) ?? { vote: joke.vote, reason: joke.reason, saved: savedAsGenerated(joke) };

  /** Queue a write of the card's desired state behind its earlier writes. */
  const writeCardFeedback = (joke: StudioJoke, batch: StudioBatch) => {
    const previous = feedbackQueue.current.get(joke.id) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(() => {
      const state = currentFeedback(joke);
      return feedback.record({
        jokeText: joke.jokeText, category: joke.category,
        vote: state.vote, reason: state.reason ?? null, saved: state.saved,
        ...batchContext(batch),
      });
    });
    feedbackQueue.current.set(joke.id, write);
    return write;
  };

  const markSavedFeedback = (joke: StudioJoke, batch: StudioBatch) => {
    desiredFeedback.current.set(joke.id, { ...currentFeedback(joke), saved: true });
    writeCardFeedback(joke, batch).catch(error => {
      console.error('Error recording saved-joke feedback:', error);
      if (mounted.current) feedbackFailed();
    });
  };

  const handleSave = async (target: StudioJoke) => {
    const found = findJoke(target.id);
    if (!found || found.joke.status !== 'idle' || savesInFlight.has(target.id)) return;
    const { batch, joke } = found;
    savesInFlight.add(joke.id);
    updateJoke(joke.id, entry => ({ ...entry, status: 'saving' }));
    // A direct save ends any edit of the same card; the form keeps its text.
    if (editLink.current?.jokeId === joke.id) { editLink.current = null; setEditing(null); }
    try {
      const id = await addJoke({ text: joke.jokeText, category: joke.category, source: AI_SOURCE });
      if (!id) throw new Error('The joke was not saved.');
      // Also after leaving the studio: a card that forgets its save invites a duplicate.
      updateJoke(joke.id, entry => ({ ...entry, status: 'saved', savedJokeId: id, savedText: joke.jokeText }));
      if (mounted.current) announceSaved(id);
      markSavedFeedback(joke, batch);
    } catch (error) {
      // The context has already announced the failure.
      console.error('Error saving generated joke:', error);
      updateJoke(joke.id, entry => ({ ...entry, status: 'idle' }));
    } finally {
      savesInFlight.delete(joke.id);
    }
  };

  /** Optimistic vote/reason change; rolled back only if no later change replaced it. */
  const changeFeedback = async (joke: StudioJoke, batch: StudioBatch, next: Pick<CardFeedback, 'vote' | 'reason'>) => {
    const previous = currentFeedback(joke);
    const op = (feedbackOps.current.get(joke.id) ?? 0) + 1;
    feedbackOps.current.set(joke.id, op);
    desiredFeedback.current.set(joke.id, { ...previous, ...next });
    updateJoke(joke.id, entry => ({ ...entry, ...next }));
    try {
      await writeCardFeedback(joke, batch);
    } catch (error) {
      console.error('Error recording generation feedback:', error);
      if (!mounted.current) return;
      if (feedbackOps.current.get(joke.id) === op) {
        desiredFeedback.current.set(joke.id, previous);
        updateJoke(joke.id, entry => ({ ...entry, vote: previous.vote, reason: previous.reason }));
      }
      feedbackFailed();
    }
  };

  // Votes on jokes that are never saved are the only record of what the user rejects.
  const handleVote = (target: StudioJoke, kind: FeedbackVote) => {
    const found = findJoke(target.id);
    if (!found) return;
    const vote = currentFeedback(found.joke).vote === kind ? null : kind;
    // A reason explains one vote; changing the vote drops it.
    void changeFeedback(found.joke, found.batch, { vote, reason: undefined });
  };

  const handleReason = (target: StudioJoke, text: string) => {
    const found = findJoke(target.id);
    if (!found) return;
    const state = currentFeedback(found.joke);
    const reason = text.trim();
    if (!state.vote || reason === (state.reason ?? '')) return;
    void changeFeedback(found.joke, found.batch, { vote: state.vote, reason: reason || undefined });
  };

  const handleEdit = (batch: StudioBatch, joke: StudioJoke) => {
    if (formSaving) return;
    const key = studioId('edit');
    pendingLinks.current.set(key, editLinkFor(batch, joke));
    setPrefill({ key, text: joke.jokeText, category: joke.category, source: AI_SOURCE });
  };

  // The link moves only once the form actually shows the card's joke; a
  // declined or ignored prefill leaves the current link alone.
  const handlePrefillApplied = useCallback((key: string) => {
    const link = pendingLinks.current.get(key);
    pendingLinks.current.clear();
    if (!link) return;
    editLink.current = link;
    setEditing(link);
  }, []);

  const draftValues = useRef<JokeFormDraft | null>(restoredDraft);
  const storeDraft = useCallback(() => {
    if (draftValues.current) writeStoredDraft(sessionStorageOrNull(), user.uid, { ...draftValues.current, jokeId: editLink.current?.jokeId });
  }, [user.uid]);
  const handleDraftChange = useCallback((values: JokeFormDraft) => {
    draftValues.current = { text: values.text, category: values.category, source: values.source };
    storeDraft();
  }, [storeDraft]);
  // The link can change while the text does not (Edit, "Stop linking").
  useEffect(() => { storeDraft(); }, [editing, storeDraft]);

  const stopEditing = () => { editLink.current = null; setEditing(null); };

  const handleRemoveBatch = (batch: StudioBatch) => {
    const index = batches.indexOf(batch);
    const neighbour = batches[index + 1] ?? batches[index - 1];
    // The form keeps its text, but its card is going away.
    if (batch.jokes.some(joke => joke.id === editLink.current?.jokeId)) stopEditing();
    // The pressed button goes with the batch; focus moves to the next one.
    const toggle = neighbour && document.querySelector<HTMLElement>(`[data-batch-id="${neighbour.id}"] button`);
    (toggle ?? generateButton.current)?.focus();
    removeBatch(batch.id);
    toast({
      title: 'Batch removed',
      description: 'Saved jokes stay in your collection.',
      duration: 10_000,
      action: <ToastAction altText="Put the batch back" onClick={() => restoreBatch(batch)}>Undo</ToastAction>,
    });
  };

  /** The form that would report its reset is gone; drop the draft unless a newer one replaced it. */
  const forgetSavedDraft = (text: string) => {
    savesInFlight.delete(studioDraftKey(user.uid));
    const storage = sessionStorageOrNull();
    if (readStoredDraft(storage, user.uid)?.text === text) writeStoredDraft(storage, user.uid, { text: '', category: '', source: '' });
  };

  const handleFormSave = async (data: JokeFormValues) => {
    const link = editLink.current;
    const draftKey = studioDraftKey(user.uid);
    setFormSaving(true);
    savesInFlight.add(draftKey);
    // The linked card cannot also be saved from its own button meanwhile.
    if (link) { savesInFlight.add(link.jokeId); updateJoke(link.jokeId, entry => ({ ...entry, status: 'saving' })); }
    try {
      // Deliberately no catch: `AddJokeForm` resets only when this resolves,
      // so a failed write must reject and keep the user's text. The context
      // announces the failure.
      const id = await addJoke(data);
      if (!id) throw new Error('The joke was not saved.');
      if (mounted.current) announceSaved(id);
      else forgetSavedDraft(data.text);
      if (!link) return;
      if (editLink.current === link) { editLink.current = null; if (mounted.current) setEditing(null); }
      updateJoke(link.jokeId, entry => ({ ...entry, status: 'saved', savedJokeId: id, savedText: data.text }));
      const found = findJoke(link.jokeId);
      if (found && normalizeJokeKey(data.text) === normalizeJokeKey(found.joke.jokeText)) {
        // Saved unchanged: it is the card's own record, so it joins its queue.
        markSavedFeedback(found.joke, found.batch);
      } else {
        // The record is about the joke the user kept: the edited text.
        void recordSave({ jokeText: data.text, category: data.category, saved: true, ...batchContext(link.batch) });
      }
    } catch (error) {
      if (link) updateJoke(link.jokeId, entry => entry.status === 'saving' ? { ...entry, status: 'idle' } : entry);
      throw error;
    } finally {
      savesInFlight.delete(draftKey);
      if (link) savesInFlight.delete(link.jokeId);
      if (mounted.current) setFormSaving(false);
    }
  };

  // The server record is gone: later writes for these cards start from nothing.
  const forgetFeedback = (matches: (joke: StudioJoke) => boolean) => {
    for (const batch of batches) {
      for (const joke of batch.jokes) {
        if (matches(joke)) desiredFeedback.current.set(joke.id, { vote: null, saved: false });
      }
    }
    updateJokes(matches, joke => ({ ...joke, vote: null, reason: undefined }));
  };

  const handleFeedbackRemoved = (item: { jokeText: string }) => {
    const key = normalizeJokeKey(item.jokeText);
    forgetFeedback(joke => normalizeJokeKey(joke.jokeText) === key);
  };

  const handleFeedbackReset = () => {
    forgetFeedback(() => true);
  };

  const { isGenerating, progressStage, progressModel, requestId, error: generationError, elapsedSeconds } = generation;
  const statusText = isGenerating
    ? progressStage
      ? `${GENERATION_STAGE_LABELS[progressStage]}…${progressModel ? ` (${modelLabel(progressModel)})` : ''}`
      : 'Connecting securely…'
    : generation.cancelled ? 'Generation cancelled.' : '';

  return (
    /*
      Round 4's reduced-motion policy is a CSS media query and cannot reach
      animations framer-motion drives in JS. `reducedMotion="user"` reads the
      same OS setting and drops transform/layout animation while keeping
      opacity, which is the one channel the policy allows.
    */
    <MotionConfig reducedMotion="user">
      <div className="container mx-auto px-4 py-8 sm:px-6 md:py-12">
        <Header title="Craft a New Joke" />
        {/* One column on a phone, in DOM order: the samples and feedback lists
            can run to dozens of items, so they come after the assistant. On
            large screens they sit under the form, beside the assistant.
            `grid-cols-1` lets the column be narrower than a long word. */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-3 lg:grid-rows-[auto_1fr] lg:gap-y-6 max-w-6xl mx-auto">

          {/* Left column, top: the form */}
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader>
                <CardTitle as="h2" className="flex items-center">
                  <PlusCircle className="mr-2 h-5 w-5 text-primary"/> Your New Joke
                </CardTitle>
                <CardDescription className="text-sm">
                  {editing ? 'Editing a generated joke. Saving marks it saved in its batch.' : 'Fill in the form to add a new joke manually, or press Edit on a generated joke.'}
                </CardDescription>
                {editing && (
                  <Button variant="link" size="sm" className="h-auto justify-start p-0" onClick={stopEditing}>Stop linking to the generated joke</Button>
                )}
              </CardHeader>
              <CardContent>
                <AddJokeForm onAddJoke={handleFormSave} prefill={prefill} onPrefillApplied={handlePrefillApplied} initialDraft={restoredDraft} onDraftChange={handleDraftChange} />
              </CardContent>
            </Card>

            <Button variant="outline" onClick={() => router.push('/jokes')} className="w-full">
              <ArrowLeft className="mr-2 h-4 w-4" /> Back to Jokes List
            </Button>
          </div>

          {/* Right column: AI assistant and batches */}
          <div className="lg:col-span-2 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <Card>
              <CardHeader>
                <CardTitle as="h2" className="flex items-center">
                  <Wand2 className="mr-2 h-5 w-5 text-primary"/> AI Assistant
                </CardTitle>
                <CardDescription className="text-sm">
                  Generate batches, keep every joke you like, and vote so later batches fit your taste.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <GenerationControls
                  model={model} onModelChange={chooseModel}
                  temperature={temperature} onTemperatureChange={value => changeSettings({ temperature: value })}
                  topicHint={topicHint} onTopicHintChange={value => changeSettings({ topicHint: value })}
                  mode={mode} onModeChange={value => changeSettings({ mode: value })}
                  count={count} onCountChange={value => changeSettings({ count: value })}
                  useTasteProfile={useTasteProfile} onUseTasteProfileChange={value => changeSettings({ useTasteProfile: value })}
                  isGenerating={isGenerating} onGenerate={handleGenerate} onCancel={generation.cancel}
                  generateButtonRef={generateButton}
                />

                {/* Always in the DOM so it is a live region *before* the text
                    changes — a role="status" that mounts with its message
                    already inside it does not announce. */}
                <div role="status" aria-live="polite" className="text-sm text-center text-muted-foreground">{statusText}</div>
                {/* Only about a run of this visit, not batches restored from an earlier one. */}
                {(isGenerating || generationError || requestId || elapsedSeconds > 0) && (
                  <div className="space-y-1 text-center text-xs text-muted-foreground">
                    <p>Elapsed: {elapsedSeconds}s</p>
                    {requestId && <p className="break-all">Request ID: <code className="select-all">{requestId}</code></p>}
                  </div>
                )}
                {generationError && (
                  <div role="alert" className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
                    <p className="font-medium">Couldn&apos;t generate jokes</p>
                    <p className="text-sm">{generationError}</p>
                    {requestId && <p className="text-xs break-all">Request ID: <code className="select-all">{requestId}</code></p>}
                    <Button variant="outline" onClick={handleRetry} disabled={isGenerating}>Try again</Button>
                  </div>
                )}

                <AnimatePresence>
                  {isGenerating && (
                    <motion.div
                      key="loading"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="flex flex-col items-center justify-center min-h-[160px] bg-card rounded-lg border border-dashed p-4 text-center"
                    >
                      <Loader2 className="h-10 w-10 animate-spin text-primary mb-4" />
                      <p className="text-lg font-medium text-muted-foreground">Generating witty humor…</p>
                      <p className="text-sm text-muted-foreground">{elapsedSeconds >= 30 ? 'Still working. Model responses can take time; progress updates appear above.' : 'Live stages appear above as each step starts.'}</p>
                    </motion.div>
                  )}
                </AnimatePresence>

                {batches.length > 0 && (
                  <>
                    <Separator />
                    <div className="space-y-3">
                      <h3 className="text-lg font-semibold">Your batches</h3>
                      <p className="text-sm text-muted-foreground">Save every joke you like. Batches with unsaved jokes stay until you remove them or close this tab.</p>
                      {isBatchListFull(batches) && (
                        <p className="text-sm font-medium">This list holds {batches.length} batches. The next one replaces the oldest, so save its jokes or remove a batch first.</p>
                      )}
                      {batches.map((batch, index) => (
                        <GeneratedBatch
                          key={batch.id}
                          batch={batch}
                          expanded={expanded[batch.id] ?? index === 0}
                          onToggle={() => setExpanded(previous => ({ ...previous, [batch.id]: !(previous[batch.id] ?? index === 0) }))}
                          onSave={joke => { void handleSave(joke); }}
                          onEdit={handleEdit}
                          onVote={handleVote}
                          onReason={handleReason}
                          onAddSample={joke => { void samples.add(joke.jokeText); }}
                          inSamples={samples.hasSample}
                          addingSample={samples.isAdding}
                          editLocked={formSaving}
                          onGenerateMissing={handleGenerateMissing}
                          isGenerating={isGenerating}
                          onRemove={() => handleRemoveBatch(batch)}
                        />
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Left column, below the form: samples and what the AI learns */}
          <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-2">
            <SamplesPanel samples={samples} />
            <TastePanel feedback={feedback} onRemoved={handleFeedbackRemoved} onReset={handleFeedbackReset} />
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}
