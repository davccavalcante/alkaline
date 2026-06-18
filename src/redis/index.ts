/**
 * `@takk/alkaline/redis`: the Redis battery cell, driver-injected and zero-dependency.
 *
 * Alkaline never imports a Redis driver. You pass a client that speaks the common lowercase command
 * surface (ioredis, or node-redis wrapped to the same shape) and this cell maps executions, history
 * logs, signal inboxes, and record collections onto keys, lists, hashes, and sets. It is the cell
 * for a fleet of agents sharing one Redis: fast, networked, and multi-process.
 *
 * @packageDocumentation
 */

import type {
  ExecutionFilter,
  ExecutionRecord,
  HistoryEvent,
  Json,
  RecordEntry,
  SignalRecord,
  StateStore,
  StoreSnapshot,
} from '../types.js';

/** The minimal command surface this cell needs, satisfied by ioredis and node-redis (lowercase) clients. */
export interface RedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: readonly string[]): Promise<unknown>;
  sadd(key: string, ...members: readonly string[]): Promise<unknown>;
  srem(key: string, ...members: readonly string[]): Promise<unknown>;
  smembers(key: string): Promise<readonly string[]>;
  rpush(key: string, ...values: readonly string[]): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<readonly string[]>;
  hset(key: string, field: string, value: string): Promise<unknown>;
  hget(key: string, field: string): Promise<string | null>;
  hdel(key: string, ...fields: readonly string[]): Promise<unknown>;
  hgetall(key: string): Promise<Record<string, string>>;
}

/** Options for {@link createRedisStore}. */
export interface RedisStoreOptions {
  /** The injected Redis client. */
  readonly client: RedisClient;
  /** A key namespace, so several independent cells can share one Redis instance. Defaults to `alk:`. */
  readonly prefix?: string;
}

/**
 * Creates a Redis-backed state-store cell over an injected client.
 *
 * @param options - See {@link RedisStoreOptions}.
 * @returns A {@link StateStore} backed by Redis.
 */
