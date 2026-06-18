/**
 * The public type contract of Alkaline, the embeddable durable execution kernel for Massive
 * Intelligence (IM) agents and non-human entities (NHEs).
 *
 * Everything here is plain, serializable data or a small structural interface, so the same types
 * cross the boundary between the in-process runtime and every state-store cell (memory, SQLite,
 * Postgres, Redis) without translation. The engine is event-sourced: a workflow is a deterministic
 * function whose every non-deterministic effect is routed through {@link WorkflowContext} and
 * recorded as a {@link HistoryEvent}, so any past execution replays faithfully.
 *
 * @packageDocumentation
 */

import type { ExecutionId, TaskId } from './ids.js';

/** A JSON value: the universal currency of durable state. Inputs, outputs, payloads, and records are all JSON. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/**
 * The injected source of non-determinism and time.
 *
 * The runtime never reaches for `Date.now`, `Math.random`, or `crypto.randomUUID` directly: it
 * takes them here so executions are reproducible in tests (inject a controllable clock) and so the
 * kernel stays free of platform globals in its hot path.
 */
export interface Clock {
  /** Current epoch time in milliseconds. */
  now(): number;
  /** A uniformly distributed float in the half-open interval [0, 1). */
  random(): number;
  /** A unique identifier string, typically a v4 uuid. */
  uuid(): string;
}

/** A serialized failure: a thrown error reduced to durable, replayable, secret-free data. */
export interface FailureInfo {
  /** The error message. */
  readonly message: string;
  /** The error `name`, when present. */
  readonly name?: string;
  /** The stable error code, when the error carried one (for example an {@link import('./errors.js').AlkalineError} code). */
  readonly code?: string;
  /** Whether the host classified this failure as retryable; the engine uses it for retry policy. */
  readonly retryable?: boolean;
}

/** The lifecycle status of a single execution. */
export type ExecutionStatus =
  | 'running'
  | 'suspended'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'cancelled';

/** The cycle-detection and lineage headers carried by every execution. */
export interface ExecutionInfo {
  /** Distance from the root execution; the root is depth 0. */
  readonly depth: number;
  /** The chain of workflow names from the root to this execution, inclusive; used for cycle detection. */
  readonly path: readonly string[];
  /** The parent execution id, when this is a child workflow. */
  readonly parent?: ExecutionId;
}

/** Discriminant of a recorded non-deterministic clock read. */
export type RngKind = 'now' | 'random' | 'uuid';

/** A recorded step result. The unit of memoized, retryable work. */
export interface StepEvent {
  readonly type: 'step';
  readonly seq: number;
  readonly name: string;
  readonly status: 'completed' | 'failed';
  readonly result?: Json;
  readonly failure?: FailureInfo;
  /** How many attempts the step took; 1 when it succeeded or failed on the first try. */
  readonly attempts?: number;
  readonly at: number;
}

/** A recorded durable timer. `fireAt` is absolute epoch milliseconds. */
export interface TimerEvent {
  readonly type: 'timer';
  readonly seq: number;
  readonly name: string;
  readonly fireAt: number;
  readonly at: number;
}

/** A recorded, consumed signal delivery. */
export interface SignalEvent {
  readonly type: 'signal';
  readonly seq: number;
  readonly name: string;
  readonly payload: Json;
  readonly at: number;
}

/** A recorded clock read, replayed verbatim so time and randomness are stable across replays. */
export interface RngEvent {
  readonly type: 'rng';
  readonly seq: number;
  readonly kind: RngKind;
  readonly value: number | string;
}

/** A recorded token-budget charge. `total` is the running total after this charge. */
export interface SpendEvent {
  readonly type: 'spend';
  readonly seq: number;
  readonly tokens: number;
  readonly total: number;
  readonly label?: string;
}

/** A recorded child-workflow outcome. */
export interface ChildEvent {
  readonly type: 'child';
  readonly seq: number;
  readonly name: string;
  readonly executionId: ExecutionId;
  readonly status: 'completed' | 'failed';
  readonly result?: Json;
  readonly failure?: FailureInfo;
}

