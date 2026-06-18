/**
 * `@takk/alkaline/replay`: tools to inspect and compare the durable history of past executions.
 *
 * Because the runtime is event-sourced, every execution carries a complete, ordered record of what
 * it did. This entry reads that record back: it summarizes an execution, renders its trace for a log
 * or a CLI, and pinpoints the first position where two histories diverge, which is the fastest way
 * to debug a determinism breach.
 *
 * @packageDocumentation
 */

import type { ExecutionId } from '../ids.js';
import { stableStringify } from '../serialize.js';
import type { ExecutionRecord, HistoryEvent, Json, StateStore } from '../types.js';

/** A compact, machine-readable summary of an execution's history. */
export interface TraceSummary {
  /** The execution status. */
  readonly status: string;
  /** How many replay passes the engine ran. */
  readonly attempts: number;
  /** Number of recorded steps. */
  readonly steps: number;
  /** Number of recorded clock reads (now, random, uuid). */
  readonly rngReads: number;
  /** Number of recorded timers. */
  readonly timers: number;
  /** Number of consumed signals. */
  readonly signals: number;
  /** Number of child-workflow outcomes. */
  readonly children: number;
  /** Total tokens spent. */
  readonly spentTokens: number;
  /** The token budget, when one was set. */
  readonly budget?: number;
}

/** An execution paired with its full, ordered history and a summary. */
export interface ExecutionTrace {
  /** The execution record. */
  readonly record: ExecutionRecord;
  /** The ordered history events. */
  readonly events: readonly HistoryEvent[];
  /** The derived summary. */
  readonly summary: TraceSummary;
}

/**
 * Summarizes an execution's history by counting each kind of recorded effect.
 *
 * @param record - The execution record.
 * @param events - The execution's ordered history.
 * @returns A {@link TraceSummary}.
 */
export function summarizeHistory(
  record: ExecutionRecord,
  events: readonly HistoryEvent[],
): TraceSummary {
  let steps = 0;
  let rngReads = 0;
  let timers = 0;
  let signals = 0;
  let children = 0;
  let spentTokens = 0;
  for (const event of events) {
    switch (event.type) {
      case 'step':
        steps += 1;
        break;
      case 'rng':
        rngReads += 1;
        break;
      case 'timer':
        timers += 1;
        break;
      case 'signal':
        signals += 1;
        break;
      case 'child':
        children += 1;
        break;
      case 'spend':
        spentTokens = event.total;
        break;
    }
  }
  return {
    status: record.status,
    attempts: record.attempt,
    steps,
    rngReads,
    timers,
    signals,
    children,
    spentTokens,
    ...(record.budget !== undefined ? { budget: record.budget } : {}),
  };
}

/**
 * Loads the full durable trace of an execution from a store cell.
 *
 * @param store - The cell to read from; must be open.
 * @param id - The execution id.
 * @returns The trace, or `undefined` when the execution is absent.
 */
export async function inspectExecution(
  store: StateStore,
  id: ExecutionId,
): Promise<ExecutionTrace | undefined> {
  const record = await store.getExecution(id);
  if (record === undefined) {
    return undefined;
  }
  const events = await store.readEvents(id);
  return { record, events, summary: summarizeHistory(record, events) };
}

/** Renders one history event as a single line. */
function renderEvent(event: HistoryEvent): string {
  switch (event.type) {
    case 'step':
      return `step '${event.name}' ${event.status}`;
    case 'timer':
      return `timer '${event.name}' fireAt=${event.fireAt}`;
    case 'signal':
      return `signal '${event.name}'`;
    case 'rng':
      return `rng ${event.kind}=${String(event.value)}`;
    case 'spend':
      return `spend ${event.tokens} (total ${event.total})`;
    case 'child':
      return `child '${event.name}' ${event.status} -> ${event.executionId}`;
  }
}

/**
 * Renders a trace as a multi-line, human-readable string for a log or a CLI.
 *
 * @param trace - The execution trace.
 * @returns A formatted block of text.
 */
export function formatTrace(trace: ExecutionTrace): string {
  const { record, events, summary } = trace;
  const budget = summary.budget === undefined ? 'unlimited' : String(summary.budget);
  const lines = [
    `execution ${record.id}`,
    `  workflow : ${record.workflow}`,
    `  status   : ${record.status} (attempt ${record.attempt})`,
    `  tokens   : ${summary.spentTokens} / ${budget}`,
    `  events   : ${events.length} (steps ${summary.steps}, rng ${summary.rngReads}, timers ${summary.timers}, signals ${summary.signals}, children ${summary.children})`,
  ];
  events.forEach((event, index) => {
    lines.push(`  [${index}] ${renderEvent(event)}`);
  });
  return lines.join('\n');
}

/**
 * Finds the first position at which two histories diverge.
 *
 * Returns the index of the first event that differs, or `-1` when one history is a prefix of the
 * other (including equal histories). This is the primitive a determinism debugger builds on: record
 * a known-good history, then compare a fresh replay against it.
 *
 * @param left - The first history.
 * @param right - The second history.
 * @returns The divergence index, or `-1` when none.
 */
export function historyDivergence(
  left: readonly HistoryEvent[],
  right: readonly HistoryEvent[],
): number {
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) {
      return index;
    }
    if (stableStringify(a as unknown as Json) !== stableStringify(b as unknown as Json)) {
      return index;
    }
  }
  return -1;
}
