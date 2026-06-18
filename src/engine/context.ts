/**
 * The workflow context and the replay machine.
 *
 * A workflow handler runs against a {@link WorkflowContext} that is, on the first pass, a recorder
 * and, on every later pass, a player. Each context operation consumes one position of the execution
 * history cursor: on replay it returns the recorded value and never re-runs the effect; on a live
 * pass it performs the effect, appends the event, and advances. A divergence between code and
 * history at the same cursor is a determinism breach. Operations that cannot yet make progress
 * (a future timer, an unmatched signal, an incomplete child) unwind the handler with a private
 * {@link Suspension}, which the engine turns into a suspended execution.
 *
 * @packageDocumentation
 */

import { assertChildAllowed } from '../cycle.js';
import { AlkalineError } from '../errors.js';
import { asExecutionId, type ExecutionId } from '../ids.js';
import { cloneJson, toFailure } from '../serialize.js';
import type {
  Clock,
  ExecutionInfo,
  ExecutionRecord,
  FailureInfo,
  HistoryEvent,
  Json,
  RetryPolicy,
  RngKind,
  SignalRecord,
  StepOptions,
  TokenMeter,
  WorkflowContext,
  WorkflowDefinition,
} from '../types.js';

/** Why a handler unwound before finishing. */
export type SuspendReason =
  | { readonly kind: 'signal'; readonly name: string }
  | { readonly kind: 'timer'; readonly wakeAt: number }
  | { readonly kind: 'child'; readonly child: ExecutionId };

/** The private control-flow throw that unwinds a handler at a suspension point; never surfaced to a host. */
export class Suspension extends Error {
  readonly reason: SuspendReason;

  constructor(reason: SuspendReason) {
    super('alkaline:suspend');
    this.name = 'Suspension';
    this.reason = reason;
  }
}

/** Narrows a thrown value to a {@link Suspension}. */
export function isSuspension(value: unknown): value is Suspension {
  return value instanceof Suspension && value.name === 'Suspension';
}

/** The private control-flow throw that ends an execution and restarts it fresh via {@link WorkflowContext.continueAsNew}. */
export class ContinueAsNew extends Error {
  readonly input: Json;

  constructor(input: Json) {
    super('alkaline:continue-as-new');
    this.name = 'ContinueAsNew';
    this.input = input;
  }
}

/** Narrows a thrown value to a {@link ContinueAsNew}. */
export function isContinueAsNew(value: unknown): value is ContinueAsNew {
  return value instanceof ContinueAsNew && value.name === 'ContinueAsNew';
}

/** The outcome of driving a child execution within a parent's `child` call. */
export type ChildOutcome =
  | { readonly kind: 'completed'; readonly result: Json }
  | { readonly kind: 'failed'; readonly failure: FailureInfo }
  | { readonly kind: 'suspended' };

/** The mutable per-tick state the context reads and writes. */
export interface Machine {
  /** The execution record being advanced; the context mutates `state`, `blockedOn`, and budget bookkeeping through the engine. */
  readonly record: ExecutionRecord;
  /** The full history loaded for this tick, plus events appended during it. */
  readonly history: HistoryEvent[];
  /** The signal inbox loaded for this tick; matched deliveries are flagged consumed. */
  readonly inbox: SignalRecord[];
  /** Events appended during this tick, flushed to the store at the end. */
  readonly pending: HistoryEvent[];
  /** The replay cursor: the index of the next expected history event. */
  cursor: number;
  /** The materialized, queryable state, updated by `ctx.setState`. */
  state: Json | undefined;
  /** The running token total. */
  spent: number;
}

/** The engine services the context depends on. */
export interface ContextDeps {
  /** The injected clock. */
  readonly clock: Clock;
  /** The effective maximum child depth for this execution. */
  readonly maxDepth: number;
  /** Optional token meter, called on every live charge. */
  readonly meter?: TokenMeter;
  /** The default step retry policy for this execution. */
  readonly retry: RetryPolicy;
  /** The delay used between step retries. */
  readonly delay: (ms: number) => Promise<void>;
  /** Registers a workflow definition passed inline to `ctx.child`. */
  register(definition: WorkflowDefinition): void;
  /** Drives a child execution to a terminal state or a stable suspension and reports the outcome. */
  runChild(request: {
    readonly id: ExecutionId;
    readonly name: string;
    readonly input: Json;
    readonly depth: number;
    readonly path: readonly string[];
    readonly parent: ExecutionId;
    readonly budget?: number;
  }): Promise<ChildOutcome>;
}

