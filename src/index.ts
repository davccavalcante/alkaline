/**
 * Alkaline, embeddable durable execution for Massive Intelligence (IM) agents and non-human
 * entities (NHEs).
 *
 * This is the universal entry point: it pulls no Node built-in and runs unchanged in Node, edge
 * runtimes, and the browser. It gives you the workflow runtime, the in-memory cell, the clocks, and
 * the full type contract. For a durable cell import `@takk/alkaline/sqlite`, `/postgres`, or
 * `/redis`; for the task board import `@takk/alkaline/board`.
 *
 * Quick start:
 * ```ts
 * import { createRuntime, defineWorkflow } from '@takk/alkaline';
 *
 * const greet = defineWorkflow({
 *   name: 'greet',
 *   async handler(ctx, input: { name: string }) {
 *     const at = ctx.now();
 *     return await ctx.step('compose', () => `hello ${input.name} at ${at}`);
 *   },
 * });
 *
 * const runtime = createRuntime();
 * const run = await runtime.start('greet', { name: 'ada' });
 * // (await run.result()) === 'hello ada at <recorded time>'
 * ```
 *
 * @packageDocumentation
 */

export type { ManualClock } from './clock.js';
export { manualClock, systemClock } from './clock.js';
export { assertChildAllowed, linkWouldCycle } from './cycle.js';
export type { ChildOutcome } from './engine/context.js';
export type { ExecutionHandle, Runtime } from './engine/runtime.js';
export { createRuntime, defineWorkflow } from './engine/runtime.js';
export { AlkalineError } from './errors.js';
export {
  asExecutionId,
  asTaskId,
  EXECUTION_ID_PREFIX,
  type ExecutionId,
  newExecutionId,
  newTaskId,
  TASK_ID_PREFIX,
  type TaskId,
} from './ids.js';
export { cloneJson, equalJson, stableStringify, toFailure } from './serialize.js';
export { createMemoryStore } from './store/memory.js';
export type {
  BoardEvent,
  BoardEventKind,
  BoardOptions,
  Clock,
  CommentRecord,
  ExecutionFilter,
  ExecutionInfo,
  ExecutionRecord,
  ExecutionStatus,
  FailureInfo,
  HistoryEvent,
  Json,
  LinkKind,
  LinkRecord,
  QueryHandler,
  RecordEntry,
  RetryPolicy,
  RngKind,
  RuntimeEvent,
  RuntimeListener,
  RuntimeOptions,
  SignalRecord,
  StartOptions,
  StateStore,
  StepOptions,
  StoreSnapshot,
  TaskRecord,
  TaskStatus,
  TokenMeter,
  WorkflowContext,
  WorkflowDefinition,
  WorkflowHandler,
} from './types.js';