/** One entry in an execution's append-only history log. The discriminated union the replay engine walks. */
export type HistoryEvent =
  | StepEvent
  | TimerEvent
  | SignalEvent
  | RngEvent
  | SpendEvent
  | ChildEvent;

/** The complete durable state of one workflow execution. */
export interface ExecutionRecord {
  /** Opaque execution id. */
  readonly id: ExecutionId;
  /** The workflow name this execution runs. */
  readonly workflow: string;
  /** Current lifecycle status. */
  status: ExecutionStatus;
  /** The input the execution started with. */
  readonly input: Json;
  /** The output, once `status` is `completed`. */
  output?: Json;
  /** The failure, once `status` is `failed`. */
  failure?: FailureInfo;
  /** Creation time, epoch milliseconds. */
  readonly createdAt: number;
  /** Last update time, epoch milliseconds. */
  updatedAt: number;
  /** How many times the engine has run this execution from the top (replay passes). */
  attempt: number;
  /** Depth from the root execution. */
  readonly depth: number;
  /** Workflow-name chain from the root, for cycle detection. */
  readonly path: readonly string[];
  /** Parent execution id, when this is a child. */
  readonly parent?: ExecutionId;
  /** Maximum tokens this execution may spend; absent means unlimited. */
  readonly budget?: number;
  /** Running token total spent so far. */
  spent: number;
  /** Materialized, queryable state the workflow maintains via `ctx.setState`. */
  state?: Json;
  /** Number of history events recorded, the replay cursor length. */
  cursorLength: number;
  /** Earliest pending timer fire time, epoch milliseconds, used by the scheduler. */
  wakeAt?: number;
  /** The signal name the execution is suspended waiting for, when `status` is `suspended`. */
  waiting?: string;
  /** The child execution this one is suspended on, when it is blocked awaiting a child workflow. */
  blockedOn?: ExecutionId;
}

/** A filter for {@link StateStore.listExecutions}. An absent field matches everything. */
export interface ExecutionFilter {
  /** Match only this status. */
  readonly status?: ExecutionStatus;
  /** Match only this workflow name. */
  readonly workflow?: string;
}

/** A signal sitting in an execution's durable inbox, delivered by `runtime.signal` and consumed by `ctx.waitForSignal`. */
export interface SignalRecord {
  /** The signal name a `waitForSignal(name)` matches on. */
  readonly name: string;
  /** The signal payload. */
  readonly payload: Json;
  /** Delivery time, epoch milliseconds. */
  readonly enqueuedAt: number;
  /** Whether a `waitForSignal` has already consumed this delivery. */
  consumed: boolean;
}

/** One entry of a generic namespaced record collection. */
export interface RecordEntry {
  /** The record id, unique within its collection. */
  readonly id: string;
  /** The record value. */
  readonly value: Json;
}

/** A full, portable dump of a store cell, used to recharge or migrate a battery from one cell to another. */
export interface StoreSnapshot {
  /** Every execution record. */
  readonly executions: readonly ExecutionRecord[];
  /** History events keyed by execution id, in order. */
  readonly events: Readonly<Record<string, readonly HistoryEvent[]>>;
  /** Signal inboxes keyed by execution id. */
  readonly signals: Readonly<Record<string, readonly SignalRecord[]>>;
  /** Generic record collections keyed by collection name. */
  readonly records: Readonly<Record<string, readonly RecordEntry[]>>;
}

/**
 * The persistence contract: a swappable, rechargeable battery cell.
 *
 * Every method is async so the same interface fits an in-memory map, a synchronous SQLite handle,
 * or a networked Postgres or Redis client. Implementations must be safe to {@link StateStore.open}
 * once before use and {@link StateStore.close} once after; calls between are serialized by the
 * runtime per execution, so a cell does not need its own per-execution locking.
 */