/** Rebuilds a throwable error from a recorded failure, so replay re-throws what the handler originally saw. */
export function rebuildFailure(failure: FailureInfo | undefined): Error {
  const error = new Error(failure?.message ?? 'workflow operation failed');
  if (failure?.name !== undefined) {
    error.name = failure.name;
  }
  if (failure?.code !== undefined) {
    (error as { code?: string }).code = failure.code;
  }
  return error;
}

/** Computes the backoff delay before a given 1-based retry attempt under a policy. */
function backoffFor(policy: RetryPolicy, attempt: number): number {
  const base = policy.backoffMs ?? 0;
  const factor = policy.factor ?? 2;
  const raw = base * factor ** (attempt - 1);
  const cap = policy.maxBackoffMs ?? Number.POSITIVE_INFINITY;
  return Math.min(raw, cap);
}

/** A short label for a history event, for determinism-breach messages. */
function describe(event: HistoryEvent): string {
  switch (event.type) {
    case 'step':
    case 'timer':
    case 'signal':
    case 'child':
      return `${event.type} '${event.name}'`;
    case 'rng':
      return `rng (${event.kind})`;
    case 'spend':
      return 'spend';
  }
}

/**
 * Builds the {@link WorkflowContext} for one tick over a {@link Machine}.
 *
 * @param machine - The per-tick mutable state.
 * @param deps - The engine services.
 * @returns A context the handler runs against.
 */
