/**
 * Branded identifiers for Alkaline.
 *
 * Execution and task ids are opaque strings, branded at the type level so a raw string can never be
 * passed where an id is expected without going through a checked constructor. The brand exists only
 * in the type system; at runtime an id is exactly its string, so it serializes and compares as a
 * plain string in every store cell.
 *
 * @packageDocumentation
 */

import { AlkalineError } from './errors.js';

/** Opaque identifier of a single workflow execution. Construct with {@link asExecutionId} or {@link newExecutionId}. */
export type ExecutionId = string & { readonly __brand: 'ExecutionId' };

/** Opaque identifier of a single board task. Construct with {@link asTaskId} or {@link newTaskId}. */
export type TaskId = string & { readonly __brand: 'TaskId' };

/** Prefix that makes a generated execution id self-describing in logs and store keys. */
export const EXECUTION_ID_PREFIX = 'exe_';

/** Prefix that makes a generated task id self-describing in logs and store keys. */
export const TASK_ID_PREFIX = 'tsk_';

/**
 * Brands an existing string as an {@link ExecutionId}, validating that it is non-empty.
 *
 * @param value - The raw id string, typically read back from a store.
 * @returns The same string, branded.
 * @throws {@link AlkalineError} with code `ERR_INVALID_INPUT` when the string is empty.
 */
export function asExecutionId(value: string): ExecutionId {
  if (value.length === 0) {
    throw AlkalineError.invalid('execution id must be a non-empty string.');
  }
  return value as ExecutionId;
}

/**
 * Brands an existing string as a {@link TaskId}, validating that it is non-empty.
 *
 * @param value - The raw id string, typically read back from a store.
 * @returns The same string, branded.
 * @throws {@link AlkalineError} with code `ERR_INVALID_INPUT` when the string is empty.
 */
export function asTaskId(value: string): TaskId {
  if (value.length === 0) {
    throw AlkalineError.invalid('task id must be a non-empty string.');
  }
  return value as TaskId;
}

/**
 * Builds a fresh {@link ExecutionId} from a uuid string, prefixed for readability.
 *
 * The uuid is supplied by the caller (the runtime's injected uuid function) so id generation stays
 * a pure function of its input and never reaches for a platform global directly.
 *
 * @param uuid - A unique string, typically a v4 uuid.
 * @returns A branded, prefixed execution id.
 */
export function newExecutionId(uuid: string): ExecutionId {
  return asExecutionId(`${EXECUTION_ID_PREFIX}${uuid}`);
}

/**
 * Builds a fresh {@link TaskId} from a uuid string, prefixed for readability.
 *
 * @param uuid - A unique string, typically a v4 uuid.
 * @returns A branded, prefixed task id.
 */
export function newTaskId(uuid: string): TaskId {
  return asTaskId(`${TASK_ID_PREFIX}${uuid}`);
}
