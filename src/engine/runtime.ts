/**
 * The Alkaline runtime: the in-process durable workflow engine.
 *
 * A runtime ties a workflow registry, a state-store cell, and an injected clock into one object
 * that starts, drives, suspends, and resumes executions. Driving an execution runs ticks until it
 * reaches a terminal state or a stable suspension (waiting on a signal, a future timer, or an
 * incomplete child). Everything is event-sourced and replayed deterministically, so a process can
 * crash between any two ticks and resume with no lost or duplicated work.
 *
 * @packageDocumentation
 */

import { systemClock } from '../clock.js';
import { AlkalineError } from '../errors.js';
import { type ExecutionId, newExecutionId } from '../ids.js';
import { cloneJson, toFailure } from '../serialize.js';
import { createMemoryStore } from '../store/memory.js';
import type {
  ExecutionFilter,
  ExecutionRecord,
  ExecutionStatus,
  Json,
  QueryHandler,
  RetryPolicy,
  RuntimeEvent,
  RuntimeOptions,
  StartOptions,
  StateStore,
  WorkflowContext,
  WorkflowDefinition,
} from '../types.js';
import {
  buildContext,
  type ChildOutcome,
  type ContextDeps,
  isContinueAsNew,
  isSuspension,
  type Machine,
  rebuildFailure,
} from './context.js';

/** A handle to a started execution: its id, current status snapshot, and a convenience result accessor. */
export interface ExecutionHandle<O extends Json = Json> {
  /** The execution id. */
  readonly id: ExecutionId;
  /** The status at the moment the handle was produced. */
  readonly status: ExecutionStatus;
  /** The execution record snapshot. */
  readonly record: ExecutionRecord;
  /** Resolves to the output when completed, rejects with the failure when failed, rejects when not yet terminal. */
  result(): Promise<O>;
}

/** The public surface of a runtime. */
export interface Runtime {
  /** The state-store cell currently backing this runtime. */
  readonly store: StateStore;
  /** Registers a workflow so it can be started or referenced as a child by name. Idempotent per name. */
  register<I extends Json = Json, O extends Json = Json>(
    definition: WorkflowDefinition<I, O>,
  ): void;
  /** Starts a new execution, or resumes an existing one when its id is reused, driving it to terminal or stable suspension. */
  start<O extends Json = Json, I extends Json = Json>(
    workflow: string | WorkflowDefinition<I, O>,
    input: I,
    options?: StartOptions,
  ): Promise<ExecutionHandle<O>>;
  /** Drives a suspended or paused execution forward. */
  resume(id: ExecutionId): Promise<ExecutionRecord>;
  /** Delivers a signal to an execution and drives it forward. */
  signal(id: ExecutionId, name: string, payload?: Json): Promise<ExecutionRecord>;
  /** Runs a named read-only query against an execution's materialized state. */
  query(id: ExecutionId, name: string): Promise<Json>;
  /** Pauses an execution so the scheduler will not drive it until resumed. */
  pause(id: ExecutionId): Promise<ExecutionRecord>;
  /** Cancels an execution, moving it to a terminal `cancelled` state. */
  cancel(id: ExecutionId): Promise<ExecutionRecord>;
  /** Reads an execution record, or `undefined` when absent. */
  getExecution(id: ExecutionId): Promise<ExecutionRecord | undefined>;
  /** Lists execution records matching the filter, newest first. */
  listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]>;
  /** Drives every suspended execution whose timer is now due; the host calls this to advance durable sleeps. */
  runDueTimers(): Promise<ExecutionRecord[]>;
  /** Swaps in a different state-store cell, migrating the current contents by default. */
  swapStore(next: StateStore, options?: { readonly migrate?: boolean }): Promise<void>;
  /** Closes the runtime and its store cell; further use throws `ERR_CLOSED`. */
  close(): Promise<void>;
}

/** Validates and returns a workflow definition. The identity helper that gives a definition its inferred types. */
export function defineWorkflow<I extends Json = Json, O extends Json = Json>(
  definition: WorkflowDefinition<I, O>,
): WorkflowDefinition<I, O> {
  if (definition.name.length === 0) {
    throw AlkalineError.invalid('workflow name must be a non-empty string.');
  }
  return definition;
}