export interface StateStore {
  /** A short cell name for logs and diagnostics, for example `memory`, `sqlite`, `postgres`, `redis`. */
  readonly name: string;
  /** Prepares the cell for use (open a handle, create tables). Idempotent. */
  open(): Promise<void>;
  /** Releases the cell (close a handle, flush). Idempotent; using the cell afterwards throws `ERR_CLOSED`. */
  close(): Promise<void>;
  /** Inserts or replaces an execution record. */
  putExecution(record: ExecutionRecord): Promise<void>;
  /** Reads an execution record, or `undefined` when absent. */
  getExecution(id: ExecutionId): Promise<ExecutionRecord | undefined>;
  /** Lists execution records matching the filter, newest first. */
  listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]>;
  /** Removes an execution and its history and signals. */
  deleteExecution(id: ExecutionId): Promise<void>;
  /** Appends history events to an execution's log, preserving order. */
  appendEvents(id: ExecutionId, events: readonly HistoryEvent[]): Promise<void>;
  /** Reads an execution's full history log in order. */
  readEvents(id: ExecutionId): Promise<HistoryEvent[]>;
  /** Pushes a signal onto an execution's inbox. */
  pushSignal(id: ExecutionId, signal: SignalRecord): Promise<void>;
  /** Reads an execution's full signal inbox in delivery order. */
  readSignals(id: ExecutionId): Promise<SignalRecord[]>;
  /** Replaces an execution's signal inbox, used to mark deliveries consumed. */
  setSignals(id: ExecutionId, signals: readonly SignalRecord[]): Promise<void>;
  /** Inserts or replaces a record in a named collection (the board and extensions persist here). */
  putRecord(collection: string, id: string, value: Json): Promise<void>;
  /** Reads a record from a collection, or `undefined` when absent. */
  getRecord(collection: string, id: string): Promise<Json | undefined>;
  /** Lists every record in a collection. */
  listRecords(collection: string): Promise<RecordEntry[]>;
  /** Removes a record from a collection. */
  deleteRecord(collection: string, id: string): Promise<void>;
  /** Exports the entire cell as a portable snapshot, for recharge or migration. */
  export(): Promise<StoreSnapshot>;
  /** Loads a snapshot into the cell, replacing its contents. */
  import(snapshot: StoreSnapshot): Promise<void>;
}

/** A read-only query over an execution's materialized state. */
export type QueryHandler = (state: Json | undefined) => Json;

/** The body of a workflow: a deterministic function of its context and input. */
export type WorkflowHandler<I extends Json = Json, O extends Json = Json> = (
  ctx: WorkflowContext,
  input: I,
) => Promise<O> | O;

/** A registered workflow: a name, a deterministic handler, and optional queries and limits. */
export interface WorkflowDefinition<I extends Json = Json, O extends Json = Json> {
  /** Unique workflow name; also the cycle-detection node label. */
  readonly name: string;
  /** The deterministic handler. */
  readonly handler: WorkflowHandler<I, O>;
  /** Read-only query handlers, callable on a live or suspended execution by name. */
  readonly queries?: Readonly<Record<string, QueryHandler>>;
  /** Maximum child-workflow depth for executions of this workflow; overrides the runtime default. */
  readonly maxDepth?: number;
  /** Default token budget for executions of this workflow; overridden per start. */
  readonly budget?: number;
  /** Default retry policy for steps of this workflow; overridden per step. */
  readonly retry?: RetryPolicy;
}

/**
 * The durable surface a workflow uses. Every method that touches time, randomness, I/O, or another
 * execution is recorded, so the handler stays a pure function of its replayable history.
 */
