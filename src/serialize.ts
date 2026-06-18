/**
 * Serialization helpers for Alkaline.
 *
 * Durable state crosses a process boundary on every persist, so inputs, outputs, payloads, and
 * step results are deep-copied into plain JSON before they are stored, and errors are reduced to a
 * stable {@link FailureInfo}. Canonical stringification gives the engine a cheap, order-independent
 * equality check for determinism guards.
 *
 * @packageDocumentation
 */

import { AlkalineError } from './errors.js';
import type { FailureInfo, Json } from './types.js';

/**
 * Deep-copies a JSON value into a fresh, owned, plain JSON value.
 *
 * The copy severs every reference to the caller's object graph, so storing it cannot be mutated
 * later, and normalizes the value to plain JSON (a round trip that also rejects non-JSON content).
 *
 * @param value - The JSON value to copy.
 * @returns An independent deep copy.
 * @throws {@link AlkalineError} with code `ERR_INVALID_INPUT` when the value is not JSON-serializable.
 */
export function cloneJson<T extends Json>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw AlkalineError.invalid(`value is not JSON-serializable: ${detail}`);
  }
}

/** Recursively sorts object keys so two equal values stringify identically regardless of key order. */
function canonicalize(value: Json): Json {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const source = value as { readonly [key: string]: Json };
  const sorted: Record<string, Json> = {};
  for (const key of Object.keys(source).sort()) {
    const member = source[key];
    if (member !== undefined) {
      sorted[key] = canonicalize(member);
    }
  }
  return sorted;
}

/**
 * Stringifies a JSON value canonically, with object keys sorted, so equal values always produce the
 * same string. Used for equality and for content hashing, never for human display.
 *
 * @param value - The JSON value.
 * @returns A canonical JSON string.
 */
export function stableStringify(value: Json): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * Structural equality for JSON values, order-independent for object keys.
 *
 * @param left - The first value.
 * @param right - The second value.
 * @returns `true` when the two values are structurally equal.
 */
export function equalJson(left: Json, right: Json): boolean {
  return stableStringify(left) === stableStringify(right);
}

/**
 * Reduces a thrown value to a stable, serializable {@link FailureInfo}.
 *
 * The stack is intentionally dropped: it is host-specific noise that would break replay equality
 * and can leak paths. The message, name, and any stable `code` are kept.
 *
 * @param error - The thrown value.
 * @returns A serializable failure.
 */
export function toFailure(error: unknown): FailureInfo {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      message: error.message,
      name: error.name,
      ...(typeof code === 'string' ? { code } : {}),
    };
  }
  return { message: String(error) };
}
