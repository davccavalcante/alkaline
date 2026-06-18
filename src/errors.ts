/**
 * Error model for Alkaline, the embeddable durable execution kernel for Massive Intelligence (IM)
 * agents and non-human entities (NHEs).
 *
 * Alkaline throws exactly one error class so a host application can catch and branch on a single
 * type, then dispatch on the stable machine-readable {@link AlkalineError.code}. New codes may be
 * added in minor versions, so consumers must treat the code space as open and fall back gracefully
 * on codes they do not recognize.
 *
 * A suspended workflow is NOT an error: it is an execution whose status is `suspended`, waiting for
 * a signal or a timer. A failed workflow is also not thrown by the engine; it is an execution whose
 * status is `failed` carrying the recorded failure. This class is for caller contract violations,
 * determinism breaches detected on replay, exceeded limits (depth, cycle, token budget), and store
 * faults.
 *
 * @packageDocumentation
 */

/**
 * The only error type thrown by Alkaline.
 *
 * Invariants:
 * - `name` is always the literal string `'AlkalineError'`, safe for cross-realm checks where
 *   `instanceof` fails (multiple bundles, workers, iframes).
 * - `code` is a stable, machine-readable, SCREAMING_SNAKE identifier prefixed with `ERR_`. It never
 *   changes meaning across versions, although new codes may appear in minors.
 * - `message` is human-readable English prose intended for logs, never for parsing.
 * - `details` is optional structured context (ids, names, limits) safe to log.
 */
export class AlkalineError extends Error {
  /** Stable machine-readable error code, for example `'ERR_CYCLE_DETECTED'`. Branch on this, never on `message`. */
  readonly code: string;

  /** Optional structured context safe to serialize and log; never contains secrets. */
  readonly details?: Readonly<Record<string, unknown>>;

  /**
   * @param message - Human-readable description of what went wrong and how to fix it.
   * @param code - Stable machine-readable code, see {@link AlkalineError.code}.
   * @param details - Optional structured context.
   */
  constructor(message: string, code: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = 'AlkalineError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }

  /**
   * Builds an {@link AlkalineError} with code `'ERR_INVALID_INPUT'`.
   *
   * Used for caller-side contract violations: an unnamed workflow, a non-object input, a malformed
   * budget, an unknown workflow name passed to `start`.
   */
  static invalid(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_INVALID_INPUT', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_NOT_FOUND'`, for a missing execution, task, or record. */
  static notFound(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_NOT_FOUND', details);
  }

  /**
   * Builds an {@link AlkalineError} with code `'ERR_DETERMINISM'`.
   *
   * Thrown on replay when the workflow code diverges from the recorded history: a different step
   * name, a different operation type, or a different order at the same cursor position. The fix is
   * always to make the workflow deterministic (route every non-deterministic effect through the
   * context) or to start a fresh execution.
   */
  static determinism(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_DETERMINISM', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_CYCLE_DETECTED'`, for a cycle in the workflow call graph or a board link graph. */
  static cycle(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_CYCLE_DETECTED', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_DEPTH_EXCEEDED'`, when a child-workflow chain passes the configured maximum depth. */
  static depth(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_DEPTH_EXCEEDED', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_BUDGET_EXCEEDED'`, when an execution spends past its declared token budget. */
  static budget(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_BUDGET_EXCEEDED', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_CONFLICT'`, for a duplicate execution id or a concurrent-update conflict. */
  static conflict(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_CONFLICT', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_STORE'`, wrapping a failure raised by a state-store cell. */
  static store(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_STORE', details);
  }

  /** Builds an {@link AlkalineError} with code `'ERR_CLOSED'`, when the runtime or a store cell is used after close. */
  static closed(message: string, details?: Readonly<Record<string, unknown>>): AlkalineError {
    return new AlkalineError(message, 'ERR_CLOSED', details);
  }
}
