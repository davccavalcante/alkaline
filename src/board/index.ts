/**
 * `@takk/alkaline/board`: a durable, multi-agent task board, the NPM-standalone equivalent of the
 * Hermes Agent Kanban.
 *
 * The board is a structured queue of tasks with explicit state transitions
 * (todo, in_progress, blocked, done, failed), heartbeats, lease-based zombie reclaim, a
 * cycle-checked dependency graph, comments, and an append-only event log. It persists through any
 * Alkaline {@link StateStore} cell, so the same board survives restarts and is shared across every
 * agent and non-human entity (NHE) pointed at the same cell. It is the coordination surface on top
 * of the durable runtime: hand long-running work to the board, let many workers claim and heartbeat,
 * and reclaim whatever a crashed worker left behind.
 *
 * @packageDocumentation
 */

import { systemClock } from '../clock.js';
import { linkWouldCycle } from '../cycle.js';
import { AlkalineError } from '../errors.js';
import { newTaskId, type TaskId } from '../ids.js';
import type {
  BoardEvent,
  BoardEventKind,
  BoardOptions,
  Clock,
  CommentRecord,
  Json,
  LinkKind,
  LinkRecord,
  StateStore,
  TaskRecord,
  TaskStatus,
} from '../types.js';

const TASKS = 'alk-tasks';
const LINKS = 'alk-links';
const COMMENTS = 'alk-comments';
const EVENTS = 'alk-board-events';

/** Input for {@link Board.createTask}. */
export interface CreateTaskInput {
  /** The task title. */
  readonly title: string;
  /** The initial status; defaults to `todo`. */
  readonly status?: TaskStatus;
  /** An initial assignee. */
  readonly assignee?: string;
  /** Arbitrary task payload. */
  readonly data?: Json;
}

/** A durable, multi-agent task board over a {@link StateStore} cell. */
export interface Board {
  /** The backing cell. */
  readonly store: StateStore;
  /** Creates a task and records a `created` event. */
  createTask(input: CreateTaskInput): Promise<TaskRecord>;
  /** Reads a task, or `undefined` when absent. */
  getTask(id: TaskId): Promise<TaskRecord | undefined>;
  /** Lists tasks, optionally filtered by status, newest first. */
  listTasks(filter?: { readonly status?: TaskStatus }): Promise<TaskRecord[]>;
  /** Claims a `todo` task for an assignee, moving it to `in_progress` with a fresh lease. */
  claim(id: TaskId, assignee: string, options?: { readonly leaseMs?: number }): Promise<TaskRecord>;
  /** Extends the lease on an `in_progress` task and stamps a heartbeat. */
  heartbeat(id: TaskId, options?: { readonly leaseMs?: number }): Promise<TaskRecord>;
  /** Marks a task `done`. */
  complete(id: TaskId): Promise<TaskRecord>;
  /** Marks a task `blocked`. */
  block(id: TaskId, reason?: string): Promise<TaskRecord>;
  /** Marks a task `failed`. */
  fail(id: TaskId, reason?: string): Promise<TaskRecord>;
  /** Adds a dependency or relation edge between two tasks, rejecting any edge that would close a cycle. */
  link(from: TaskId, to: TaskId, kind: LinkKind): Promise<LinkRecord>;
  /** Lists every link in the board graph. */
  links(): Promise<LinkRecord[]>;
  /** Adds a comment to a task. */
  comment(id: TaskId, author: string, body: string): Promise<CommentRecord>;
  /** Lists a task's comments, oldest first. */
  comments(id: TaskId): Promise<CommentRecord[]>;
  /** Lists board events, optionally for a single task, oldest first. */
  events(id?: TaskId): Promise<BoardEvent[]>;
  /** Resets every `in_progress` task whose lease has expired back to `todo` and records a `reclaimed` event. */
  reclaimZombies(): Promise<TaskRecord[]>;
}

/**
 * Creates a durable task board over a state-store cell.
 *
 * @param options - See {@link BoardOptions}.
 * @returns A {@link Board}.
 */
