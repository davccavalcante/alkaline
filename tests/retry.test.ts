import { describe, expect, it } from 'vitest';
import { createMemoryStore, createRuntime, defineWorkflow, manualClock } from '../src/index.js';

/** A no-op delay so retry backoff does not consume real time in tests. */
const noDelay = (): Promise<void> => Promise.resolve();

describe('runtime: step retry', () => {
  it('retries a failing step and succeeds within maxAttempts', async () => {
    const runtime = createRuntime({ clock: manualClock(), delay: noDelay });
    let calls = 0;
    const flaky = defineWorkflow({
      name: 'flaky',
      async handler(ctx) {
        return await ctx.step(
          'unstable',
          () => {
            calls += 1;
            if (calls < 3) {
              throw new Error('transient');
            }
            return calls;
          },
          { retry: { maxAttempts: 5 } },
        );
      },
    });
    const run = await runtime.start(flaky, null);
    expect(run.status).toBe('completed');
    expect(await run.result()).toBe(3);
    expect(calls).toBe(3);
  });

  it('fails after exhausting maxAttempts', async () => {
    const runtime = createRuntime({ clock: manualClock(), delay: noDelay });
    let calls = 0;
    const doomed = defineWorkflow({
      name: 'doomed',
      async handler(ctx) {
        return await ctx.step(
          'always-fails',
          () => {
            calls += 1;
            throw new Error('nope');
          },
          { retry: { maxAttempts: 3 } },
        );
      },
    });
    const run = await runtime.start(doomed, null);
    expect(run.status).toBe('failed');
    expect(run.record.failure?.message).toBe('nope');
    expect(calls).toBe(3);
  });

  it('stops retrying when the error is not retryable', async () => {
    const runtime = createRuntime({ clock: manualClock(), delay: noDelay });
    let calls = 0;
    const fatal = defineWorkflow({
      name: 'fatal',
      async handler(ctx) {
        return await ctx.step(
          'boom',
          () => {
            calls += 1;
            throw new Error('fatal');
          },
          {
            retry: { maxAttempts: 5 },
            retryable: (error) => !(error instanceof Error && error.message === 'fatal'),
          },
        );
      },
    });
    const run = await runtime.start(fatal, null);
    expect(run.status).toBe('failed');
    expect(calls).toBe(1);
  });

  it('records the attempt count in history', async () => {
    const store = createMemoryStore();
    const runtime = createRuntime({ store, clock: manualClock(), delay: noDelay });
    let calls = 0;
    const counted = defineWorkflow({
      name: 'counted',
      async handler(ctx) {
        return await ctx.step(
          's',
          () => {
            calls += 1;
            if (calls < 2) {
              throw new Error('x');
            }
            return 'ok';
          },
          { retry: { maxAttempts: 3 } },
        );
      },
    });
    const run = await runtime.start(counted, null);
    const events = await store.readEvents(run.id);
    const stepEvent = events.find((event) => event.type === 'step');
    expect(stepEvent?.type).toBe('step');
    if (stepEvent?.type === 'step') {
      expect(stepEvent.attempts).toBe(2);
    }
  });

  it('applies a runtime-default retry policy to every step', async () => {
    const runtime = createRuntime({
      clock: manualClock(),
      delay: noDelay,
      retry: { maxAttempts: 4 },
    });
    let calls = 0;
    const flow = defineWorkflow({
      name: 'defaulted',
      async handler(ctx) {
        return await ctx.step('s', () => {
          calls += 1;
          if (calls < 4) {
            throw new Error('transient');
          }
          return calls;
        });
      },
    });
    const run = await runtime.start(flow, null);
    expect(run.status).toBe('completed');
    expect(calls).toBe(4);
  });
});

describe('runtime: continueAsNew', () => {
  it('restarts the workflow with fresh input and an empty history', async () => {
    const store = createMemoryStore();
    const runtime = createRuntime({ store, clock: manualClock() });
    const loop = defineWorkflow({
      name: 'loop',
      async handler(ctx, n: number): Promise<number> {
        await ctx.step(`tick-${n}`, () => n);
        if (n >= 3) {
          return n;
        }
        return ctx.continueAsNew(n + 1);
      },
    });
    const run = await runtime.start(loop, 0);
    expect(run.status).toBe('completed');
    expect(await run.result()).toBe(3);

    // History is reset on each continue; only the final run's single step remains.
    const events = await store.readEvents(run.id);
    const steps = events.filter((event) => event.type === 'step');
    expect(steps.length).toBe(1);
    if (steps[0]?.type === 'step') {
      expect(steps[0].name).toBe('tick-3');
    }
  });
});
