/**
 * `@takk/alkaline/sqlite`: the SQLite battery cell, backed by the built-in `node:sqlite`.
 *
 * This is the durable cell you reach for first: a single file, no server, no driver to install. It
 * loads `node:sqlite` lazily inside {@link StateStore.open}, so importing this entry never pulls a
 * Node built-in into a bundle that does not use it, and so a non-Node runtime can import the package
 * without crashing at load. The module needs Node 22.5 or newer; on older runtimes `open` throws a
 * clear `ERR_STORE`, and a host can fall back to the memory, Postgres, or Redis cell.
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

/** The minimal structural surface of a `node:sqlite` prepared statement that this cell relies on. */
interface SqliteStatement {
  run(...params: readonly unknown[]): unknown;
  all(...params: readonly unknown[]): readonly unknown[];
}

/** The minimal structural surface of a `node:sqlite` database handle that this cell relies on. */
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

/** Options for {@link createSqliteStore}. */
export interface SqliteStoreOptions {
  /** The database file path, or `:memory:` (the default) for an ephemeral in-process database. */
  readonly path?: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, workflow TEXT, status TEXT, created_at INTEGER, json TEXT);
  CREATE TABLE IF NOT EXISTS events (exec_id TEXT, json TEXT);
  CREATE INDEX IF NOT EXISTS events_by_exec ON events (exec_id);
  CREATE TABLE IF NOT EXISTS signals (exec_id TEXT, json TEXT);
  CREATE INDEX IF NOT EXISTS signals_by_exec ON signals (exec_id);
  CREATE TABLE IF NOT EXISTS records (collection TEXT, id TEXT, json TEXT, PRIMARY KEY (collection, id));
