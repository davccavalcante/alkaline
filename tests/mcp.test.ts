import { describe, expect, it } from 'vitest';
import { createRuntime, defineWorkflow, manualClock } from '../src/index.js';
import { durableTool } from '../src/mcp/index.js';

describe('mcp: durable tool calls', () => {
  it('memoizes a tool call across replay and charges the budget', async () => {
    let calls = 0;
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'tooluse',
      async handler(ctx) {
        const tool = durableTool(ctx, (request) => {
          calls += 1;
          return { echo: request.name };
        });
        const first = await tool({ name: 'search', args: { q: 'x' } }, { costTokens: 10 });
        await ctx.waitForSignal('go');
        const second = await tool({ name: 'fetch' }, { costTokens: 10 });
        return [first, second];
      },
    });

    const run = await runtime.start(flow, null);
    expect(run.status).toBe('suspended');
    expect(calls).toBe(1);

    await runtime.signal(run.id, 'go');
    const record = await runtime.getExecution(run.id);
    expect(record?.status).toBe('completed');
    // The first call was replayed from history, not re-invoked; only the second ran.
    expect(calls).toBe(2);
    expect(record?.spent).toBe(20);
  });

  it('halts when tool costs exceed the budget', async () => {
    const runtime = createRuntime({ clock: manualClock() });
    const flow = defineWorkflow({
      name: 'expensive',
      async handler(ctx) {
        const tool = durableTool(ctx, () => 'ok');
        await tool({ name: 'a' }, { costTokens: 80 });
        await tool({ name: 'b' }, { costTokens: 80 });
        return 'done';
      },
    });
    const run = await runtime.start(flow, null, { budget: 100 });
    expect(run.status).toBe('failed');
    expect(run.record.failure?.code).toBe('ERR_BUDGET_EXCEEDED');
  });
});
