import { describe, expect, it } from 'vitest';
import { createMemoryStore, createRuntime, defineWorkflow, manualClock } from '../src/index.js';

describe('runtime: basic execution', () => {
  it('runs a workflow and returns its output', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const sum = defineWorkflow({
      name: 'sum',
      async handler(ctx, input: { a: number; b: number }) {
        return await ctx.step('add', () => input.a + input.b);
      },
    });
    const run = await runtime.start(sum, { a: 2, b: 3 });
    expect(run.status).toBe('completed');
    expect(await run.result()).toBe(5);
  });

  it('memoizes steps and does not re-run them on replay', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    let calls = 0;
    const memo = defineWorkflow({
      name: 'memo',
      async handler(ctx) {
        const first = await ctx.step('s1', () => {
          calls += 1;
          return 1;
        });
        await ctx.waitForSignal('go');
        return await ctx.step('s2', () => {
          calls += 1;
          return first + 1;
        });
      },
    });
    const run = await runtime.start(memo, null);
    expect(run.status).toBe('suspended');
    expect(calls).toBe(1);
    await runtime.signal(run.id, 'go');
    const record = await runtime.getExecution(run.id);
    expect(record?.status).toBe('completed');
    expect(record?.output).toBe(2);
    // s1 was replayed from history, not re-run; only s2 ran on the resume pass.
    expect(calls).toBe(2);
  });
});

describe('runtime: determinism', () => {
  it('records clock reads and replays them verbatim across a suspension', async () => {
    const clock = manualClock({ start: 1000 });
    const runtime = createRuntime({ clock });
    const timed = defineWorkflow({
      name: 'timed',
      async handler(ctx): Promise<readonly number[]> {
        const before = ctx.now();
        await ctx.waitForSignal('go');
        const after = ctx.now();
        return [before, after];
      },
    });
    const run = await runtime.start(timed, null);
    clock.advance(5000);
    await runtime.signal(run.id, 'go');
    const record = await runtime.getExecution(run.id);
    // The first read is replayed as 1000; the second is read live at 6000.
    expect(record?.output).toEqual([1000, 6000]);
  });

  it('produces identical histories for the same seed', async () => {
    const build = () => {
      const runtime = createRuntime({ clock: manualClock({ seed: 7 }) });
      const dice = defineWorkflow({
        name: 'dice',
        async handler(ctx): Promise<readonly number[]> {
          return [ctx.random(), ctx.random(), ctx.now()];
        },
      });
      return runtime.start(dice, null);
    };
    const left = await build();
    const right = await build();
    expect(await left.result()).toEqual(await right.result());
  });
});

describe('runtime: failure and budget', () => {
  it('fails when an uncaught step error propagates', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const boom = defineWorkflow({
      name: 'boom',
      async handler(ctx) {
        await ctx.step('explode', () => {
          throw new Error('kaboom');
        });
        return 'never';
      },
    });
    const run = await runtime.start(boom, null);
    expect(run.status).toBe('failed');
    expect(run.record.failure?.message).toBe('kaboom');
    await expect(run.result()).rejects.toThrow('kaboom');
  });

  it('halts the workflow when it spends past its token budget', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const greedy = defineWorkflow({
      name: 'greedy',
      async handler(ctx) {
        ctx.spend(60, 'prompt');
        ctx.spend(50, 'completion');
        return 'done';
      },
    });
    const run = await runtime.start(greedy, null, { budget: 100 });
    expect(run.status).toBe('failed');
    expect(run.record.failure?.code).toBe('ERR_BUDGET_EXCEEDED');
  });
});

describe('runtime: children and cycles', () => {
  it('runs child workflows to completion', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const double = defineWorkflow({
      name: 'double',
      async handler(ctx, n: number) {
        return await ctx.step('x2', () => n * 2);
      },
    });
    runtime.register(double);
    const chain = defineWorkflow({
      name: 'chain',
      async handler(ctx, n: number) {
        const once = await ctx.child<number>('double', n);
        return await ctx.child<number>('double', once);
      },
    });
    const run = await runtime.start(chain, 3);
    expect(run.status).toBe('completed');
    expect(await run.result()).toBe(12);
  });

  it('detects a cycle in the child call graph', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const loop = defineWorkflow({
      name: 'loop',
      async handler(ctx, n: number): Promise<number> {
        return await ctx.child<number>('loop', n);
      },
    });
    runtime.register(loop);
    const run = await runtime.start(loop, 1);
    expect(run.status).toBe('failed');
    expect(run.record.failure?.code).toBe('ERR_CYCLE_DETECTED');
  });
});

describe('runtime: signals, queries, and battery swap', () => {
  it('answers queries against materialized state', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const counter = defineWorkflow({
      name: 'counter',
      queries: { value: (state) => state ?? 0 },
      async handler(ctx) {
        ctx.setState(0);
        await ctx.waitForSignal('inc');
        ctx.setState(1);
        await ctx.waitForSignal('done');
        return 'ok';
      },
    });
    const run = await runtime.start(counter, null);
    expect(await runtime.query(run.id, 'value')).toBe(0);
    await runtime.signal(run.id, 'inc');
    expect(await runtime.query(run.id, 'value')).toBe(1);
  });

  it('swaps the battery cell and resumes on the new one', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const pending = defineWorkflow({
      name: 'pending',
      async handler(ctx) {
        await ctx.waitForSignal('go');
        return 'resumed';
      },
    });
    const run = await runtime.start(pending, null);
    expect(run.status).toBe('suspended');

    const fresh = createMemoryStore();
    await runtime.swapStore(fresh);
    expect(runtime.store).toBe(fresh);

    await runtime.signal(run.id, 'go');
    const record = await runtime.getExecution(run.id);
    expect(record?.status).toBe('completed');
    expect(record?.output).toBe('resumed');
  });
});
