// @vitest-environment node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { main } from './cli';

// Each case starts several Node processes, which is slow on a busy machine.
const SUBPROCESS_TIMEOUT_MS = 30_000;
const run = promisify(execFile);

it('offline prepare/summarize run under subprocess import tripwire, deterministic exclusive outputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joke-offline-'));
  try {
    const loader = join(dir, 'tripwire.mjs');
    await writeFile(loader, `export async function resolve(specifier, context, next) { if (/genkit|firebase|dotenv|src\\/ai|src\\/app|src\\/lib\\/admin/.test(specifier)) throw new Error('FORBIDDEN_OFFLINE_IMPORT'); return next(specifier, context); }`);
    const fixtures = resolve('scripts/joke-evaluation/fixtures');
    const command = ['--import', 'tsx', '--loader', loader, 'scripts/joke-evaluation/cli.ts'];
    const prep = (out: string) => run(process.execPath, [...command, 'prepare', '--requests', join(fixtures, 'requests.v1.json'), '--old', join(fixtures, 'synthetic-old.v1.json'), '--new', join(fixtures, 'synthetic-new.v1.json'), '--seed', 'demo-v1', '--out', out]);
    await Promise.all([prep(join(dir, 'one')), prep(join(dir, 'two'))]);
    expect(await readFile(join(dir, 'one/blind.json'), 'utf8')).toBe(await readFile(join(dir, 'two/blind.json'), 'utf8'));
    await Promise.all([expect(prep(join(dir, 'one'))).rejects.toThrow(), run(process.execPath, [...command, 'summarize', '--blind', join(dir, 'one/blind.json'), '--key', join(dir, 'one/key.json'), '--ratings', join(fixtures, 'synthetic-ratings.v1.json'), '--old', join(fixtures, 'synthetic-old.v1.json'), '--new', join(fixtures, 'synthetic-new.v1.json'), '--out', join(dir, 'summary.json')])]);
    const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
    expect(summary.synthetic).toBe(true); expect(summary.quality.status).toBe('not-evaluated');
    expect(summary.reliability.plannedCases).toBe(8);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, SUBPROCESS_TIMEOUT_MS);
it('CLI rejects unknown flags and invalid capture-live options before adapter import or output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joke-live-gate-'));
  try {
    const adapter = join(dir, 'adapter.mjs'), marker = join(dir, 'IMPORTED');
    await writeFile(adapter, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'bad'); export default {};`);
    for (const flags of [[], ['--allow-live'], ['--allow-live', '--max-model-calls', '0']]) {
      await expect(main(['capture-live', '--adapter', adapter, '--requests', 'scripts/joke-evaluation/fixtures/requests.v1.json', '--out', join(dir, 'capture'), ...flags])).rejects.toThrow();
    }
    expect(await readdir(dir)).toEqual(['adapter.mjs']);
    await expect(main(['prepare', '--surprise', 'true'])).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
}, SUBPROCESS_TIMEOUT_MS);

it('capture-flow refuses to start without exactly one of --allow-live and --dry-run', async () => {
  const flags = ['capture-flow', '--variant', 'new', '--max-model-calls', '4', '--requests', 'scripts/joke-evaluation/fixtures/requests.flow.v1.json', '--out', join(tmpdir(), 'never-created')];
  await expect(main(flags)).rejects.toThrow('Exactly one');
  await expect(main([...flags, '--allow-live', '--dry-run'])).rejects.toThrow('Exactly one');
});
it('rate saves what was rated when the input ends early', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'joke-rate-'));
  try {
    const fixtures = resolve('scripts/joke-evaluation/fixtures');
    await main(['prepare', '--requests', join(fixtures, 'requests.v1.json'), '--old', join(fixtures, 'synthetic-old.v1.json'), '--new', join(fixtures, 'synthetic-new.v1.json'), '--seed', 'demo-v1', '--out', join(dir, 'packet')]);
    const child = run(process.execPath, ['--import', 'tsx', 'scripts/joke-evaluation/cli.ts', 'rate', '--blind', join(dir, 'packet/blind.json'), '--rater', 'me', '--out', join(dir, 'ratings.json')]);
    child.child.stdin?.end('a\nbetter ending\n');
    await child;
    const { rows } = JSON.parse(await readFile(join(dir, 'ratings.json'), 'utf8'));
    expect(rows.filter((row: { preference: string }) => row.preference !== 'unrateable')).toEqual([expect.objectContaining({ raterId: 'me', preference: 'A', reason: 'better ending' })]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, SUBPROCESS_TIMEOUT_MS);
