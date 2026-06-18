import { describe, expect, it } from 'vitest';
import {
  createMemoryStore,
  createRuntime,
  defineWorkflow,
  type HistoryEvent,
  manualClock,
} from '../src/index.js';
import { formatTrace, historyDivergence, inspectExecution } from '../src/replay/index.js';

describe('replay: inspection', () => {
  it('summarizes and formats an execution trace', async () => {
    const store = createMemoryStore();
    const runtime = createRuntime({ store, clock: manualClock() });
    const flow = defineWorkflow({
      name: 'traced',
      async handler(ctx) {
        ctx.now();
        ctx.spend(5);
        return await ctx.step('compute', () => 1);
      },
    });
    const run = await runtime.start(flow, null);

    const trace = await inspectExecution(store, run.id);
    if (trace === undefined) {
      throw new Error('expected a trace');
    }
    expect(trace.summary.steps).toBe(1);
    expect(trace.summary.rngReads).toBe(1);
    expect(trace.summary.spentTokens).toBe(5);
    expect(trace.summary.status).toBe('completed');

    const rendered = formatTrace(trace);
    expect(rendered).toContain('execution');
    expect(rendered).toContain("step 'compute'");
  });

  it('returns undefined for a missing execution', async () => {
    const store = createMemoryStore();
    await store.open();
    const { asExecutionId } = await import('../src/index.js');
    expect(await inspectExecution(store, asExecutionId('exe_missing'))).toBeUndefined();
  });
});

describe('replay: divergence', () => {
  it('finds the first position where two histories differ', () => {
    const left: HistoryEvent[] = [{ type: 'rng', seq: 0, kind: 'now', value: 1 }];
    const right: HistoryEvent[] = [{ type: 'rng', seq: 0, kind: 'now', value: 2 }];
    expect(historyDivergence(left, right)).toBe(0);
    expect(historyDivergence(left, left)).toBe(-1);
    expect(
      historyDivergence(left, [
        ...left,
        { type: 'step', seq: 1, name: 's', status: 'completed', result: 1, at: 0 },
      ]),
    ).toBe(-1);
  });
});
