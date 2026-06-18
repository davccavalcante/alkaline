/**
 * The in-memory state-store cell: the zero-config default battery.
 *
 * Everything lives in plain maps inside a closure and nothing survives the process, which is
 * exactly right for tests, demos, ephemeral agents, and hosts that recharge into a durable cell on
 * shutdown. Every value is deep-copied on the way in and on the way out, so a stored record can
 * never be mutated through a reference the caller kept.
 *
 * @packageDocumentation
 */

import { AlkalineError } from '../errors.js';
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

/** Deep-copies any JSON-compatible value, severing every reference to the caller's graph. */
function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Creates a fresh in-memory state-store cell.
 *
 * Each call returns an independent cell with its own maps; two runtimes never share state unless
 * they are handed the same cell.
 *
 * @returns A {@link StateStore} backed by memory.
 */
export function createMemoryStore(): StateStore {
  let closed = false;
  const executions = new Map<string, ExecutionRecord>();
  const events = new Map<string, HistoryEvent[]>();
  const signals = new Map<string, SignalRecord[]>();
  const collections = new Map<string, Map<string, Json>>();

  function ensureOpen(): void {
    if (closed) {
      throw AlkalineError.closed('memory store is closed.');
    }
  }

  return {
    name: 'memory',
    open(): Promise<void> {
      closed = false;
      return Promise.resolve();
    },
    close(): Promise<void> {
      closed = true;
      return Promise.resolve();
    },
    putExecution(record: ExecutionRecord): Promise<void> {
      ensureOpen();
      executions.set(record.id, copy(record));
      return Promise.resolve();
    },
    getExecution(id: string): Promise<ExecutionRecord | undefined> {
      ensureOpen();
      const found = executions.get(id);
      return Promise.resolve(found === undefined ? undefined : copy(found));
    },
    listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]> {
      ensureOpen();
      const result = [...executions.values()]
        .filter(
          (record) =>
            (filter?.status === undefined || record.status === filter.status) &&
            (filter?.workflow === undefined || record.workflow === filter.workflow),
        )
        .sort((left, right) => {
          if (right.createdAt !== left.createdAt) {
            return right.createdAt - left.createdAt;
          }
          return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
        })
        .map(copy);
      return Promise.resolve(result);
    },
    deleteExecution(id: string): Promise<void> {
      ensureOpen();
      executions.delete(id);
      events.delete(id);
      signals.delete(id);
      return Promise.resolve();
    },
    appendEvents(id: string, next: readonly HistoryEvent[]): Promise<void> {
      ensureOpen();
      const list = events.get(id) ?? [];
      for (const event of next) {
        list.push(copy(event));
      }
      events.set(id, list);
      return Promise.resolve();
    },
    readEvents(id: string): Promise<HistoryEvent[]> {
      ensureOpen();
      return Promise.resolve((events.get(id) ?? []).map(copy));
    },
    pushSignal(id: string, signal: SignalRecord): Promise<void> {
      ensureOpen();
      const list = signals.get(id) ?? [];
      list.push(copy(signal));
      signals.set(id, list);
      return Promise.resolve();
    },
    readSignals(id: string): Promise<SignalRecord[]> {
      ensureOpen();
      return Promise.resolve((signals.get(id) ?? []).map(copy));
    },
    setSignals(id: string, next: readonly SignalRecord[]): Promise<void> {
      ensureOpen();
      signals.set(
        id,
        next.map((signal) => copy(signal)),
      );
      return Promise.resolve();
    },
    putRecord(collection: string, id: string, value: Json): Promise<void> {
      ensureOpen();
      const bucket = collections.get(collection) ?? new Map<string, Json>();
      bucket.set(id, copy(value));
      collections.set(collection, bucket);
      return Promise.resolve();
    },
    getRecord(collection: string, id: string): Promise<Json | undefined> {
      ensureOpen();
      const value = collections.get(collection)?.get(id);
      return Promise.resolve(value === undefined ? undefined : copy(value));
    },
    listRecords(collection: string): Promise<RecordEntry[]> {
      ensureOpen();
      const bucket = collections.get(collection);
      const entries: RecordEntry[] =
        bucket === undefined
          ? []
          : [...bucket.entries()].map(([id, value]) => ({ id, value: copy(value) }));
      return Promise.resolve(entries);
    },
    deleteRecord(collection: string, id: string): Promise<void> {
      ensureOpen();
      collections.get(collection)?.delete(id);
      return Promise.resolve();
    },
    export(): Promise<StoreSnapshot> {
      ensureOpen();
      const eventsByExecution: Record<string, readonly HistoryEvent[]> = {};
      for (const [id, list] of events) {
        eventsByExecution[id] = list.map(copy);
      }
      const signalsByExecution: Record<string, readonly SignalRecord[]> = {};
      for (const [id, list] of signals) {
        signalsByExecution[id] = list.map(copy);
      }
      const recordsByCollection: Record<string, readonly RecordEntry[]> = {};
      for (const [name, bucket] of collections) {
        recordsByCollection[name] = [...bucket.entries()].map(([id, value]) => ({
          id,
          value: copy(value),
        }));
      }
      return Promise.resolve({
        executions: [...executions.values()].map(copy),
        events: eventsByExecution,
        signals: signalsByExecution,
        records: recordsByCollection,
      });
    },
    import(snapshot: StoreSnapshot): Promise<void> {
      ensureOpen();
      executions.clear();
      events.clear();
      signals.clear();
      collections.clear();
      for (const record of snapshot.executions) {
        executions.set(record.id, copy(record));
      }
      for (const [id, list] of Object.entries(snapshot.events)) {
        events.set(
          id,
          list.map((event) => copy(event)),
        );
      }
      for (const [id, list] of Object.entries(snapshot.signals)) {
        signals.set(
          id,
          list.map((signal) => copy(signal)),
        );
      }
      for (const [name, list] of Object.entries(snapshot.records)) {
        const bucket = new Map<string, Json>();
        for (const entry of list) {
          bucket.set(entry.id, copy(entry.value));
        }
        collections.set(name, bucket);
      }
      return Promise.resolve();
    },
  };
}
