/**
 * `@takk/alkaline/postgres`: the Postgres battery cell, driver-injected and zero-dependency.
 *
 * Alkaline never imports a Postgres driver. You pass the client you already use (node-postgres, a
 * pool, postgres.js wrapped to the same shape) and this cell issues parameterized SQL through it.
 * That keeps the family promise of zero runtime dependencies while still offering a networked,
 * multi-process durable cell: many runtimes can share one database and resume each other's work.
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

/** The minimal client surface this cell needs, satisfied by node-postgres `Pool`/`Client` and compatible wrappers. */
export interface PostgresClient {
  /** Runs a parameterized query with `$1`-style placeholders and resolves the result rows. */
  query(
    text: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/** Options for {@link createPostgresStore}. */
export interface PostgresStoreOptions {
  /** The injected Postgres client. */
  readonly client: PostgresClient;
  /** A table-name prefix, so several independent cells can share one database. Defaults to `alk_`. */
  readonly prefix?: string;
}

/** Parses a `json` text column into `T`. */
function parse<T>(row: Record<string, unknown>): T {
  return JSON.parse(row.json as string) as T;
}

/**
 * Creates a Postgres-backed state-store cell over an injected client.
 *
 * @param options - See {@link PostgresStoreOptions}.
 * @returns A {@link StateStore} backed by Postgres.
 */
export function createPostgresStore(options: PostgresStoreOptions): StateStore {
  const { client } = options;
  const prefix = options.prefix ?? 'alk_';
  const executionsTable = `${prefix}executions`;
  const eventsTable = `${prefix}events`;
  const signalsTable = `${prefix}signals`;
  const recordsTable = `${prefix}records`;

  async function rows(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<readonly Record<string, unknown>[]> {
    const result = await client.query(text, params);
    return result.rows;
  }

  return {
    name: 'postgres',
    async open(): Promise<void> {
      await rows(
        `CREATE TABLE IF NOT EXISTS ${executionsTable} (id TEXT PRIMARY KEY, workflow TEXT, status TEXT, created_at BIGINT, json TEXT)`,
      );
      await rows(
        `CREATE TABLE IF NOT EXISTS ${eventsTable} (ord BIGSERIAL PRIMARY KEY, exec_id TEXT NOT NULL, json TEXT NOT NULL)`,
      );
      await rows(`CREATE INDEX IF NOT EXISTS ${eventsTable}_exec ON ${eventsTable} (exec_id, ord)`);
      await rows(
        `CREATE TABLE IF NOT EXISTS ${signalsTable} (ord BIGSERIAL PRIMARY KEY, exec_id TEXT NOT NULL, json TEXT NOT NULL)`,
      );
      await rows(
        `CREATE INDEX IF NOT EXISTS ${signalsTable}_exec ON ${signalsTable} (exec_id, ord)`,
      );
      await rows(
        `CREATE TABLE IF NOT EXISTS ${recordsTable} (collection TEXT, id TEXT, json TEXT, PRIMARY KEY (collection, id))`,
      );
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
    async putExecution(record: ExecutionRecord): Promise<void> {
      await rows(
        `INSERT INTO ${executionsTable} (id, workflow, status, created_at, json) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET workflow = EXCLUDED.workflow, status = EXCLUDED.status, created_at = EXCLUDED.created_at, json = EXCLUDED.json`,
        [record.id, record.workflow, record.status, record.createdAt, JSON.stringify(record)],
      );
    },
    async getExecution(id: string): Promise<ExecutionRecord | undefined> {
      const result = await rows(`SELECT json FROM ${executionsTable} WHERE id = $1`, [id]);
      const row = result[0];
      return row === undefined ? undefined : parse<ExecutionRecord>(row);
    },
    async listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]> {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter?.status !== undefined) {
        params.push(filter.status);
        clauses.push(`status = $${params.length}`);
      }
      if (filter?.workflow !== undefined) {
        params.push(filter.workflow);
        clauses.push(`workflow = $${params.length}`);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const result = await rows(
        `SELECT json FROM ${executionsTable}${where} ORDER BY created_at DESC, id ASC`,
        params,
      );
      return result.map((row) => parse<ExecutionRecord>(row));
    },
    async deleteExecution(id: string): Promise<void> {
      await rows(`DELETE FROM ${executionsTable} WHERE id = $1`, [id]);
      await rows(`DELETE FROM ${eventsTable} WHERE exec_id = $1`, [id]);
      await rows(`DELETE FROM ${signalsTable} WHERE exec_id = $1`, [id]);
    },
    async appendEvents(id: string, events: readonly HistoryEvent[]): Promise<void> {
      for (const event of events) {
        await rows(`INSERT INTO ${eventsTable} (exec_id, json) VALUES ($1, $2)`, [
          id,
          JSON.stringify(event),
        ]);
      }
    },
    async readEvents(id: string): Promise<HistoryEvent[]> {
      const result = await rows(
        `SELECT json FROM ${eventsTable} WHERE exec_id = $1 ORDER BY ord ASC`,
        [id],
      );
      return result.map((row) => parse<HistoryEvent>(row));
    },
    async pushSignal(id: string, signal: SignalRecord): Promise<void> {
      await rows(`INSERT INTO ${signalsTable} (exec_id, json) VALUES ($1, $2)`, [
        id,
        JSON.stringify(signal),
      ]);
    },
    async readSignals(id: string): Promise<SignalRecord[]> {
      const result = await rows(
        `SELECT json FROM ${signalsTable} WHERE exec_id = $1 ORDER BY ord ASC`,
        [id],
      );
      return result.map((row) => parse<SignalRecord>(row));
    },
    async setSignals(id: string, signals: readonly SignalRecord[]): Promise<void> {
      await rows(`DELETE FROM ${signalsTable} WHERE exec_id = $1`, [id]);
      for (const signal of signals) {
        await rows(`INSERT INTO ${signalsTable} (exec_id, json) VALUES ($1, $2)`, [
          id,
          JSON.stringify(signal),
        ]);
      }
    },
    async putRecord(collection: string, id: string, value: Json): Promise<void> {
      await rows(
        `INSERT INTO ${recordsTable} (collection, id, json) VALUES ($1, $2, $3)
         ON CONFLICT (collection, id) DO UPDATE SET json = EXCLUDED.json`,
        [collection, id, JSON.stringify(value)],
      );
    },
    async getRecord(collection: string, id: string): Promise<Json | undefined> {
      const result = await rows(
        `SELECT json FROM ${recordsTable} WHERE collection = $1 AND id = $2`,
        [collection, id],
      );
      const row = result[0];
      return row === undefined ? undefined : parse<Json>(row);
    },
    async listRecords(collection: string): Promise<RecordEntry[]> {
      const result = await rows(
        `SELECT id, json FROM ${recordsTable} WHERE collection = $1 ORDER BY id ASC`,
        [collection],
      );
      return result.map((row) => ({ id: row.id as string, value: parse<Json>(row) }));
    },
    async deleteRecord(collection: string, id: string): Promise<void> {
      await rows(`DELETE FROM ${recordsTable} WHERE collection = $1 AND id = $2`, [collection, id]);
    },
    async export(): Promise<StoreSnapshot> {
      const executionRows = await rows(
        `SELECT json FROM ${executionsTable} ORDER BY created_at ASC`,
      );
      const executions = executionRows.map((row) => parse<ExecutionRecord>(row));
      const events: Record<string, HistoryEvent[]> = {};
      const signals: Record<string, SignalRecord[]> = {};
      for (const execution of executions) {
        const eventRows = await rows(
          `SELECT json FROM ${eventsTable} WHERE exec_id = $1 ORDER BY ord ASC`,
          [execution.id],
        );
        events[execution.id] = eventRows.map((row) => parse<HistoryEvent>(row));
        const signalRows = await rows(
          `SELECT json FROM ${signalsTable} WHERE exec_id = $1 ORDER BY ord ASC`,
          [execution.id],
        );
        signals[execution.id] = signalRows.map((row) => parse<SignalRecord>(row));
      }
      const records: Record<string, RecordEntry[]> = {};
      const collectionRows = await rows(`SELECT DISTINCT collection FROM ${recordsTable}`);
      for (const collectionRow of collectionRows) {
        const collection = collectionRow.collection as string;
        const recordRows = await rows(
          `SELECT id, json FROM ${recordsTable} WHERE collection = $1 ORDER BY id ASC`,
          [collection],
        );
        records[collection] = recordRows.map((row) => ({
          id: row.id as string,
          value: parse<Json>(row),
        }));
      }
      return { executions, events, signals, records };
    },
    async import(snapshot: StoreSnapshot): Promise<void> {
      await rows(`DELETE FROM ${executionsTable}`);
      await rows(`DELETE FROM ${eventsTable}`);
      await rows(`DELETE FROM ${signalsTable}`);
      await rows(`DELETE FROM ${recordsTable}`);
      for (const execution of snapshot.executions) {
        await rows(
          `INSERT INTO ${executionsTable} (id, workflow, status, created_at, json) VALUES ($1, $2, $3, $4, $5)`,
          [
            execution.id,
            execution.workflow,
            execution.status,
            execution.createdAt,
            JSON.stringify(execution),
          ],
        );
      }
      for (const [id, list] of Object.entries(snapshot.events)) {
        for (const event of list) {
          await rows(`INSERT INTO ${eventsTable} (exec_id, json) VALUES ($1, $2)`, [
            id,
            JSON.stringify(event),
          ]);
        }
      }
      for (const [id, list] of Object.entries(snapshot.signals)) {
        for (const signal of list) {
          await rows(`INSERT INTO ${signalsTable} (exec_id, json) VALUES ($1, $2)`, [
            id,
            JSON.stringify(signal),
          ]);
        }
      }
      for (const [collection, entries] of Object.entries(snapshot.records)) {
        for (const entry of entries) {
          await rows(`INSERT INTO ${recordsTable} (collection, id, json) VALUES ($1, $2, $3)`, [
            collection,
            entry.id,
            JSON.stringify(entry.value),
          ]);
        }
      }
    },
  };
}