export interface WorkflowContext {
  /** This execution's id. */
  readonly executionId: ExecutionId;
  /** This execution's workflow name. */
  readonly workflow: string;
  /** Which replay pass this is; increments every time the engine re-runs the handler from the top. */
  readonly attempt: number;
  /** Depth, path, and parent lineage for this execution. */
  readonly info: ExecutionInfo;
  /**
   * Runs a named side-effecting step and memoizes its result. On replay the recorded result is
   * returned without re-running `fn`, so the successful outcome is exactly-once. With a retry policy
   * the step is re-attempted on failure (at-least-once execution of the effect); without one it runs
   * a single attempt. The determinism boundary: do all non-deterministic or side-effecting work
   * inside steps.
   */
  step<T extends Json>(name: string, fn: () => Promise<T> | T, options?: StepOptions): Promise<T>;
  /** Durably sleeps until `ms` milliseconds from now; survives restarts and resumes when due. */
  sleep(name: string, ms: number): Promise<void>;
  /** A recorded current-time read, stable across replays. */
  now(): number;
  /** A recorded random float in [0, 1), stable across replays. */
  random(): number;
  /** A recorded unique id, stable across replays. */
  uuid(): string;
  /** Charges `tokens` against the execution budget; throws `ERR_BUDGET_EXCEEDED` when the budget would be passed. */
  spend(tokens: number, label?: string): void;
  /** Durably waits for the next delivery of a named signal, returning its payload; suspends the execution until one arrives. */
  waitForSignal<T extends Json = Json>(name: string): Promise<T>;
  /** Runs a child workflow to completion and returns its output; depth and cycle limits apply. */
  child<O extends Json = Json, I extends Json = Json>(
    workflow: string | WorkflowDefinition<I, O>,
    input: I,
  ): Promise<O>;
  /** Replaces the execution's materialized, queryable state. */
  setState(state: Json): void;
  /**
   * Ends this execution and immediately restarts the same workflow id with fresh input and an empty
   * history. The durable answer to unbounded history on long-horizon runs: carry a compact summary
   * forward as the new input instead of replaying thousands of past events. Never returns; it unwinds
   * the handler like a control-flow signal.
   */
  continueAsNew(input: Json): never;
}

/**
 * A retry policy for a step: how many times to try, and the backoff between tries.
 *
 * Retries give at-least-once execution of a step's effect; the memoized result still makes the
 * successful outcome exactly-once on replay. Retry is opt-in (the default is a single attempt) so a
 * non-idempotent step never repeats by surprise.
 */
export interface RetryPolicy {
  /** Total attempts, including the first; must be at least 1. */
  readonly maxAttempts: number;
  /** Base delay in milliseconds before the second attempt; defaults to 0. */
  readonly backoffMs?: number;
  /** Exponential multiplier applied to the backoff per attempt; defaults to 2. */
  readonly factor?: number;
  /** Maximum backoff in milliseconds; caps the exponential growth. */
  readonly maxBackoffMs?: number;
}

/** Per-call options for {@link WorkflowContext.step}. */
export interface StepOptions {
  /** A retry policy for this step; overrides the workflow and runtime defaults. */
  readonly retry?: RetryPolicy;
  /** A predicate deciding whether a thrown error is retryable; defaults to retrying every error. */
  readonly retryable?: (error: unknown) => boolean;
}

/** A token meter the runtime calls on every charge, for cost-intelligence integration (for example @takk/tokenforecast). */
export interface TokenMeter {
  /** Records that `tokens` were charged by `execution`, with an optional label. */
  record(execution: ExecutionId, tokens: number, label?: string): void;
}

/** A runtime lifecycle event, surfaced to a {@link RuntimeListener} for observability. */
export type RuntimeEvent =
  | { readonly kind: 'started'; readonly execution: ExecutionId; readonly workflow: string }
  | { readonly kind: 'suspended'; readonly execution: ExecutionId; readonly waiting?: string }
  | { readonly kind: 'completed'; readonly execution: ExecutionId }
  | { readonly kind: 'failed'; readonly execution: ExecutionId; readonly failure: FailureInfo }
  | { readonly kind: 'signal'; readonly execution: ExecutionId; readonly name: string };

