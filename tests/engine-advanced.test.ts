import { describe, expect, it } from 'vitest';
import {
  asExecutionId,
  createMemoryStore,
  createRuntime,
  defineWorkflow,
  manualClock,
} from '../src/index.js';

describe('runtime: durable timers', () => {
  it('suspends on a future timer and resumes when it is due', async () => {
    const clock = manualClock();
    const runtime = createRuntime({ clock });
    const sleeper = defineWorkflow({
      name: 'sleeper',
      async handler(ctx) {
        await ctx.sleep('nap', 1000);
        return 'awake';
      },
    });
    const run = await runtime.start(sleeper, null);
    expect(run.status).toBe('suspended');

    expect((await runtime.runDueTimers()).length).toBe(0);
    clock.advance(1000);
    expect((await runtime.runDueTimers()).length).toBe(1);

    const record = await runtime.getExecution(run.id);
    expect(record?.status).toBe('completed');
    expect(record?.output).toBe('awake');
  });

  it('does not suspend on a zero-length sleep', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'nosleep',
      async handler(ctx) {
        await ctx.sleep('t', 0);
        return 'immediate';
      },
    });
    const run = await runtime.start(flow, null);
    expect(run.status).toBe('completed');
  });
});

describe('runtime: pause, resume, cancel', () => {
  it('pauses, queues a signal, and resumes to completion', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'pausable',
      async handler(ctx) {
        await ctx.waitForSignal('go');
        return 'done';
      },
    });
    const run = await runtime.start(flow, null);
    expect((await runtime.pause(run.id)).status).toBe('paused');

    await runtime.signal(run.id, 'go');
    expect((await runtime.getExecution(run.id))?.status).toBe('paused');

    expect((await runtime.resume(run.id)).status).toBe('completed');
  });

  it('cancels an execution and refuses to signal it afterwards', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'cancelable',
      async handler(ctx) {
        await ctx.waitForSignal('go');
        return 'done';
      },
    });
    const run = await runtime.start(flow, null);
    expect((await runtime.cancel(run.id)).status).toBe('cancelled');
    await expect(runtime.signal(run.id, 'go')).rejects.toMatchObject({
      code: 'ERR_INVALID_INPUT',
    });
  });
});

describe('runtime: child suspension', () => {
  it('blocks a parent on a child that waits, then resumes both', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const childWait = defineWorkflow({
      name: 'childWait',
      async handler(ctx) {
        await ctx.waitForSignal('childGo');
        return 'child-done';
      },
    });
    runtime.register(childWait);
    const parentWait = defineWorkflow({
      name: 'parentWait',
      async handler(ctx) {
        const result = await ctx.child<string>('childWait', null);
        return ['parent', result];
      },
    });

    const run = await runtime.start(parentWait, null);
    expect(run.status).toBe('suspended');

    const childId = asExecutionId(`${run.id}:c0`);
    expect((await runtime.getExecution(childId))?.status).toBe('suspended');

    await runtime.signal(childId, 'childGo');

    const parent = await runtime.getExecution(run.id);
    expect(parent?.status).toBe('completed');
    expect(parent?.output).toEqual(['parent', 'child-done']);
  });
});

describe('runtime: battery and lifecycle errors', () => {
  it('swaps the cell without migrating, leaving the old work behind', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'pending',
      async handler(ctx) {
        await ctx.waitForSignal('go');
        return 1;
      },
    });
    const run = await runtime.start(flow, null);
    await runtime.swapStore(createMemoryStore(), { migrate: false });
    expect(await runtime.getExecution(run.id)).toBeUndefined();
  });

  it('rejects use after close', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    await runtime.close();
    await expect(runtime.start('anything', null)).rejects.toMatchObject({ code: 'ERR_CLOSED' });
  });

  it('rejects an unknown workflow and an unknown query', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    await expect(runtime.start('missing', null)).rejects.toMatchObject({
      code: 'ERR_INVALID_INPUT',
    });
    const flow = defineWorkflow({
      name: 'plain',
      async handler() {
        return 'ok';
      },
    });
    const run = await runtime.start(flow, null);
    await expect(runtime.query(run.id, 'nope')).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' });
  });
});
