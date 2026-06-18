/**
 * Command implementations of the Alkaline CLI.
 *
 * The CLI is a thin, deterministic shell over the library: it opens a durable store cell, reads
 * executions and their traces, and prints them. All I/O, including how a store is opened, is
 * injected through {@link CliIO}, so every command is unit-testable in-process without spawning a
 * subprocess, touching the filesystem, or reading the real clock. The bin entry (`cli/index.ts`) is
 * the only place that binds the real streams and the real SQLite cell.
 *
 * Exit codes: a successful command exits 0; a usage or input error exits 64 (the BSD `EX_USAGE`
 * convention).
 *
 * @packageDocumentation
 */

import { AlkalineError } from '../errors.js';
import { asExecutionId } from '../ids.js';
import { formatTrace, inspectExecution } from '../replay/index.js';
import type { ExecutionStatus, StateStore } from '../types.js';
import type { ParsedArgs } from './args.js';
import { parseArgs, readString } from './args.js';

/** Exit codes, named so the intent is explicit at each return site. */
export const EXIT = {
  /** Success. */
  ok: 0,
  /** Usage or input error: bad flags, unknown command, missing or unknown input. */
  usage: 64,
} as const;

/** Injected I/O, so commands never reach for a global stream, the filesystem, or a store directly. */
export interface CliIO {
  /** Writes machine-readable output to standard output. */
  write(text: string): void;
  /** Writes human-readable notes and errors to standard error. */
  error(text: string): void;
  /** Resolves the CLI version string. */
  version(): Promise<string>;
  /** Opens a state-store cell at the given path. */
  openStore(path: string): Promise<StateStore>;
}

const USAGE = `alkaline, embeddable durable execution for Massive Intelligence (IM) agents.

Usage:
  alkaline <command> [options]

Commands:
  list       List executions held in a durable store.
  show       Show one execution and its full durable trace.
  help       Print this help.
  version    Print the CLI version.

Options:
  --db <path>     Path to a SQLite store file. Defaults to ':memory:', which is empty unless you point at a real file.
  --status <s>    list only: filter by status (running, suspended, completed, failed, paused, cancelled).
  --json          Print machine-readable JSON instead of text.

Exit codes: 0 ok, 64 usage or input error.`;

const STATUSES: ReadonlySet<string> = new Set<ExecutionStatus>([
  'running',
  'suspended',
  'completed',
  'failed',
  'paused',
  'cancelled',
]);

/** Opens the store named by `--db`, runs `body`, and always closes the store. */
async function withStore<T>(
  args: ParsedArgs,
  io: CliIO,
  body: (store: StateStore) => Promise<T>,
): Promise<T> {
  const store = await io.openStore(readString(args, 'db') ?? ':memory:');
  try {
    return await body(store);
  } finally {
    await store.close();
  }
}

/** `list`: list executions, optionally filtered by status. */
async function commandList(args: ParsedArgs, io: CliIO): Promise<number> {
  const status = readString(args, 'status');
  if (status !== undefined && !STATUSES.has(status)) {
    io.error(`unknown status '${status}'.\n`);
    return EXIT.usage;
  }
  return withStore(args, io, async (store) => {
    const filter = status !== undefined ? { status: status as ExecutionStatus } : undefined;
    const executions = await store.listExecutions(filter);
    if (args.flags.json !== undefined) {
      io.write(`${JSON.stringify(executions, null, 2)}\n`);
      return EXIT.ok;
    }
    if (executions.length === 0) {
      io.error('no executions found.\n');
      return EXIT.ok;
    }
    for (const execution of executions) {
      io.write(`${execution.id}  ${execution.status.padEnd(10)}  ${execution.workflow}\n`);
    }
    return EXIT.ok;
  });
}

/** `show`: show one execution and its durable trace. */
async function commandShow(args: ParsedArgs, io: CliIO): Promise<number> {
  const id = args.positionals[0] ?? readString(args, 'id');
  if (id === undefined) {
    io.error('show requires an execution id (alkaline show <id> --db <path>).\n');
    return EXIT.usage;
  }
  return withStore(args, io, async (store) => {
    const trace = await inspectExecution(store, asExecutionId(id));
    if (trace === undefined) {
      io.error(`execution ${id} not found.\n`);
      return EXIT.usage;
    }
    if (args.flags.json !== undefined) {
      io.write(`${JSON.stringify(trace, null, 2)}\n`);
      return EXIT.ok;
    }
    io.write(`${formatTrace(trace)}\n`);
    return EXIT.ok;
  });
}

/**
 * Runs the CLI: dispatches on the first positional command and returns the process exit code. Never
 * throws for an expected error (bad input, unknown command); those are reported to standard error
 * and mapped to {@link EXIT.usage}. Unexpected errors propagate to the caller.
 *
 * @param argv - Arguments after the program name, typically `process.argv.slice(2)`.
 * @param io - The injected I/O surface.
 * @returns The process exit code.
 */
export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);

  if (command === undefined || command === 'help' || args.flags.help !== undefined) {
    io.write(`${USAGE}\n`);
    return command === undefined ? EXIT.usage : EXIT.ok;
  }
  if (command === 'version' || args.flags.version !== undefined) {
    io.write(`${await io.version()}\n`);
    return EXIT.ok;
  }

  try {
    switch (command) {
      case 'list':
        return await commandList(args, io);
      case 'show':
        return await commandShow(args, io);
      default:
        io.error(`unknown command '${command}'. Run 'alkaline help' for usage.\n`);
        return EXIT.usage;
    }
  } catch (error: unknown) {
    if (error instanceof AlkalineError) {
      io.error(`error [${error.code}]: ${error.message}\n`);
      return EXIT.usage;
    }
    throw error;
  }
}
