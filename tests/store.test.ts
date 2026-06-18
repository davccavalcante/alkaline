import { describe, expect, it } from 'vitest';
import {
  asExecutionId,
  createMemoryStore,
  createRuntime,
  defineWorkflow,
  type ExecutionRecord,
  manualClock,
  type StateStore,
} from '../src/index.js';
import { createPostgresStore } from '../src/postgres/index.js';
import { createRedisStore } from '../src/redis/index.js';
import { createSqliteStore } from '../src/sqlite/index.js';
import { FakePostgres, FakeRedis } from './helpers.js';

const nodeMajor = Number(process.versions.node.split('.')[0]);
const skipSqlite = nodeMajor < 22;

async function conformance(makeStore: () => StateStore): Promise<void> {
  const store = makeStore();
  await store.open();

  const id = asExecutionId('exe_conformance_1');
  const record: ExecutionRecord = {
    id,
    workflow: 'w',
    status: 'running',
    input: { x: 1 },
    createdAt: 100,
    updatedAt: 100,
    attempt: 0,
    depth: 0,
    path: ['w'],
    spent: 0,
    cursorLength: 0,
  };
  await store.putExecution(record);
  expect((await store.getExecution(id))?.workflow).toBe('w');

  await store.putExecution({ ...record, status: 'completed', output: 42 });
  expect((await store.getExecution(id))?.status).toBe('completed');

  expect((await store.listExecutions()).length).toBe(1);
  expect((await store.listExecutions({ status: 'completed' })).length).toBe(1);
  expect((await store.listExecutions({ status: 'failed' })).length).toBe(0);
  expect((await store.listExecutions({ workflow: 'w' })).length).toBe(1);

  await store.appendEvents(id, [
    { type: 'rng', seq: 0, kind: 'now', value: 1 },
    { type: 'step', seq: 1, name: 's', status: 'completed', result: 7, at: 1 },
  ]);
  const events = await store.readEvents(id);
  expect(events.length).toBe(2);
  expect(events[0]?.type).toBe('rng');
  expect(events[1]?.type).toBe('step');

  await store.pushSignal(id, { name: 'go', payload: 1, enqueuedAt: 1, consumed: false });
  expect((await store.readSignals(id)).length).toBe(1);
  await store.setSignals(id, [{ name: 'go', payload: 1, enqueuedAt: 1, consumed: true }]);
  expect((await store.readSignals(id))[0]?.consumed).toBe(true);

  await store.putRecord('c', 'r1', { a: 1 });
  await store.putRecord('c', 'r2', { a: 2 });
  expect(await store.getRecord('c', 'r1')).toEqual({ a: 1 });
  expect((await store.listRecords('c')).length).toBe(2);
  await store.deleteRecord('c', 'r1');
  expect(await store.getRecord('c', 'r1')).toBeUndefined();

  const snapshot = await store.export();
  const destination = makeStore();
  await destination.open();
  await destination.import(snapshot);
  expect((await destination.getExecution(id))?.status).toBe('completed');
  expect((await destination.readEvents(id)).length).toBe(2);
  expect((await destination.listRecords('c')).length).toBe(1);
  await destination.close();

  await store.deleteExecution(id);
  expect(await store.getExecution(id)).toBeUndefined();
  await store.close();
}

async function runtimeRoundTrip(store: StateStore): Promise<void> {
  const runtime = createRuntime({ store, clock: manualClock() });
  const flow = defineWorkflow({
    name: 'rt',
    async handler(ctx, n: number) {
      const incremented = await ctx.step('inc', () => n + 1);
      await ctx.waitForSignal('go');
      return await ctx.step('double', () => incremented * 2);
    },
  });
  const run = await runtime.start(flow, 10);
  expect(run.status).toBe('suspended');
  await runtime.signal(run.id, 'go');
  const record = await runtime.getExecution(run.id);
  expect(record?.status).toBe('completed');
  expect(record?.output).toBe(22);
  await runtime.close();
}

const backends: ReadonlyArray<{
  readonly name: string;
  readonly make: () => StateStore;
  readonly skip: boolean;
}> = [
  { name: 'memory', make: () => createMemoryStore(), skip: false },
  { name: 'sqlite', make: () => createSqliteStore(), skip: skipSqlite },
  {
    name: 'redis (fake client)',
    make: () => createRedisStore({ client: new FakeRedis() }),
    skip: false,
  },
  {
    name: 'postgres (fake client)',
    make: () => createPostgresStore({ client: new FakePostgres() }),
    skip: false,
  },
];

for (const backend of backends) {
  describe(`store cell: ${backend.name}`, () => {
    it.skipIf(backend.skip)('passes the StateStore conformance suite', async () => {
      await conformance(backend.make);
    });
    it.skipIf(backend.skip)('drives a suspend and resume workflow', async () => {
      await runtimeRoundTrip(backend.make());
    });
  });
}
