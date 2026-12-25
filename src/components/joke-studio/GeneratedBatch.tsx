"use client";

import { ChevronDown, Trash2, Wand2 } from 'lucide-react';
import { GEMINI_MODEL_LABELS, isGeminiModel } from '@/ai/models';
import { Button } from '@/components/ui/button';
import { shortBatchNotice, type StudioBatch, type StudioJoke } from '@/lib/studioBatches';
import type { FeedbackVote } from '@/lib/tasteProfile';
import GeneratedJokeCard from './GeneratedJokeCard';

export function modelLabel(model: string) {
  return isGeminiModel(model) ? GEMINI_MODEL_LABELS[model] : model;
}

export type CardHandlers = {
  onSave: (joke: StudioJoke) => void;
  onEdit: (batch: StudioBatch, joke: StudioJoke) => void;
  onVote: (joke: StudioJoke, vote: FeedbackVote) => void;
  onReason: (joke: StudioJoke, reason: string) => void;
  onAddSample: (joke: StudioJoke) => void;
  inSamples: (text: string) => boolean;
  addingSample: (text: string) => boolean;
  editLocked: boolean;
};

type Props = CardHandlers & {
  batch: StudioBatch; expanded: boolean; onToggle: () => void;
  /** Asks for the jokes a short batch is missing. */
  onGenerateMissing: (batch: StudioBatch, count: number) => void;
  isGenerating: boolean;
  onRemove: () => void;
};

export default function GeneratedBatch({ batch, expanded, onToggle, onGenerateMissing, isGenerating, onRemove, ...handlers }: Props) {
  const listId = `${batch.id}-jokes`;
  const time = new Date(batch.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const missing = Math.max(0, batch.requestedCount - batch.jokes.length);
  const notice = shortBatchNotice(batch.jokes.length, batch.requestedCount);
  return (
    <section data-batch-id={batch.id} className="rounded-lg border bg-muted/20" aria-label={`Batch from ${time}`}>
      <h4 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggle}
          className="flex w-full items-start justify-between gap-3 rounded-lg p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 space-y-0.5 break-words">
            <span className="block text-sm font-semibold">
              {time} · {missing > 0 ? `${batch.jokes.length} of ${batch.requestedCount} jokes` : `${batch.jokes.length} joke${batch.jokes.length === 1 ? '' : 's'}`}
              {batch.topicHint ? ` · ${batch.topicHint}` : ''}
            </span>
            <span className="block text-xs text-muted-foreground">
              {batch.mode === 'classic' ? 'Proven classics' : 'New jokes'} · by {modelLabel(batch.model)}
            </span>
          </span>
          <ChevronDown aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </h4>
      {/* Collapsed bodies stay mounted (only `hidden`), so cards keep their
          focus and any reason being typed when a new batch arrives. */}
      <div id={listId} className="px-3 pb-3" hidden={!expanded}>
            {notice && (
              <div className="mb-3 space-y-2">
                <p className="text-sm text-muted-foreground">{notice} Try again for the rest, or change the topic hint.</p>
                <Button variant="outline" size="sm" disabled={isGenerating} onClick={() => onGenerateMissing(batch, missing)}>
                  <Wand2 className="mr-1 h-4 w-4" /> Generate {missing} more
                </Button>
              </div>
            )}
            <ul className="space-y-3">
              {batch.jokes.map((joke, index) => (
                <GeneratedJokeCard
                  key={joke.id}
                  joke={joke}
                  position={index + 1}
                  inSamples={handlers.inSamples(joke.jokeText)}
                  addingSample={handlers.addingSample(joke.jokeText)}
                  editLocked={handlers.editLocked}
                  onSave={() => handlers.onSave(joke)}
                  onEdit={() => handlers.onEdit(batch, joke)}
                  onVote={vote => handlers.onVote(joke, vote)}
                  onReason={reason => handlers.onReason(joke, reason)}
                  onAddSample={() => handlers.onAddSample(joke)}
                />
              ))}
            </ul>
            {/* Not mid-save: the card has to be there to take the outcome. */}
            <Button variant="ghost" size="sm" className="mt-3 text-muted-foreground" disabled={batch.jokes.some(joke => joke.status === 'saving')} onClick={onRemove}>
              <Trash2 className="mr-1 h-4 w-4" /> Remove batch<span className="sr-only"> from {time}</span>
            </Button>
      </div>
    </section>
  );
}
