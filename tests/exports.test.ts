import { describe, expect, it } from 'vitest';
import * as board from '../src/board/index.js';
import * as edge from '../src/edge/index.js';
import * as root from '../src/index.js';
import * as mcp from '../src/mcp/index.js';
import * as postgres from '../src/postgres/index.js';
import * as redis from '../src/redis/index.js';
import * as replay from '../src/replay/index.js';
import * as sqlite from '../src/sqlite/index.js';
import * as store from '../src/store/index.js';

describe('public exports', () => {
  it('root exposes the runtime surface', () => {
    const names = [
      'createRuntime',
      'defineWorkflow',
      'createMemoryStore',
      'manualClock',
      'systemClock',
      'AlkalineError',
      'asExecutionId',
      'newExecutionId',
      'cloneJson',
      'linkWouldCycle',
      'assertChildAllowed',
    ];
    for (const name of names) {
      expect(typeof (root as Record<string, unknown>)[name]).toBe('function');
    }
  });

  it('store exposes the cell contract and migration', () => {
    expect(typeof store.createMemoryStore).toBe('function');
    expect(typeof store.migrateStore).toBe('function');
  });

  it('each backend exposes its factory', () => {
    expect(typeof sqlite.createSqliteStore).toBe('function');
    expect(typeof postgres.createPostgresStore).toBe('function');
    expect(typeof redis.createRedisStore).toBe('function');
  });

  it('board, replay, and mcp expose their entry points', () => {
    expect(typeof board.createBoard).toBe('function');
    expect(typeof replay.inspectExecution).toBe('function');
    expect(typeof replay.formatTrace).toBe('function');
    expect(typeof replay.summarizeHistory).toBe('function');
    expect(typeof mcp.durableTool).toBe('function');
    expect(typeof mcp.callTool).toBe('function');
  });

  it('edge re-exports the node-free surface and omits the sqlite cell', () => {
    expect(typeof edge.createRuntime).toBe('function');
    expect(typeof edge.createBoard).toBe('function');
    expect(typeof edge.durableTool).toBe('function');
    expect('createSqliteStore' in edge).toBe(false);
  });
});
