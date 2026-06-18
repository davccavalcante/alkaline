/**
 * Distribution smoke test for @takk/alkaline.
 *
 * Exercises the BUILT artifacts in dist/ exactly as a consumer would: the ESM and CJS core, the
 * SQLite cell, the task board, every secondary entry, and the compiled CLI run as a single Node
 * process (never through a tsx wrapper, so exit codes are the CLI's own). Any failure throws and
 * exits non-zero, so it gates publishing. Run after `pnpm build`.
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** Asserts a condition, throwing a labeled error on failure. */
function assert(condition, label) {
  if (!condition) {
    throw new Error(`smoke assertion failed: ${label}`);
  }
}

const checks = [];
function check(label, fn) {
  checks.push({ label, fn });
}

check('ESM core runs a durable workflow to completion', async () => {
  const { createRuntime, defineWorkflow, manualClock } = await import('../dist/index.js');
  const runtime = createRuntime({ clock: manualClock() });
  const flow = defineWorkflow({
    name: 'add',
    async handler(ctx, input) {
      return await ctx.step('sum', () => input.a + input.b);
    },
  });
  const run = await runtime.start(flow, { a: 2, b: 3 });
  assert(run.status === 'completed', 'completed');
  assert((await run.result()) === 5, 'result is 5');
});

check('CJS core loads', () => {
  const cjs = require('../dist/index.cjs');
  assert(typeof cjs.createRuntime === 'function', 'cjs createRuntime');
  assert(typeof cjs.defineWorkflow === 'function', 'cjs defineWorkflow');
});

check('SQLite cell persists, suspends, and resumes', async () => {
  const { createRuntime, defineWorkflow, manualClock } = await import('../dist/index.js');
  const { createSqliteStore } = await import('../dist/sqlite/index.js');
  const store = createSqliteStore();
  try {
    await store.open();
  } catch {
    process.stdout.write('     (skipped: node:sqlite unavailable on this runtime)\n');
    return;
  }
  const runtime = createRuntime({ store, clock: manualClock() });
  const flow = defineWorkflow({
    name: 'wait',
    async handler(ctx) {
      await ctx.waitForSignal('go');
      return 'ok';
    },
  });
  const run = await runtime.start(flow, null);
  assert(run.status === 'suspended', 'suspended on sqlite');
  await runtime.signal(run.id, 'go');
  const record = await runtime.getExecution(run.id);
  assert(record.status === 'completed', 'resumed on sqlite');
  await runtime.close();
});

check('board claims and reclaims a zombie task', async () => {
  const { createMemoryStore, manualClock } = await import('../dist/index.js');
  const { createBoard } = await import('../dist/board/index.js');
  const clock = manualClock();
  const store = createMemoryStore();
  await store.open();
  const board = createBoard({ store, clock, leaseMs: 1000 });
  const task = await board.createTask({ title: 'work' });
  await board.claim(task.id, 'agent-1');
  clock.advance(2000);
  const reclaimed = await board.reclaimZombies();
  assert(reclaimed.length === 1, 'reclaimed one zombie');
});

check('every secondary entry loads', async () => {
  const entries = ['store', 'sqlite', 'postgres', 'redis', 'board', 'replay', 'mcp', 'edge'];
  for (const entry of entries) {
    const module = await import(`../dist/${entry}/index.js`);
    assert(Object.keys(module).length > 0, `${entry} has exports`);
  }
});

check('compiled CLI runs as a single node process with correct exit codes', () => {
  const cliPath = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
  const version = spawnSync('node', [cliPath, 'version'], { encoding: 'utf8' });
  assert(version.status === 0, 'cli version exit 0');
  assert(version.stdout.trim().length > 0, 'cli version prints');

  const help = spawnSync('node', [cliPath, 'help'], { encoding: 'utf8' });
  assert(help.status === 0, 'cli help exit 0');
  assert(help.stdout.includes('alkaline'), 'cli help mentions alkaline');

  const unknown = spawnSync('node', [cliPath, 'frobnicate'], { encoding: 'utf8' });
  assert(unknown.status === 64, 'cli unknown command exit 64');
});

let failures = 0;
for (const { label, fn } of checks) {
  try {
    await fn();
    process.stdout.write(`ok   ${label}\n`);
  } catch (error) {
    failures += 1;
    process.stdout.write(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

if (failures > 0) {
  process.stdout.write(`\n${failures} smoke check(s) failed.\n`);
  process.exit(1);
}
process.stdout.write(`\nall ${checks.length} smoke checks passed.\n`);