`;

/** Reads the `json` column off a `node:sqlite` result row and parses it as `T`. */
function parseRow<T>(row: unknown): T {
  return JSON.parse((row as { json: string }).json) as T;
}

/**
 * Creates a SQLite-backed state-store cell.
 *
 * @param options - See {@link SqliteStoreOptions}.
 * @returns A {@link StateStore} backed by `node:sqlite`.
 */
export function createSqliteStore(options: SqliteStoreOptions = {}): StateStore {
  const path = options.path ?? ':memory:';
  let db: SqliteDatabase | undefined;

  function handle(): SqliteDatabase {
    if (db === undefined) {
      throw AlkalineError.closed('sqlite store is not open; call open() first.');
    }
    return db;
  }

  function putExecution(record: ExecutionRecord): void {
    handle()
      .prepare(
        'INSERT OR REPLACE INTO executions (id, workflow, status, created_at, json) VALUES (?, ?, ?, ?, ?)',
      )
      .run(record.id, record.workflow, record.status, record.createdAt, JSON.stringify(record));
  }

  function getExecution(id: string): ExecutionRecord | undefined {
    const row = handle().prepare('SELECT json FROM executions WHERE id = ?').all(id)[0];
    return row === undefined ? undefined : parseRow<ExecutionRecord>(row);
  }

  function listExecutions(filter?: ExecutionFilter): ExecutionRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.status !== undefined) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.workflow !== undefined) {
      clauses.push('workflow = ?');
      params.push(filter.workflow);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    return handle()
      .prepare(`SELECT json FROM executions${where} ORDER BY created_at DESC, id ASC`)
      .all(...params)
      .map((row) => parseRow<ExecutionRecord>(row));
  }

  function deleteExecution(id: string): void {
    const database = handle();
    database.prepare('DELETE FROM executions WHERE id = ?').run(id);
    database.prepare('DELETE FROM events WHERE exec_id = ?').run(id);
    database.prepare('DELETE FROM signals WHERE exec_id = ?').run(id);
  }

  function appendEvents(id: string, events: readonly HistoryEvent[]): void {
    const statement = handle().prepare('INSERT INTO events (exec_id, json) VALUES (?, ?)');
    for (const event of events) {
      statement.run(id, JSON.stringify(event));
    }
  }

  function readEvents(id: string): HistoryEvent[] {
    return handle()
      .prepare('SELECT json FROM events WHERE exec_id = ? ORDER BY rowid ASC')
      .all(id)
      .map((row) => parseRow<HistoryEvent>(row));
  }

  function pushSignal(id: string, signal: SignalRecord): void {
    handle()
      .prepare('INSERT INTO signals (exec_id, json) VALUES (?, ?)')
      .run(id, JSON.stringify(signal));
  }

  function readSignals(id: string): SignalRecord[] {
    return handle()
      .prepare('SELECT json FROM signals WHERE exec_id = ? ORDER BY rowid ASC')
      .all(id)
      .map((row) => parseRow<SignalRecord>(row));
  }

  function setSignals(id: string, signals: readonly SignalRecord[]): void {
    const database = handle();
    database.prepare('DELETE FROM signals WHERE exec_id = ?').run(id);
    const statement = database.prepare('INSERT INTO signals (exec_id, json) VALUES (?, ?)');
    for (const signal of signals) {
      statement.run(id, JSON.stringify(signal));
    }
  }

  function putRecord(collection: string, id: string, value: Json): void {
    handle()
      .prepare('INSERT OR REPLACE INTO records (collection, id, json) VALUES (?, ?, ?)')
      .run(collection, id, JSON.stringify(value));
  }

  function getRecord(collection: string, id: string): Json | undefined {
    const row = handle()
      .prepare('SELECT json FROM records WHERE collection = ? AND id = ?')
      .all(collection, id)[0];
    return row === undefined ? undefined : parseRow<Json>(row);
  }

  function listRecords(collection: string): RecordEntry[] {
    return handle()
      .prepare('SELECT id, json FROM records WHERE collection = ? ORDER BY id ASC')
      .all(collection)
      .map((row) => ({ id: (row as { id: string }).id, value: parseRow<Json>(row) }));
  }

  function deleteRecord(collection: string, id: string): void {
    handle().prepare('DELETE FROM records WHERE collection = ? AND id = ?').run(collection, id);
  }

  function exportAll(): StoreSnapshot {
    const executions = handle()
      .prepare('SELECT json FROM executions ORDER BY created_at ASC')
      .all()
      .map((row) => parseRow<ExecutionRecord>(row));
    const events: Record<string, HistoryEvent[]> = {};
    const signals: Record<string, SignalRecord[]> = {};
    for (const execution of executions) {
      events[execution.id] = readEvents(execution.id);
      signals[execution.id] = readSignals(execution.id);
    }
    const records: Record<string, RecordEntry[]> = {};
    const collections = handle()
      .prepare('SELECT DISTINCT collection FROM records')
      .all()
      .map((row) => (row as { collection: string }).collection);
    for (const collection of collections) {
      records[collection] = listRecords(collection);
    }
    return { executions, events, signals, records };
  }

  function importAll(snapshot: StoreSnapshot): void {
    handle().exec(
      'DELETE FROM executions; DELETE FROM events; DELETE FROM signals; DELETE FROM records;',
    );
    for (const execution of snapshot.executions) {
      putExecution(execution);
    }
    for (const [id, list] of Object.entries(snapshot.events)) {
      appendEvents(id, list);
    }
    for (const [id, list] of Object.entries(snapshot.signals)) {
      setSignals(id, list);
    }
    for (const [collection, entries] of Object.entries(snapshot.records)) {
      for (const entry of entries) {
        putRecord(collection, entry.id, entry.value);
      }
    }
  }

  return {
    name: 'sqlite',
    async open(): Promise<void> {
      if (db !== undefined) {
        return;
      }
      let loaded: { DatabaseSync: new (file: string) => SqliteDatabase };
      try {
        loaded = (await import('node:sqlite')) as unknown as {
          DatabaseSync: new (file: string) => SqliteDatabase;
        };
      } catch (error: unknown) {
        throw AlkalineError.store(
          'node:sqlite is unavailable; the SQLite cell needs Node 22.5 or newer (use the memory, postgres, or redis cell otherwise).',
          { cause: error instanceof Error ? error.message : String(error) },
        );
      }
      const database = new loaded.DatabaseSync(path);
      database.exec(SCHEMA);
      db = database;
    },
    close(): Promise<void> {
      if (db !== undefined) {
        db.close();
        db = undefined;
      }
      return Promise.resolve();
    },
    putExecution: (record) => Promise.resolve(putExecution(record)),
    getExecution: (id) => Promise.resolve(getExecution(id)),
    listExecutions: (filter) => Promise.resolve(listExecutions(filter)),
    deleteExecution: (id) => Promise.resolve(deleteExecution(id)),
    appendEvents: (id, events) => Promise.resolve(appendEvents(id, events)),
    readEvents: (id) => Promise.resolve(readEvents(id)),
    pushSignal: (id, signal) => Promise.resolve(pushSignal(id, signal)),
    readSignals: (id) => Promise.resolve(readSignals(id)),
    setSignals: (id, signals) => Promise.resolve(setSignals(id, signals)),
    putRecord: (collection, id, value) => Promise.resolve(putRecord(collection, id, value)),
    getRecord: (collection, id) => Promise.resolve(getRecord(collection, id)),
    listRecords: (collection) => Promise.resolve(listRecords(collection)),
    deleteRecord: (collection, id) => Promise.resolve(deleteRecord(collection, id)),
    export: () => Promise.resolve(exportAll()),
    import: (snapshot) => Promise.resolve(importAll(snapshot)),
  };
}
