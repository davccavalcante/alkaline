/**
 * Clocks for Alkaline.
 *
 * The runtime takes its time and randomness from an injected {@link Clock} so executions are
 * reproducible and the kernel never reaches for a platform global in its hot path. Two clocks ship:
 * {@link systemClock} for production and {@link manualClock} for deterministic simulations and
 * tests, where time only moves when you advance it and randomness is a seeded stream.
 *
 * @packageDocumentation
 */

import type { Clock } from './types.js';

/** A {@link Clock} whose time can be advanced by hand and whose randomness is a seeded, repeatable stream. */
export interface ManualClock extends Clock {
  /** Moves time forward by `ms` milliseconds. */
  advance(ms: number): void;
  /** Sets the absolute current time to `ms` epoch milliseconds. */
  set(ms: number): void;
}

/** Reads `crypto.randomUUID` when the runtime provides it, falling back to a `Math.random` v4 shape otherwise. */
function platformUuid(): string {
  const provider = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (provider?.randomUUID !== undefined) {
    return provider.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.trunc(Math.random() * 16);
    const value = character === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

/**
 * The production clock: system time, `Math.random`, and platform uuids.
 *
 * @returns A {@link Clock} bound to the host platform.
 */
export function systemClock(): Clock {
  return {
    now: (): number => Date.now(),
    random: (): number => Math.random(),
    uuid: (): string => platformUuid(),
  };
}

/** A small, fast, fully deterministic 32-bit PRNG (mulberry32), seeded for repeatable streams. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A controllable clock for deterministic simulations and tests.
 *
 * Time starts at `start` (default 0) and only moves when you call {@link ManualClock.advance} or
 * {@link ManualClock.set}. Randomness is a seeded mulberry32 stream, and uuids are a deterministic
 * counter, so two runs with the same seed produce byte-identical histories.
 *
 * @param options - Optional `start` epoch milliseconds and PRNG `seed`.
 * @returns A {@link ManualClock}.
 */
export function manualClock(
  options: { readonly start?: number; readonly seed?: number } = {},
): ManualClock {
  let current = options.start ?? 0;
  let counter = 0;
  const next = mulberry32(options.seed ?? 0x9e3779b9);
  return {
    now: (): number => current,
    random: (): number => next(),
    uuid: (): string => {
      counter += 1;
      return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`;
    },
    advance: (ms: number): void => {
      current += ms;
    },
    set: (ms: number): void => {
      current = ms;
    },
  };
}