export function createRedisStore(options: RedisStoreOptions): StateStore {
  const { client } = options;
  const prefix = options.prefix ?? 'alk:';
  const execKey = (id: string): string => `${prefix}exec:${id}`;
  const eventsKey = (id: string): string => `${prefix}events:${id}`;
  const signalsKey = (id: string): string => `${prefix}signals:${id}`;
  const recordsKey = (collection: string): string => `${prefix}rec:${collection}`;
  const execIndex = `${prefix}execs`;
  const collectionIndex = `${prefix}collections`;

  async function loadExecution(id: string): Promise<ExecutionRecord | undefined> {
    const json = await client.get(execKey(id));
    return json === null ? undefined : (JSON.parse(json) as ExecutionRecord);
  }

  async function loadEvents(id: string): Promise<HistoryEvent[]> {
    const raw = await client.lrange(eventsKey(id), 0, -1);
    return raw.map((json) => JSON.parse(json) as HistoryEvent);
  }

  async function loadSignals(id: string): Promise<SignalRecord[]> {
    const raw = await client.lrange(signalsKey(id), 0, -1);
    return raw.map((json) => JSON.parse(json) as SignalRecord);
  }

  async function loadRecords(collection: string): Promise<RecordEntry[]> {
    const map = await client.hgetall(recordsKey(collection));
    return Object.entries(map).map(([id, json]) => ({ id, value: JSON.parse(json) as Json }));
  }

  return {
    name: 'redis',
    open(): Promise<void> {
      return Promise.resolve();
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
    async putExecution(record: ExecutionRecord): Promise<void> {
      await client.set(execKey(record.id), JSON.stringify(record));
      await client.sadd(execIndex, record.id);
    },
    getExecution(id: string): Promise<ExecutionRecord | undefined> {
      return loadExecution(id);
    },
    async listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]> {
      const ids = await client.smembers(execIndex);
      const loaded = await Promise.all(ids.map((id) => loadExecution(id)));
      const records = loaded.filter(
        (record): record is ExecutionRecord =>
          record !== undefined &&
          (filter?.status === undefined || record.status === filter.status) &&
          (filter?.workflow === undefined || record.workflow === filter.workflow),
      );
      records.sort((left, right) => {
        if (right.createdAt !== left.createdAt) {
          return right.createdAt - left.createdAt;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      return records;
    },
    async deleteExecution(id: string): Promise<void> {
      await client.del(execKey(id), eventsKey(id), signalsKey(id));
      await client.srem(execIndex, id);
    },
    async appendEvents(id: string, events: readonly HistoryEvent[]): Promise<void> {
      if (events.length === 0) {
        return;
      }
      await client.rpush(eventsKey(id), ...events.map((event) => JSON.stringify(event)));
    },
    readEvents(id: string): Promise<HistoryEvent[]> {
      return loadEvents(id);
    },
    async pushSignal(id: string, signal: SignalRecord): Promise<void> {
      await client.rpush(signalsKey(id), JSON.stringify(signal));
    },
    readSignals(id: string): Promise<SignalRecord[]> {
      return loadSignals(id);
    },
    async setSignals(id: string, signals: readonly SignalRecord[]): Promise<void> {
      await client.del(signalsKey(id));
      if (signals.length > 0) {
        await client.rpush(signalsKey(id), ...signals.map((signal) => JSON.stringify(signal)));
      }
    },
    async putRecord(collection: string, id: string, value: Json): Promise<void> {
      await client.hset(recordsKey(collection), id, JSON.stringify(value));
      await client.sadd(collectionIndex, collection);
    },
    async getRecord(collection: string, id: string): Promise<Json | undefined> {
      const json = await client.hget(recordsKey(collection), id);
      return json === null ? undefined : (JSON.parse(json) as Json);
    },
    listRecords(collection: string): Promise<RecordEntry[]> {
      return loadRecords(collection);
    },
    async deleteRecord(collection: string, id: string): Promise<void> {
      await client.hdel(recordsKey(collection), id);
    },
    async export(): Promise<StoreSnapshot> {
      const ids = await client.smembers(execIndex);
      const executions: ExecutionRecord[] = [];
      const events: Record<string, HistoryEvent[]> = {};
      const signals: Record<string, SignalRecord[]> = {};
      for (const id of ids) {
        const record = await loadExecution(id);
        if (record !== undefined) {
          executions.push(record);
          events[id] = await loadEvents(id);
          signals[id] = await loadSignals(id);
        }
      }
      executions.sort((left, right) => left.createdAt - right.createdAt);
      const records: Record<string, RecordEntry[]> = {};
      const collections = await client.smembers(collectionIndex);
      for (const collection of collections) {
        records[collection] = await loadRecords(collection);
      }
      return { executions, events, signals, records };
    },
    async import(snapshot: StoreSnapshot): Promise<void> {
      const ids = await client.smembers(execIndex);
      for (const id of ids) {
        await client.del(execKey(id), eventsKey(id), signalsKey(id));
      }
      if (ids.length > 0) {
        await client.srem(execIndex, ...ids);
      }
      const collections = await client.smembers(collectionIndex);
      for (const collection of collections) {
        await client.del(recordsKey(collection));
      }
      if (collections.length > 0) {
        await client.srem(collectionIndex, ...collections);
      }
      for (const execution of snapshot.executions) {
        await client.set(execKey(execution.id), JSON.stringify(execution));
        await client.sadd(execIndex, execution.id);
      }
      for (const [id, list] of Object.entries(snapshot.events)) {
        if (list.length > 0) {
          await client.rpush(eventsKey(id), ...list.map((event) => JSON.stringify(event)));
        }
      }
      for (const [id, list] of Object.entries(snapshot.signals)) {
        if (list.length > 0) {
          await client.rpush(signalsKey(id), ...list.map((signal) => JSON.stringify(signal)));
        }
      }
      for (const [collection, entries] of Object.entries(snapshot.records)) {
        for (const entry of entries) {
          await client.hset(recordsKey(collection), entry.id, JSON.stringify(entry.value));
        }
        if (entries.length > 0) {
          await client.sadd(collectionIndex, collection);
        }
      }
    },
  };
}