export function createBoard(options: BoardOptions): Board {
  const { store } = options;
  const clock: Clock = options.clock ?? systemClock();
  const defaultLease = options.leaseMs ?? 30_000;

  async function loadTask(id: TaskId): Promise<TaskRecord | undefined> {
    const value = await store.getRecord(TASKS, id);
    return value === undefined ? undefined : (value as unknown as TaskRecord);
  }

  async function requireTask(id: TaskId): Promise<TaskRecord> {
    const task = await loadTask(id);
    if (task === undefined) {
      throw AlkalineError.notFound(`task ${id} not found.`, { task: id });
    }
    return task;
  }

  async function saveTask(task: TaskRecord): Promise<void> {
    await store.putRecord(TASKS, task.id, task as unknown as Json);
  }

  async function recordEvent(task: TaskId, kind: BoardEventKind, actor?: string): Promise<void> {
    const event: BoardEvent = {
      id: clock.uuid(),
      task,
      kind,
      ...(actor !== undefined ? { actor } : {}),
      at: clock.now(),
    };
    await store.putRecord(EVENTS, event.id, event as unknown as Json);
  }

  async function transition(
    id: TaskId,
    status: TaskStatus,
    kind: BoardEventKind,
  ): Promise<TaskRecord> {
    const current = await requireTask(id);
    const next: TaskRecord = { ...current, status, updatedAt: clock.now() };
    await saveTask(next);
    await recordEvent(id, kind);
    return next;
  }

  return {
    store,
    async createTask(input: CreateTaskInput): Promise<TaskRecord> {
      const now = clock.now();
      const task: TaskRecord = {
        id: newTaskId(clock.uuid()),
        title: input.title,
        status: input.status ?? 'todo',
        createdAt: now,
        updatedAt: now,
        attempts: 0,
        ...(input.assignee !== undefined ? { assignee: input.assignee } : {}),
        ...(input.data !== undefined ? { data: input.data } : {}),
      };
      await saveTask(task);
      await recordEvent(task.id, 'created');
      return task;
    },
    getTask(id: TaskId): Promise<TaskRecord | undefined> {
      return loadTask(id);
    },
    async listTasks(filter?: { readonly status?: TaskStatus }): Promise<TaskRecord[]> {
      const entries = await store.listRecords(TASKS);
      const tasks = entries.map((entry) => entry.value as unknown as TaskRecord);
      const filtered =
        filter?.status === undefined
          ? tasks
          : tasks.filter((task) => task.status === filter.status);
      filtered.sort((left, right) => right.createdAt - left.createdAt);
      return filtered;
    },
    async claim(
      id: TaskId,
      assignee: string,
      claimOptions?: { readonly leaseMs?: number },
    ): Promise<TaskRecord> {
      const current = await requireTask(id);
      if (current.status !== 'todo') {
        throw AlkalineError.conflict(
          `task ${id} is ${current.status}, only a todo task can be claimed.`,
          { task: id, status: current.status },
        );
      }
      const now = clock.now();
      const lease = claimOptions?.leaseMs ?? defaultLease;
      const next: TaskRecord = {
        ...current,
        status: 'in_progress',
        assignee,
        heartbeatAt: now,
        leaseExpiresAt: now + lease,
        attempts: current.attempts + 1,
        updatedAt: now,
      };
      await saveTask(next);
      await recordEvent(id, 'claimed', assignee);
      return next;
    },
    async heartbeat(
      id: TaskId,
      heartbeatOptions?: { readonly leaseMs?: number },
    ): Promise<TaskRecord> {
      const current = await requireTask(id);
      if (current.status !== 'in_progress') {
        throw AlkalineError.conflict(
          `task ${id} is ${current.status}, only an in_progress task can heartbeat.`,
          { task: id, status: current.status },
        );
      }
      const now = clock.now();
      const lease = heartbeatOptions?.leaseMs ?? defaultLease;
      const next: TaskRecord = {
        ...current,
        heartbeatAt: now,
        leaseExpiresAt: now + lease,
        updatedAt: now,
      };
      await saveTask(next);
      await recordEvent(id, 'heartbeat', current.assignee);
      return next;
    },
    complete(id: TaskId): Promise<TaskRecord> {
      return transition(id, 'done', 'completed');
    },
    block(id: TaskId): Promise<TaskRecord> {
      return transition(id, 'blocked', 'blocked');
    },
    fail(id: TaskId): Promise<TaskRecord> {
      return transition(id, 'failed', 'failed');
    },
    async link(from: TaskId, to: TaskId, kind: LinkKind): Promise<LinkRecord> {
      await requireTask(from);
      await requireTask(to);
      const existing = await this.links();
      if (linkWouldCycle(existing, from, to)) {
        throw AlkalineError.cycle(
          `linking ${from} -> ${to} (${kind}) would create a cycle in the board graph.`,
          { from, to, kind },
        );
      }
      const link: LinkRecord = { from, to, kind };
      await store.putRecord(LINKS, `${from}->${to}->${kind}`, link as unknown as Json);
      await recordEvent(from, 'linked');
      return link;
    },
    async links(): Promise<LinkRecord[]> {
      const entries = await store.listRecords(LINKS);
      return entries.map((entry) => entry.value as unknown as LinkRecord);
    },
    async comment(id: TaskId, author: string, body: string): Promise<CommentRecord> {
      await requireTask(id);
      const comment: CommentRecord = {
        id: clock.uuid(),
        task: id,
        author,
        body,
        at: clock.now(),
      };
      await store.putRecord(COMMENTS, comment.id, comment as unknown as Json);
      await recordEvent(id, 'commented', author);
      return comment;
    },
    async comments(id: TaskId): Promise<CommentRecord[]> {
      const entries = await store.listRecords(COMMENTS);
      return entries
        .map((entry) => entry.value as unknown as CommentRecord)
        .filter((comment) => comment.task === id)
        .sort((left, right) => left.at - right.at);
    },
    async events(id?: TaskId): Promise<BoardEvent[]> {
      const entries = await store.listRecords(EVENTS);
      return entries
        .map((entry) => entry.value as unknown as BoardEvent)
        .filter((event) => id === undefined || event.task === id)
        .sort((left, right) => left.at - right.at);
    },
    async reclaimZombies(): Promise<TaskRecord[]> {
      const now = clock.now();
      const entries = await store.listRecords(TASKS);
      const reclaimed: TaskRecord[] = [];
      for (const entry of entries) {
        const task = entry.value as unknown as TaskRecord;
        if (
          task.status === 'in_progress' &&
          task.leaseExpiresAt !== undefined &&
          task.leaseExpiresAt < now
        ) {
          const next: TaskRecord = {
            id: task.id,
            title: task.title,
            status: 'todo',
            createdAt: task.createdAt,
            updatedAt: now,
            attempts: task.attempts,
            ...(task.data !== undefined ? { data: task.data } : {}),
          };
          await saveTask(next);
          await recordEvent(task.id, 'reclaimed', task.assignee);
          reclaimed.push(next);
        }
      }
      return reclaimed;
    },
  };
}
