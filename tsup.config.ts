import { defineConfig } from 'tsup';

/**
 * Build configuration for @takk/alkaline.
 *
 * Nine library entry points (dual ESM + CJS, each with its own .d.ts) plus the Node-only CLI
 * (ESM with shebang). The core entry is universal: it pulls no Node built-ins statically. The
 * SQLite cell loads `node:sqlite` lazily inside a function body, so the core, edge, board, and
 * Postgres/Redis bundles stay free of any Node built-in and remain importable in browsers and
 * edge runtimes. Postgres and Redis cells take their driver injected and import nothing.
 */
export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      'store/index': 'src/store/index.ts',
      'sqlite/index': 'src/sqlite/index.ts',
      'postgres/index': 'src/postgres/index.ts',
      'redis/index': 'src/redis/index.ts',
      'board/index': 'src/board/index.ts',
      'replay/index': 'src/replay/index.ts',
      'mcp/index': 'src/mcp/index.ts',
      'edge/index': 'src/edge/index.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    clean: true,
    treeshake: true,
    splitting: false,
    minify: false,
    target: 'es2022',
    platform: 'neutral',
    removeNodeProtocol: false,
    // The only Node built-in anywhere is `node:sqlite`, loaded lazily inside the SQLite cell.
    // Leave the specifier untouched so non-Node bundlers can tree-shake or stub it and Node
    // resolves it natively at runtime.
    external: [/^node:/],
  },
  {
    entry: {
      'cli/index': 'src/cli/index.ts',
    },
    format: ['esm'],
    dts: false,
    sourcemap: true,
    clean: false,
    treeshake: true,
    splitting: false,
    minify: false,
    target: 'es2022',
    platform: 'node',
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
]);
