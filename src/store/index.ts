/**
 * `@takk/alkaline/store`: the state-store contract and the universal in-memory cell.
 *
 * Import this entry to build a custom cell against the {@link StateStore} interface, to use the
 * in-memory cell directly, or to recharge and migrate batteries with {@link migrateStore}. The
 * concrete durable cells live in their own entries (`/sqlite`, `/postgres`, `/redis`) so importing
 * the contract never pulls a Node built-in or a database driver into your bundle.
 *
 * @packageDocumentation
 */

import type { StateStore, StoreSnapshot } from '../types.js';

export { createMemoryStore } from './memory.js';

/**
 * Copies the entire contents of one cell into another: the recharge and migration primitive.
 *
 * Reads a snapshot from `from` and loads it into `to`, replacing the destination's contents. Use it
 * to move a workflow set from the in-memory cell to a durable cell on shutdown, or to migrate
 * between durable backends. Both cells must be open.
 *
 * @param from - The source cell to read from.
 * @param to - The destination cell to overwrite.
 * @returns The snapshot that was transferred.
 */
export async function migrateStore(from: StateStore, to: StateStore): Promise<StoreSnapshot> {
  const snapshot = await from.export();
  await to.import(snapshot);
  return snapshot;
}

export type {
  ExecutionFilter,
  ExecutionRecord,
  HistoryEvent,
  RecordEntry,
  SignalRecord,
  StateStore,
  StoreSnapshot,
} from '../types.js';
