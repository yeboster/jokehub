import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { canonical, prepare, summarize } from './core';
import { MODELS, requestsSchema, type Capture } from './types';

const load = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
const json = (value: unknown) => `${canonical(value)}\n`;
function options(argv: string[], allowed: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!allowed.includes(flag) || values.has(flag)) throw new Error('Unknown or duplicate option');
    if (flag === '--allow-live' || flag === '--dry-run') { values.set(flag, 'true'); continue; }
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing option value');
    values.set(flag, value);
  }
  return values;
}
function required(values: Map<string, string>, name: string): string {
  const value = values.get(name); if (!value) throw new Error(`Required option ${name}`); return value;
}
function integer(values: Map<string, string>, name: string): number {
  const value = required(values, name);
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`Invalid integer ${name}`);
  return Number(value);
}
async function writePair(out: string, values: Record<string, unknown>): Promise<void> {
  // Exclusive directory creation prevents replacing any existing packet/capture.
  await mkdir(out, { mode: 0o700 });
  try { for (const [name, value] of Object.entries(values)) await writeFile(join(out, name), json(value), { flag: 'wx', mode: 0o600 }); }
  catch (error) { await rm(out, { recursive: true, force: true }); throw error; }
}
/** Commit of the checkout in the working directory; its generation code must be committed. */
function checkoutRevision(): string {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--', 'src', 'package.json')) throw new Error('Commit or discard changes under src first');
  return git('rev-parse', 'HEAD');
}
/** Loads the generation flow of the checkout in the working directory, not the one holding this script. */
async function checkoutModules() {
  const load = async (path: string) => {
    const loaded = await import(pathToFileURL(resolve(path)).href);
    return { ...loaded.default, ...loaded };
  };
  const { ai } = await load('src/ai/ai-instance.ts');
  const { generateJoke } = await load('src/ai/flows/generate-joke-flow.ts');
  const { resetModelHealth } = await load('src/ai/modelHealth.ts');
  return { ai, generateJoke, resetModelHealth };
}
export async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  if (command === 'prepare') {
    const opts = options(args, ['--requests', '--old', '--new', '--seed', '--out']);
    const out = required(opts, '--out');
    const packet = prepare(await load(required(opts, '--requests')), await load(required(opts, '--old')), await load(required(opts, '--new')), required(opts, '--seed'));
    await writePair(out, { 'blind.json': packet.blind, 'key.json': packet.key });
  } else if (command === 'summarize') {
    const opts = options(args, ['--blind', '--key', '--ratings', '--old', '--new', '--out']);
    const out = required(opts, '--out');
    if (!opts.has('--old') || !opts.has('--new')) throw new Error('Both frozen captures required for complete telemetry summary');
    const summary = summarize(await load(required(opts, '--blind')), await load(required(opts, '--key')), await load(required(opts, '--ratings')), await load(required(opts, '--old')), await load(required(opts, '--new')));
    await writeFile(out, json(summary), { flag: 'wx', mode: 0o600 });
    const { counts, status } = summary.quality;
    console.log(`Preferred new: ${counts.newWins}, old: ${counts.oldWins}, ties: ${counts.ties} (quality: ${status}).`);
  } else if (command === 'capture-live') {
    const opts = options(args, ['--allow-live', '--max-model-calls', '--max-cases', '--adapter', '--old-revision', '--new-revision', '--old-max-calls', '--new-max-calls', '--requests', '--out']);
    if (opts.get('--allow-live') !== 'true') throw new Error('Literal --allow-live required');
    const maxModelCalls = integer(opts, '--max-model-calls'), maxCases = integer(opts, '--max-cases');
    const plan = (variant: 'old' | 'new') => {
      const revision = required(opts, `--${variant}-revision`), calls = integer(opts, `--${variant}-max-calls`);
      if (!/^[a-f0-9]{40}$/.test(revision) || (calls !== 2 && calls !== 4)) throw new Error('Pinned revision and 2/4 variant ceiling required');
      return { revision, maxModelCalls: calls as 2 | 4 };
    };
    const old = plan('old'), next = plan('new'), adapterPath = required(opts, '--adapter'), out = required(opts, '--out');
    const requests = requestsSchema.parse(await load(required(opts, '--requests')));
    if (requests.cases.length > maxCases || requests.cases.length * (old.maxModelCalls + next.maxModelCalls) > maxModelCalls) throw new Error('Declared allocation exceeds budget');
    await mkdir(out, { mode: 0o700 });
    try {
      const { captureLive } = await import('./live');
      const captures = await captureLive(requests, { allowLive: true, maxModelCalls, maxCases, adapterPath, old, new: next });
      await writeFile(join(out, 'old.json'), json(captures.old), { flag: 'wx', mode: 0o600 });
      await writeFile(join(out, 'new.json'), json(captures.new), { flag: 'wx', mode: 0o600 });
    } catch (error) { await rm(out, { recursive: true, force: true }); throw error; }
  } else if (command === 'capture-flow') {
    const opts = options(args, ['--allow-live', '--dry-run', '--variant', '--max-model-calls', '--model', '--pause-ms', '--requests', '--out']);
    if (opts.has('--allow-live') === opts.has('--dry-run')) throw new Error('Exactly one of --allow-live and --dry-run required');
    const variantId = required(opts, '--variant'), maxModelCalls = integer(opts, '--max-model-calls'), out = required(opts, '--out');
    const model = (opts.get('--model') ?? 'googleai/gemini-helium') as Capture['model'];
    if (!MODELS.includes(model)) throw new Error('Unsupported model');
    const pauseMs = opts.has('--pause-ms') ? integer(opts, '--pause-ms') : undefined;
    const requests = requestsSchema.parse(await load(required(opts, '--requests')));
    const revision = checkoutRevision();
    const { captureFlow } = await import('./flow');
    const { capture, prompts } = await captureFlow(requests, { variantId, revision, model, temperature: 1.1, maxModelCalls, pauseMs, kind: opts.has('--allow-live') ? 'live' : 'mock' }, await checkoutModules());
    await writePair(out, { 'capture.json': capture, 'prompts.json': prompts });
    const failures = capture.records.flatMap(r => (r.status === 'failure' ? [`${r.caseId}: ${r.errorCode}`] : []));
    console.log(`${variantId} at ${revision.slice(0, 7)}: ${capture.records.length - failures.length} of ${capture.records.length} cases captured with ${prompts.length} model calls${opts.has('--dry-run') ? ' (dry run, no real call)' : ''}.${failures.length ? `\nFailed: ${failures.join(', ')}` : ''}`);
  } else if (command === 'rate') {
    const opts = options(args, ['--blind', '--rater', '--out']);
    const out = required(opts, '--out'), rater = required(opts, '--rater');
    const { rateBlind } = await import('./rate');
    const blind = await load(required(opts, '--blind'));
    const terminal = createInterface({ input: process.stdin });
    const lines = terminal[Symbol.asyncIterator]();
    // End of input (Ctrl-D) saves what was rated, like q.
    const ask = async (question: string) => { process.stdout.write(question); const line = await lines.next(); return line.done ? 'q' : line.value; };
    try { await writeFile(out, json(await rateBlind(blind, rater, ask, line => console.log(line))), { flag: 'wx', mode: 0o600 }); }
    finally { terminal.close(); }
  } else throw new Error('Expected prepare, rate, summarize, capture-flow or capture-live');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => { console.error('Evaluation command failed: check options, schemas, hashes, budgets, a clean checkout and exclusive output paths.'); process.exitCode = 1; });
}