/** An observability listener invoked on each {@link RuntimeEvent}; must not throw. */
export type RuntimeListener = (event: RuntimeEvent) => void;

/** Options for {@link createRuntime}. */
export interface RuntimeOptions {
  /** The state-store cell; defaults to a fresh in-memory cell. */
  readonly store?: StateStore;
  /** The clock; defaults to the system clock. */
  readonly clock?: Clock;
  /** Default maximum child-workflow depth; defaults to 16. */
  readonly maxDepth?: number;
  /** Default token budget for every execution; absent means unlimited. */
  readonly budget?: number;
  /** Optional token meter called on every charge. */
  readonly meter?: TokenMeter;
  /** Optional observability listener. */
  readonly onEvent?: RuntimeListener;
  /** Default step retry policy for every execution; absent means a single attempt (no retry). */
  readonly retry?: RetryPolicy;
  /** The delay used between step retries; defaults to a real timer. Inject a no-op for deterministic tests. */
  readonly delay?: (ms: number) => Promise<void>;
}

/** Options for starting an execution. */
export interface StartOptions {
  /** An explicit execution id; defaults to a generated one. Reusing an id resumes that execution. */
  readonly id?: ExecutionId;
  /** A token budget for this execution; overrides the workflow and runtime defaults. */
  readonly budget?: number;
}

/** The board task lifecycle, mirroring the Hermes Agent Kanban states. */
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done' | 'failed';

/** The kind of edge between two tasks in the board graph. */
export type LinkKind = 'blocks' | 'subtask' | 'relates';

/** A durable board task. */
export interface TaskRecord {
  /** Opaque task id. */
  readonly id: TaskId;
  /** Human-readable task title. */
  readonly title: string;
  /** Current lifecycle status. */
  readonly status: TaskStatus;
  /** The agent or entity currently holding the task, when claimed. */
  readonly assignee?: string;
  /** Creation time, epoch milliseconds. */
  readonly createdAt: number;
  /** Last update time, epoch milliseconds. */
  readonly updatedAt: number;
  /** Last heartbeat time from the assignee, epoch milliseconds. */
  readonly heartbeatAt?: number;
  /** Lease expiry; past this with no heartbeat the task is reclaimable as a zombie. */
  readonly leaseExpiresAt?: number;
  /** How many times the task has been claimed. */
  readonly attempts: number;
  /** Arbitrary task payload. */
  readonly data?: Json;
}

/** A directed edge in the board graph. */
export interface LinkRecord {
  /** The source task. */
  readonly from: TaskId;
  /** The destination task. */
  readonly to: TaskId;
  /** The edge kind. */
  readonly kind: LinkKind;
}

/** A comment on a board task. */
export interface CommentRecord {
  /** Comment id. */
  readonly id: string;
  /** The task the comment belongs to. */
  readonly task: TaskId;
  /** The comment author. */
  readonly author: string;
  /** The comment body. */
  readonly body: string;
  /** Creation time, epoch milliseconds. */
  readonly at: number;
}

/** The kind of a recorded board event. */
export type BoardEventKind =
  | 'created'
  | 'claimed'
  | 'heartbeat'
  | 'completed'
  | 'blocked'
  | 'failed'
  | 'reclaimed'
  | 'linked'
  | 'commented';

/** An append-only board audit event. */
export interface BoardEvent {
  /** Event id. */
  readonly id: string;
  /** The task the event concerns. */
  readonly task: TaskId;
  /** What happened. */
  readonly kind: BoardEventKind;
  /** The actor, when known. */
  readonly actor?: string;
  /** Event time, epoch milliseconds. */
  readonly at: number;
}

/** Options for {@link createBoard}. */
export interface BoardOptions {
  /** The state-store cell that backs the board. */
  readonly store: StateStore;
  /** The clock; defaults to the system clock. */
  readonly clock?: Clock;
  /** Default lease duration in milliseconds for a claimed task; defaults to 30000. */
  readonly leaseMs?: number;
}
