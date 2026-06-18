/**
 * Cycle and depth guards for Alkaline.
 *
 * Two graphs need protection from runaway loops, the cause of the infinite-agent token bills this
 * kernel exists to prevent. The workflow call graph is guarded by depth headers carried on every
 * execution: a child may not push the chain past the configured maximum depth, and a workflow name
 * may not reappear in its own ancestry. The board link graph is guarded by a classic three-color
 * depth-first search over its dependency edges, so a `blocks` or `subtask` link that would close a
 * cycle is rejected before it deadlocks the board.
 *
 * @packageDocumentation
 */

import { AlkalineError } from './errors.js';
import type { LinkKind, LinkRecord } from './types.js';

/** Link kinds that express a directed dependency and therefore participate in cycle detection. */
const DEPENDENCY_KINDS: ReadonlySet<LinkKind> = new Set<LinkKind>(['blocks', 'subtask']);

/**
 * Asserts that running `childName` from a parent with `parentPath` is allowed under `maxDepth` and
 * forms no cycle.
 *
 * The child's depth is `parentPath.length` (the root has depth 0 and a path length of 1), so the
 * call is rejected when `parentPath.length` already passes `maxDepth`. A cycle is rejected when the
 * child's name already appears anywhere in its ancestry.
 *
 * @param parentPath - The workflow-name chain from the root to the parent, inclusive.
 * @param childName - The child workflow name about to run.
 * @param maxDepth - The maximum allowed depth index.
 * @throws {@link AlkalineError} with code `ERR_DEPTH_EXCEEDED` or `ERR_CYCLE_DETECTED`.
 */
export function assertChildAllowed(
  parentPath: readonly string[],
  childName: string,
  maxDepth: number,
): void {
  if (parentPath.length > maxDepth) {
    throw AlkalineError.depth(
      `child workflow '${childName}' would exceed the maximum depth of ${maxDepth}.`,
      { path: [...parentPath], maxDepth },
    );
  }
  if (parentPath.includes(childName)) {
    throw AlkalineError.cycle(
      `child workflow '${childName}' forms a cycle in the call path ${[...parentPath, childName].join(' -> ')}.`,
      { path: [...parentPath], child: childName },
    );
  }
}

/** Runs a three-color depth-first search, returning `true` when the directed graph contains any cycle. */
function hasCycle(adjacency: ReadonlyMap<string, readonly string[]>): boolean {
  const visiting = new Set<string>();
  const done = new Set<string>();

  const walk = (node: string): boolean => {
    if (visiting.has(node)) {
      return true;
    }
    if (done.has(node)) {
      return false;
    }
    visiting.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (walk(next)) {
        return true;
      }
    }
    visiting.delete(node);
    done.add(node);
    return false;
  };

  for (const node of adjacency.keys()) {
    if (walk(node)) {
      return true;
    }
  }
  return false;
}

/** Builds the directed adjacency of the dependency edges among `links`. */
function dependencyAdjacency(links: readonly LinkRecord[]): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const link of links) {
    if (DEPENDENCY_KINDS.has(link.kind)) {
      const edges = adjacency.get(link.from) ?? [];
      edges.push(link.to);
      adjacency.set(link.from, edges);
    }
  }
  return adjacency;
}

/**
 * Reports whether adding a dependency edge from `from` to `to` would create a cycle in the board
 * graph already described by `links`.
 *
 * @param links - The existing links.
 * @param from - The proposed source task id.
 * @param to - The proposed destination task id.
 * @returns `true` when the new edge would close a cycle (including a self-edge).
 */
export function linkWouldCycle(links: readonly LinkRecord[], from: string, to: string): boolean {
  if (from === to) {
    return true;
  }
  const adjacency = dependencyAdjacency(links);
  const edges = adjacency.get(from) ?? [];
  edges.push(to);
  adjacency.set(from, edges);
  return hasCycle(adjacency);
}
