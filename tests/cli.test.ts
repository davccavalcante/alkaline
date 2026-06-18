import { describe, expect, it } from 'vitest';
import { type CliIO, runCli } from '../src/cli/commands.js';
import {
  createMemoryStore,
  createRuntime,
  defineWorkflow,
  manualClock,
  type StateStore,
} from '../src/index.js';

function makeIO(store: StateStore): { io: CliIO; out: () => string; err: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    write: (text: string): void => {
      out.push(text);
    },
    error: (text: string): void => {
      err.push(text);
    },
    version: (): Promise<string> => Promise.resolve('1.0.0'),
    openStore: async (): Promise<StateStore> => {
      await store.open();
      return store;
    },
  };
  return { io, out: () => out.join(''), err: () => err.join('') };
}

describe('cli', () => {
  it('prints help and version', async () => {
    const help = makeIO(createMemoryStore());
    expect(await runCli(['help'], help.io)).toBe(0);
    expect(help.out()).toContain('alkaline');

    const version = makeIO(createMemoryStore());
    expect(await runCli(['version'], version.io)).toBe(0);
    expect(version.out()).toContain('1.0.0');
  });

  it('lists and shows executions held in a store', async () => {
    const store = createMemoryStore();
    const runtime = createRuntime({ store, clock: manualClock() });
    const flow = defineWorkflow({
      name: 'w',
      async handler(ctx) {
        return await ctx.step('s', () => 1);
      },
    });
    const run = await runtime.start(flow, null);

    const list = makeIO(store);
    expect(await runCli(['list'], list.io)).toBe(0);
    expect(list.out()).toContain(run.id);

    const show = makeIO(store);
    expect(await runCli(['show', run.id], show.io)).toBe(0);
    expect(show.out()).toContain('workflow');
  });

  it('returns a usage exit code for an unknown command and a missing id', async () => {
    const unknown = makeIO(createMemoryStore());
    expect(await runCli(['frobnicate'], unknown.io)).toBe(64);

    const show = makeIO(createMemoryStore());
    expect(await runCli(['show'], show.io)).toBe(64);
  });
});
