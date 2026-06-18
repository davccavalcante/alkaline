import { describe, expect, it } from 'vitest';
import type { LinkRecord } from '../src/index.js';
import { assertChildAllowed, linkWouldCycle } from '../src/index.js';

/** Builds a typed link array from plain tuples, for terse test fixtures. */
function links(...edges: readonly [string, string, LinkRecord['kind']][]): LinkRecord[] {
  return edges.map(([from, to, kind]) => ({ from, to, kind })) as unknown as LinkRecord[];
}

describe('cycle: child depth and call-graph guard', () => {
  it('allows a child within the depth limit', () => {
    expect(() => assertChildAllowed(['root'], 'child', 4)).not.toThrow();
  });

  it('throws when the depth limit is exceeded', () => {
    expect(() => assertChildAllowed(['a', 'b', 'c'], 'd', 2)).toThrow(/depth/);
  });

  it('throws when the child name already appears in the path', () => {
    expect(() => assertChildAllowed(['a', 'b'], 'a', 10)).toThrow(/cycle/);
  });
});

describe('cycle: board link graph', () => {
  it('reports no cycle for an acyclic dependency graph', () => {
    expect(linkWouldCycle(links(['a', 'b', 'blocks']), 'b', 'c')).toBe(false);
  });

  it('reports a self-edge as a cycle', () => {
    expect(linkWouldCycle([], 'a', 'a')).toBe(true);
  });

  it('reports an edge that closes a cycle', () => {
    expect(linkWouldCycle(links(['a', 'b', 'blocks'], ['b', 'c', 'subtask']), 'c', 'a')).toBe(true);
  });

  it('does not count existing relates edges as dependencies', () => {
    expect(linkWouldCycle(links(['a', 'b', 'relates'], ['b', 'a', 'relates']), 'a', 'c')).toBe(
      false,
    );
  });
});
