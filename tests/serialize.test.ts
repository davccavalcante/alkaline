import { describe, expect, it } from 'vitest';
import { AlkalineError, cloneJson, equalJson, stableStringify, toFailure } from '../src/index.js';

describe('serialize', () => {
  it('deep-copies a value and severs every reference', () => {
    const source = { a: [1, 2], b: { c: 3 } };
    const copy = cloneJson(source);
    expect(copy).toEqual(source);
    copy.b.c = 99;
    expect(source.b.c).toBe(3);
  });

  it('throws on a non-JSON value', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => cloneJson(cyclic as never)).toThrow(/JSON/);
  });

  it('stringifies canonically, independent of key order', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });

  it('compares JSON structurally', () => {
    expect(equalJson({ x: [1, 2] }, { x: [1, 2] })).toBe(true);
    expect(equalJson({ x: 1 }, { x: 2 })).toBe(false);
  });

  it('reduces errors and non-errors to a failure', () => {
    const failure = toFailure(AlkalineError.budget('over budget'));
    expect(failure.message).toBe('over budget');
    expect(failure.code).toBe('ERR_BUDGET_EXCEEDED');
    expect(failure.name).toBe('AlkalineError');
    expect(toFailure('boom').message).toBe('boom');
  });
});