/**
 * The engine-internal, type-erased view of a registered workflow.
 *
 * The public {@link WorkflowDefinition} is generic over its input and output, which is exactly right
 * for callers but means a heterogeneous registry cannot hold many of them under one type. Internally
 * the engine treats every handler as a function of `Json`, because at runtime every input and output
 * is cloned to plain JSON; a single deliberate cast at the registration boundary erases the generics.
 */
interface RegisteredWorkflow {
  readonly name: string;
  readonly handler: (context: WorkflowContext, input: Json) => Promise<Json> | Json;
  readonly queries?: Readonly<Record<string, QueryHandler>>;
  readonly maxDepth?: number;
  readonly budget?: number;
  readonly retry?: RetryPolicy;
}

/** True for statuses that will never change again without an explicit restart. */
function isTerminal(status: ExecutionStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

/**
 * Creates an Alkaline runtime.
 *
 * @param options - See {@link RuntimeOptions}; defaults to an in-memory cell and the system clock.
 * @returns A {@link Runtime}.
 */
export function createRuntime(options: RuntimeOptions = {}): Runtime {
  let store = options.store ?? createMemoryStore();
  const clock = options.clock ?? systemClock();
  const defaultMaxDepth = options.maxDepth ?? 16;
  const defaultRetry: RetryPolicy = options.retry ?? { maxAttempts: 1 };
  const delay =
    options.delay ??
    ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const registry = new Map<string, RegisteredWorkflow>();
  const active = new Set<string>();
  let opened = false;
  let closed = false;

  function emit(event: RuntimeEvent): void {
    options.onEvent?.(event);
  }

  function register<I extends Json = Json, O extends Json = Json>(
    definition: WorkflowDefinition<I, O>,
  ): void {
    if (definition.name.length === 0) {
      throw AlkalineError.invalid('workflow name must be a non-empty string.');
    }
    registry.set(definition.name, definition as unknown as RegisteredWorkflow);
  }

  function resolve(name: string): RegisteredWorkflow {
    const definition = registry.get(name);
    if (definition === undefined) {
      throw AlkalineError.invalid(`unknown workflow '${name}'; register it before running.`, {
        workflow: name,
      });
    }
    return definition;
  }

  async function ensureOpen(): Promise<void> {
    if (closed) {
      throw AlkalineError.closed('runtime is closed.');
    }
    if (!opened) {
      await store.open();
      opened = true;
    }
  }

  async function loadOrThrow(id: ExecutionId): Promise<ExecutionRecord> {
    const record = await store.getExecution(id);
    if (record === undefined) {
      throw AlkalineError.notFound(`execution ${id} not found.`, { executionId: id });
    }
    return record;
  }

  function createRecord(
    id: ExecutionId,
    workflow: string,
    input: Json,
    extra: {
      readonly depth: number;
      readonly path: readonly string[];
      readonly parent?: ExecutionId;
      readonly budget?: number;
    },
  ): ExecutionRecord {
    const now = clock.now();
    return {
      id,
      workflow,
      status: 'running',
      input,
      createdAt: now,
      updatedAt: now,
      attempt: 0,
      depth: extra.depth,
      path: extra.path,
      ...(extra.parent !== undefined ? { parent: extra.parent } : {}),
      ...(extra.budget !== undefined ? { budget: extra.budget } : {}),
      spent: 0,
      cursorLength: 0,
    };
  }

  async function runChild(request: {
    readonly id: ExecutionId;
    readonly name: string;
    readonly input: Json;
    readonly depth: number;
    readonly path: readonly string[];
    readonly parent: ExecutionId;
    readonly budget?: number;
  }): Promise<ChildOutcome> {
    const existing = await store.getExecution(request.id);
    if (existing === undefined) {
      const record = createRecord(request.id, request.name, request.input, {
        depth: request.depth,
        path: request.path,
        parent: request.parent,
        ...(request.budget !== undefined ? { budget: request.budget } : {}),
      });
      await store.putExecution(record);
    }
    const driven = await drive(request.id);
    if (driven.status === 'completed') {
      return { kind: 'completed', result: driven.output ?? null };
    }
    if (driven.status === 'failed') {
      return { kind: 'failed', failure: driven.failure ?? { message: 'child workflow failed' } };
    }
    return { kind: 'suspended' };
  }

  async function continueExecution(
    previous: ExecutionRecord,
    input: Json,
  ): Promise<ExecutionRecord> {
    await store.deleteExecution(previous.id);
    const fresh = createRecord(previous.id, previous.workflow, cloneJson(input), {
      depth: previous.depth,
      path: previous.path,
      ...(previous.parent !== undefined ? { parent: previous.parent } : {}),
      ...(previous.budget !== undefined ? { budget: previous.budget } : {}),
    });
    await store.putExecution(fresh);
    return fresh;
  }

  async function tick(record: ExecutionRecord): Promise<ExecutionRecord> {
    const definition = resolve(record.workflow);
    const history = await store.readEvents(record.id);
    const inbox = await store.readSignals(record.id);
    const machine: Machine = {
      record,
      history,
      inbox,
      pending: [],
      cursor: 0,
      state: record.state,
      spent: record.spent,
    };
    const deps: ContextDeps = {
      clock,
      maxDepth: definition.maxDepth ?? defaultMaxDepth,
      retry: definition.retry ?? defaultRetry,
      delay,
      ...(options.meter !== undefined ? { meter: options.meter } : {}),
      register,
      runChild,
    };
    const context = buildContext(machine, deps);

    record.attempt += 1;
    record.status = 'running';
    delete record.waiting;
    delete record.wakeAt;
    delete record.blockedOn;

    try {
      const output = await definition.handler(context, record.input);
      const produced = output as Json | undefined;
      record.status = 'completed';
      record.output = produced === undefined ? null : cloneJson(produced);
    } catch (error: unknown) {
      if (isSuspension(error)) {
        record.status = 'suspended';
        if (error.reason.kind === 'signal') {
          record.waiting = error.reason.name;
        } else if (error.reason.kind === 'timer') {
          record.wakeAt = error.reason.wakeAt;
        } else {
          record.blockedOn = error.reason.child;
        }
      } else if (isContinueAsNew(error)) {
        return continueExecution(record, error.input);
      } else {
        record.status = 'failed';
        record.failure = toFailure(error);
      }
    }

    if (machine.state !== undefined) {
      record.state = machine.state;
    } else {
      delete record.state;
    }
    record.spent = machine.spent;
    record.cursorLength = machine.history.length;
    record.updatedAt = clock.now();

    if (machine.pending.length > 0) {
      await store.appendEvents(record.id, machine.pending);
    }
    await store.setSignals(record.id, machine.inbox);
    await store.putExecution(record);

    if (record.status === 'completed') {
      emit({ kind: 'completed', execution: record.id });
    } else if (record.status === 'failed') {
      emit({
        kind: 'failed',
        execution: record.id,
        failure: record.failure ?? { message: 'execution failed' },
      });
    } else if (record.status === 'suspended') {
      emit({
        kind: 'suspended',
        execution: record.id,
        ...(record.waiting !== undefined ? { waiting: record.waiting } : {}),
      });
    }
    return record;
  }

  async function wakeParent(child: ExecutionRecord): Promise<void> {
    if (child.parent === undefined) {
      return;
    }
    const parent = await store.getExecution(child.parent);
    if (parent !== undefined && parent.status === 'suspended' && parent.blockedOn === child.id) {
      await drive(parent.id);
    }
  }

  async function drive(id: ExecutionId): Promise<ExecutionRecord> {
    if (active.has(id)) {
      return loadOrThrow(id);
    }
    active.add(id);
    try {
      let record = await loadOrThrow(id);
      while (!isTerminal(record.status) && record.status !== 'paused') {
        record = await tick(record);
        if (record.status === 'suspended') {
          const timerDue =
            record.wakeAt !== undefined &&
            record.blockedOn === undefined &&
            record.waiting === undefined &&
            record.wakeAt <= clock.now();
          if (!timerDue) {
            break;
          }
        }
      }
      if (isTerminal(record.status)) {
        await wakeParent(record);
      }
      return record;
    } finally {
      active.delete(id);
    }
  }

  function makeHandle<O extends Json>(record: ExecutionRecord): ExecutionHandle<O> {
    return {
      id: record.id,
      status: record.status,
      record,
      result(): Promise<O> {
        if (record.status === 'completed') {
          return Promise.resolve((record.output ?? null) as O);
        }
        if (record.status === 'failed') {
          return Promise.reject(rebuildFailure(record.failure));
        }
        return Promise.reject(
          AlkalineError.invalid(`execution ${record.id} is ${record.status}, not completed.`),
        );
      },
    };
  }

  return {
    get store(): StateStore {
      return store;
    },
    register,
    async start<O extends Json = Json, I extends Json = Json>(
      workflow: string | WorkflowDefinition<I, O>,
      input: I,
      startOptions: StartOptions = {},
    ): Promise<ExecutionHandle<O>> {
      await ensureOpen();
      let definition: RegisteredWorkflow;
      if (typeof workflow === 'string') {
        definition = resolve(workflow);
      } else {
        register(workflow);
        definition = workflow as unknown as RegisteredWorkflow;
      }
      const id = startOptions.id ?? newExecutionId(clock.uuid());
      const existing = await store.getExecution(id);
      if (existing === undefined) {
        const budget = startOptions.budget ?? definition.budget ?? options.budget;
        const record = createRecord(id, definition.name, cloneJson(input), {
          depth: 0,
          path: [definition.name],
          ...(budget !== undefined ? { budget } : {}),
        });
        await store.putExecution(record);
        emit({ kind: 'started', execution: id, workflow: definition.name });
      }
      const driven = await drive(id);
      return makeHandle<O>(driven);
    },
    async resume(id: ExecutionId): Promise<ExecutionRecord> {
      await ensureOpen();
      const record = await loadOrThrow(id);
      if (isTerminal(record.status)) {
        return record;
      }
      if (record.status === 'paused') {
        record.status = 'suspended';
        record.updatedAt = clock.now();
        await store.putExecution(record);
      }
      return drive(id);
    },
    async signal(id: ExecutionId, name: string, payload: Json = null): Promise<ExecutionRecord> {
      await ensureOpen();
      const record = await loadOrThrow(id);
      if (isTerminal(record.status)) {
        throw AlkalineError.invalid(`cannot signal a ${record.status} execution.`, {
          executionId: id,
        });
      }
      await store.pushSignal(id, {
        name,
        payload: cloneJson(payload),
        enqueuedAt: clock.now(),
        consumed: false,
      });
      emit({ kind: 'signal', execution: id, name });
      if (record.status === 'paused') {
        return record;
      }
      return drive(id);
    },
    async query(id: ExecutionId, name: string): Promise<Json> {
      await ensureOpen();
      const record = await loadOrThrow(id);
      const handler = resolve(record.workflow).queries?.[name];
      if (handler === undefined) {
        throw AlkalineError.notFound(`workflow '${record.workflow}' has no query '${name}'.`, {
          workflow: record.workflow,
          query: name,
        });
      }
      return cloneJson(handler(record.state));
    },
    async pause(id: ExecutionId): Promise<ExecutionRecord> {
      await ensureOpen();
      const record = await loadOrThrow(id);
      if (isTerminal(record.status)) {
        throw AlkalineError.invalid(`cannot pause a ${record.status} execution.`, {
          executionId: id,
        });
      }
      record.status = 'paused';
      record.updatedAt = clock.now();
      await store.putExecution(record);
      return record;
    },
    async cancel(id: ExecutionId): Promise<ExecutionRecord> {
      await ensureOpen();
      const record = await loadOrThrow(id);
      if (isTerminal(record.status)) {
        return record;
      }
      record.status = 'cancelled';
      record.updatedAt = clock.now();
      await store.putExecution(record);
      return record;
    },
    async getExecution(id: ExecutionId): Promise<ExecutionRecord | undefined> {
      await ensureOpen();
      return store.getExecution(id);
    },
    async listExecutions(filter?: ExecutionFilter): Promise<ExecutionRecord[]> {
      await ensureOpen();
      return store.listExecutions(filter);
    },
    async runDueTimers(): Promise<ExecutionRecord[]> {
      await ensureOpen();
      const suspended = await store.listExecutions({ status: 'suspended' });
      const due = suspended.filter(
        (record) =>
          record.wakeAt !== undefined &&
          record.blockedOn === undefined &&
          record.wakeAt <= clock.now(),
      );
      const driven: ExecutionRecord[] = [];
      for (const record of due) {
        driven.push(await drive(record.id));
      }
      return driven;
    },
    async swapStore(
      next: StateStore,
      swapOptions: { readonly migrate?: boolean } = {},
    ): Promise<void> {
      await ensureOpen();
      await next.open();
      if (swapOptions.migrate !== false) {
        await next.import(await store.export());
      }
      const previous = store;
      store = next;
      await previous.close();
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      if (opened) {
        await store.close();
      }
    },
  };
}
