/**
 * The Alkaline CLI binary.
 *
 * This file is intentionally thin: it binds the real process streams, the package version, and a
 * real SQLite store cell to the injected {@link CliIO} surface, then delegates every decision to
 * {@link runCli}. Keeping the logic in `commands.ts` (pure over `CliIO`) means the command behavior
 * is unit-tested directly, without spawning a subprocess.
 *
 * @packageDocumentation
 */

import { readFile } from 'node:fs/promises';
import { createSqliteStore } from '../sqlite/index.js';
import type { StateStore } from '../types.js';
import type { CliIO } from './commands.js';
import { runCli } from './commands.js';

/** Resolves the package version from the package.json shipped beside the built CLI. */
async function resolveVersion(): Promise<string> {
  try {
    const url = new URL('../../package.json', import.meta.url);
    const parsed = JSON.parse(await readFile(url, 'utf8')) as { version?: string };
    return parsed.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const io: CliIO = {
  write: (text: string): void => {
    process.stdout.write(text);
  },
  error: (text: string): void => {
    process.stderr.write(text);
  },
  version: resolveVersion,
  openStore: async (path: string): Promise<StateStore> => {
    const store = createSqliteStore({ path });
    await store.open();
    return store;
  },
};

process.exitCode = await runCli(process.argv.slice(2), io);