export function buildContext(machine: Machine, deps: ContextDeps): WorkflowContext {
  const { record } = machine;
  const info: ExecutionInfo = {
    depth: record.depth,
    path: record.path,
    ...(record.parent !== undefined ? { parent: record.parent } : {}),
  };

  function peek(): HistoryEvent | undefined {
    return machine.history[machine.cursor];
  }

  function append(event: HistoryEvent): void {
    machine.history.push(event);
    machine.pending.push(event);
  }

  function mismatch(expected: string, existing: HistoryEvent): AlkalineError {
    return AlkalineError.determinism(
      `non-deterministic replay at position ${machine.cursor}: history has ${describe(existing)} but the workflow asked for ${expected}.`,
      { seq: machine.cursor },
    );
  }

  async function step<T extends Json>(
    name: string,
    fn: () => Promise<T> | T,
    options?: StepOptions,
  ): Promise<T> {
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'step' || existing.name !== name) {
        throw mismatch(`step '${name}'`, existing);
      }
      machine.cursor += 1;
      if (existing.status === 'failed') {
        throw rebuildFailure(existing.failure);
      }
      return (existing.result ?? null) as T;
    }
    const seq = machine.cursor;
    const policy = options?.retry ?? deps.retry;
    const isRetryable = options?.retryable ?? ((): boolean => true);
    const maxAttempts = Math.max(1, policy.maxAttempts);
    let attempt = 0;
    let lastError: unknown;
    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        const outcome = await fn();
        const produced = outcome as T | undefined;
        const result: Json = produced === undefined ? null : cloneJson(produced);
        append({
          type: 'step',
          seq,
          name,
          status: 'completed',
          result,
          attempts: attempt,
          at: deps.clock.now(),
        });
        machine.cursor += 1;
        return result as T;
      } catch (error: unknown) {
        lastError = error;
        if (attempt >= maxAttempts || !isRetryable(error)) {
          break;
        }
        await deps.delay(backoffFor(policy, attempt));
      }
    }
    append({
      type: 'step',
      seq,
      name,
      status: 'failed',
      failure: toFailure(lastError),
      attempts: attempt,
      at: deps.clock.now(),
    });
    machine.cursor += 1;
    throw lastError;
  }

  function rng(kind: RngKind): number | string {
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'rng' || existing.kind !== kind) {
        throw mismatch(`rng (${kind})`, existing);
      }
      machine.cursor += 1;
      return existing.value;
    }
    const value =
      kind === 'now'
        ? deps.clock.now()
        : kind === 'random'
          ? deps.clock.random()
          : deps.clock.uuid();
    append({ type: 'rng', seq: machine.cursor, kind, value });
    machine.cursor += 1;
    return value;
  }

  function spend(tokens: number, label?: string): void {
    if (!Number.isFinite(tokens) || tokens < 0) {
      throw AlkalineError.invalid('token charge must be a non-negative finite number.', { tokens });
    }
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'spend') {
        throw mismatch('spend', existing);
      }
      machine.cursor += 1;
      machine.spent = existing.total;
      return;
    }
    const total = machine.spent + tokens;
    if (record.budget !== undefined && total > record.budget) {
      throw AlkalineError.budget(
        `execution ${record.id} would spend ${total} tokens, over its budget of ${record.budget}.`,
        { executionId: record.id, budget: record.budget, attempted: total },
      );
    }
    machine.spent = total;
    append({
      type: 'spend',
      seq: machine.cursor,
      tokens,
      total,
      ...(label !== undefined ? { label } : {}),
    });
    machine.cursor += 1;
    deps.meter?.record(record.id, tokens, label);
  }

  function sleep(name: string, ms: number): Promise<void> {
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'timer' || existing.name !== name) {
        throw mismatch(`sleep '${name}'`, existing);
      }
      if (deps.clock.now() >= existing.fireAt) {
        machine.cursor += 1;
        return Promise.resolve();
      }
      throw new Suspension({ kind: 'timer', wakeAt: existing.fireAt });
    }
    const fireAt = deps.clock.now() + Math.max(0, ms);
    append({ type: 'timer', seq: machine.cursor, name, fireAt, at: deps.clock.now() });
    if (deps.clock.now() >= fireAt) {
      machine.cursor += 1;
      return Promise.resolve();
    }
    throw new Suspension({ kind: 'timer', wakeAt: fireAt });
  }

  function waitForSignal<T extends Json>(name: string): Promise<T> {
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'signal' || existing.name !== name) {
        throw mismatch(`signal '${name}'`, existing);
      }
      machine.cursor += 1;
      return Promise.resolve((existing.payload ?? null) as T);
    }
    const match = machine.inbox.find((entry) => !entry.consumed && entry.name === name);
    if (match !== undefined) {
      match.consumed = true;
      append({
        type: 'signal',
        seq: machine.cursor,
        name,
        payload: match.payload,
        at: deps.clock.now(),
      });
      machine.cursor += 1;
      return Promise.resolve((match.payload ?? null) as T);
    }
    throw new Suspension({ kind: 'signal', name });
  }

  async function child<O extends Json, I extends Json>(
    workflow: string | WorkflowDefinition<I, O>,
    input: I,
  ): Promise<O> {
    const name = typeof workflow === 'string' ? workflow : workflow.name;
    if (typeof workflow !== 'string') {
      deps.register(workflow as unknown as WorkflowDefinition);
    }
    const existing = peek();
    if (existing !== undefined) {
      if (existing.type !== 'child' || existing.name !== name) {
        throw mismatch(`child '${name}'`, existing);
      }
      machine.cursor += 1;
      if (existing.status === 'failed') {
        throw rebuildFailure(existing.failure);
      }
      return (existing.result ?? null) as O;
    }
    assertChildAllowed(record.path, name, deps.maxDepth);
    const childId = asExecutionId(`${record.id}:c${machine.cursor}`);
    const outcome = await deps.runChild({
      id: childId,
      name,
      input: cloneJson(input),
      depth: record.depth + 1,
      path: [...record.path, name],
      parent: record.id,
      ...(record.budget !== undefined ? { budget: record.budget } : {}),
    });
    if (outcome.kind === 'suspended') {
      record.blockedOn = childId;
      throw new Suspension({ kind: 'child', child: childId });
    }
    if (outcome.kind === 'failed') {
      append({
        type: 'child',
        seq: machine.cursor,
        name,
        executionId: childId,
        status: 'failed',
        failure: outcome.failure,
      });
      machine.cursor += 1;
      throw rebuildFailure(outcome.failure);
    }
    append({
      type: 'child',
      seq: machine.cursor,
      name,
      executionId: childId,
      status: 'completed',
      result: outcome.result,
    });
    machine.cursor += 1;
    return outcome.result as O;
  }

  return {
    executionId: record.id,
    workflow: record.workflow,
    attempt: record.attempt,
    info,
    step,
    sleep,
    now: (): number => rng('now') as number,
    random: (): number => rng('random') as number,
    uuid: (): string => rng('uuid') as string,
    spend,
    waitForSignal,
    child,
    setState: (state: Json): void => {
      machine.state = cloneJson(state);
    },
    continueAsNew: (input: Json): never => {
      throw new ContinueAsNew(cloneJson(input));
    },
  };
}
