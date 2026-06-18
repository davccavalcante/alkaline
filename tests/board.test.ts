import { describe, expect, it } from 'vitest';
import { createBoard } from '../src/board/index.js';
import { createMemoryStore, manualClock } from '../src/index.js';

function makeBoard(leaseMs = 1000): {
  board: ReturnType<typeof createBoard>;
  clock: ReturnType<typeof manualClock>;
} {
  const store = createMemoryStore();
  const clock = manualClock();
  return { board: createBoard({ store, clock, leaseMs }), clock };
}

describe('board: task lifecycle', () => {
  it('creates, claims, heartbeats, and completes a task', async () => {
    const { board } = makeBoard();
    const task = await board.createTask({ title: 'collect data' });
    expect(task.status).toBe('todo');

    const claimed = await board.claim(task.id, 'agent-1');
    expect(claimed.status).toBe('in_progress');
    expect(claimed.assignee).toBe('agent-1');
    expect(claimed.attempts).toBe(1);

    const beat = await board.heartbeat(task.id);
    expect(beat.leaseExpiresAt).toBeDefined();

    const done = await board.complete(task.id);
    expect(done.status).toBe('done');
  });

  it('rejects claiming a task that is not todo', async () => {
    const { board } = makeBoard();
    const task = await board.createTask({ title: 't' });
    await board.claim(task.id, 'a');
    await expect(board.claim(task.id, 'b')).rejects.toMatchObject({ code: 'ERR_CONFLICT' });
  });

  it('reclaims a zombie task whose lease has expired', async () => {
    const { board, clock } = makeBoard(1000);
    const task = await board.createTask({ title: 'long job' });
    await board.claim(task.id, 'agent-1');
    clock.advance(2000);

    const reclaimed = await board.reclaimZombies();
    expect(reclaimed.length).toBe(1);

    const after = await board.getTask(task.id);
    expect(after?.status).toBe('todo');
    expect(after?.attempts).toBe(1);
  });
});

describe('board: graph and audit', () => {
  it('links tasks and rejects an edge that closes a cycle', async () => {
    const { board } = makeBoard();
    const a = await board.createTask({ title: 'a' });
    const b = await board.createTask({ title: 'b' });
    await board.link(a.id, b.id, 'blocks');
    await expect(board.link(b.id, a.id, 'blocks')).rejects.toMatchObject({
      code: 'ERR_CYCLE_DETECTED',
    });
    expect((await board.links()).length).toBe(1);
  });

  it('records comments and an append-only event log', async () => {
    const { board } = makeBoard();
    const task = await board.createTask({ title: 'x' });
    await board.comment(task.id, 'reviewer', 'looks good');
    expect((await board.comments(task.id)).length).toBe(1);

    const kinds = (await board.events(task.id)).map((event) => event.kind);
    expect(kinds).toContain('created');
    expect(kinds).toContain('commented');
  });
});
