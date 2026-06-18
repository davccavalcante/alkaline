# @takk/alkaline, Technical Specification

**Version:** 1.0.0
**Status:** Stable
**License:** Apache-2.0

This document is the binding contract between `@takk/alkaline` and its consumers. Behavior described here is covered by SemVer: breaking changes require a major version bump and a deprecation cycle (see [SEMVER POLICY](#52-semver-policy)).

---

## 1. Purpose

`alkaline` is an embeddable, zero-runtime-dependency durable execution kernel for Massive Intelligence (IM) agents and non-human entities (NHEs). It runs in your process and gives a long-running workflow:

- **Durable state** persisted to a swappable state-store cell, survives a crash and resumes.
- **Deterministic replay** with divergence detection: every effect routed through the context is recorded and replayed verbatim.
- **Opt-in retries** with exponential backoff, per step, per workflow, or per runtime.
- **Loop prevention**: native graph cycle detection via depth headers and an enforced token budget.
- **Coordination**: signals, queries, pause, resume, child workflows, and a Hermes-Agent-style multi-agent task board.

It is library-shaped, not service-shaped. There is no central server, no SaaS dependency, no SDK lock-in. The mental model is the SQLite of durable workflows: one writer per execution.

---

## 2. Public surface

### 2.1 Entry points

The package ships nine subpath exports, each with separate `import` (ESM) and `require` (CJS) conditions and matching `.d.ts` / `.d.cts` files:

| Subpath | Use |
|---|---|
| `.` | Core: `createRuntime`, `defineWorkflow`, clocks, the memory cell, errors, types |
| `./store` | The `StateStore` contract, the memory cell, and `migrateStore` |
| `./sqlite` | `createSqliteStore`, backed by the built-in `node:sqlite` (Node 22.5+) |
| `./postgres` | `createPostgresStore`, over a Postgres client you inject |
| `./redis` | `createRedisStore`, over a Redis client you inject |
| `./board` | `createBoard`, the durable multi-agent task board |
| `./replay` | `inspectExecution`, `formatTrace`, `summarizeHistory`, `historyDivergence` |
| `./mcp` | `durableTool`, `callTool`, durable Model Context Protocol tool calls |
| `./edge` | The edge-safe surface (no Node built-in, the SQLite cell omitted) |
| `./package.json` | Manifest access for tooling |

An `alkaline` binary is exposed via `package.json#bin -> ./dist/cli/index.js`.

### 2.2 Core API

#### `createRuntime(options?: RuntimeOptions): Runtime`

Creates an in-process durable runtime. Defaults to a fresh memory cell and the system clock. `RuntimeOptions` carries an optional `store`, `clock`, `maxDepth` (default 16), `budget`, `meter`, `onEvent`, default `retry` policy, and an injectable `delay` used between retries.

The `Runtime` surface: `register`, `start`, `resume`, `signal`, `query`, `pause`, `cancel`, `getExecution`, `listExecutions`, `runDueTimers`, `swapStore`, and `close`. `start` returns an `ExecutionHandle` whose `result()` resolves to the output when completed, rejects with the failure when failed, and rejects when not yet terminal.

#### `defineWorkflow<I, O>(definition: WorkflowDefinition<I, O>): WorkflowDefinition<I, O>`

The identity helper that gives a workflow its inferred input and output types. A definition carries a unique `name`, a deterministic `handler`, optional read-only `queries`, an optional `maxDepth`, an optional default `budget`, and an optional default `retry` policy.

#### `WorkflowContext`

The durable surface a handler runs against:

```ts
interface WorkflowContext {
  step<T extends Json>(name: string, fn: () => Promise<T> | T, options?: StepOptions): Promise<T>;
  sleep(name: string, ms: number): Promise<void>;
  now(): number;
  random(): number;
  uuid(): string;
  spend(tokens: number, label?: string): void;
  waitForSignal<T extends Json = Json>(name: string): Promise<T>;
  child<O extends Json, I extends Json>(workflow: string | WorkflowDefinition<I, O>, input: I): Promise<O>;
  setState(state: Json): void;
  continueAsNew(input: Json): never;
  readonly executionId: ExecutionId;
  readonly workflow: string;
  readonly attempt: number;
  readonly info: ExecutionInfo;
}
```

### 2.3 Error model

`alkaline` throws exactly one error class, `AlkalineError`, carrying a stable machine-readable `code` (branch on the code, never the message) and optional structured `details`. A suspended or failed execution is NOT thrown; it is an `ExecutionRecord` whose `status` reflects the outcome.

| Code | Meaning |
|---|---|
| `ERR_INVALID_INPUT` | A caller contract violation (unnamed workflow, unknown workflow, bad budget). |
| `ERR_NOT_FOUND` | A missing execution, task, or query. |
| `ERR_DETERMINISM` | The workflow code diverged from recorded history on replay. |
| `ERR_CYCLE_DETECTED` | A cycle in the child call graph or the board link graph. |
| `ERR_DEPTH_EXCEEDED` | A child chain past the configured maximum depth. |
| `ERR_BUDGET_EXCEEDED` | An execution spent past its declared token budget. |
| `ERR_CONFLICT` | A duplicate id or a board state-transition conflict. |
| `ERR_STORE` | A failure raised by a state-store cell. |
| `ERR_CLOSED` | Use of a closed runtime or cell. |

### 2.4 Runtime events

`onEvent` receives a `RuntimeEvent` discriminated union: `started`, `suspended`, `completed`, `failed`, `signal`. A listener that throws must not crash the runtime.

---

## 3. Architecture

```
+-----------------------------------------+
| Caller code                             |
| const rt = createRuntime({...})         |
| await rt.start('research', input)       |
+-------------------+---------------------+
                    | drive (tick loop)
                    v
+-----------------------------------------+
| Runtime (in-process engine)             |
| - workflow registry                     |
| - replay machine (cursor memoization)   |
| - history recorder                      |
| - cycle detector (depth headers)        |
| - token budget tracker                  |
| - signal / query / pause / resume       |
| - scheduler (re-entrancy guarded)       |
+-------------------+---------------------+
                    | StateStore contract
                    v
+-----------------------------------------+
| Cell: memory | sqlite | postgres | redis|
+-----------------------------------------+
```

### 3.1 Replay model

The engine is event-sourced. On each tick it reloads the full history, runs the handler from the top, and advances a cursor: each context operation that is already recorded returns its stored value without re-running the effect (the successful outcome is exactly-once), and each new operation executes, records, and advances. A divergence between the workflow code and the history at the same cursor raises `ERR_DETERMINISM`. Operations that cannot make progress (a future timer, an unmatched signal, an incomplete child) suspend the execution.

### 3.2 Retry policy

`StepOptions.retry` (or the workflow or runtime default) is a `RetryPolicy` (`maxAttempts`, `backoffMs`, `factor`, `maxBackoffMs`) with a `retryable` predicate. A step is re-attempted on failure up to `maxAttempts`, giving at-least-once execution of the effect; the memoized result still makes the successful outcome exactly-once. The default is a single attempt so a non-idempotent step never repeats by surprise. The attempt count is recorded in the step's history event.

### 3.3 Cycle detection and token budget

Every execution carries depth headers (a depth index and a workflow-name path). A child whose name appears in its ancestry raises `ERR_CYCLE_DETECTED`; a child past `maxDepth` raises `ERR_DEPTH_EXCEEDED`. The board's dependency link graph is guarded by a three-color depth-first search. `ctx.spend` charges against the declared budget and raises `ERR_BUDGET_EXCEEDED` the moment a charge would pass it.

### 3.4 continueAsNew

`ctx.continueAsNew(input)` ends the current run and restarts the same execution id with fresh input and an empty history, bounding long-horizon runs that would otherwise saturate a workflow log.

### 3.5 State-store cells

A `StateStore` persists execution records, an append-only history log, a signal inbox, and namespaced record collections (used by the board), and exports and imports a portable JSON snapshot. Four cells ship:

- `createMemoryStore`: in-process maps, default, ephemeral, deep-copies on every read and write.
- `createSqliteStore`: the built-in `node:sqlite`, a single file, loaded lazily; needs Node 22.5+.
- `createPostgresStore` and `createRedisStore`: dependency-injected, the client you pass issues every command; Alkaline bundles no driver.

`runtime.swapStore` hot-swaps the cell (migrating contents by default) and `migrateStore` recharges one cell from another.

### 3.6 Task board

`createBoard` persists tasks through any cell with explicit states (`todo`, `in_progress`, `blocked`, `done`, `failed`), claim and heartbeat, lease-based zombie reclaim (`reclaimZombies`), a cycle-checked dependency link graph, comments, and an append-only event log.

---

## 4. Operational targets

The kernel is small; targets here are runtime characteristics, not service SLOs.

| Target | Budget |
|---|---|
| Runtime dependencies (required) | 0 |
| ESM core bundle (`dist/index.js`, brotli) | < 14 KB |
| Edge bundle (`dist/edge/index.js`, brotli) | < 12 KB |
| Node built-ins in the core, edge, board, store, postgres, redis bundles | 0 |
| Engines | Node >= 20.0.0 (the SQLite cell needs Node 22.5+) |

---

## 5. Stability promise

### 5.1 What counts as the public API

For 1.0.0 onward:

- Every name exported from `./dist/index.{js,cjs,d.ts}` and from each subpath export.
- Every type, interface, class shape, function signature, and discriminated-union variant reachable from those exports.
- The shape of `RuntimeOptions`, `WorkflowDefinition`, `WorkflowContext`, `ExecutionRecord`, `HistoryEvent`, `StateStore`, and every `RuntimeEvent` payload.
- The stable `AlkalineError` codes.
- The CLI flags and subcommands of `alkaline`.

Not part of the public API: anything inside `src/` not re-exported from an entry point, files whose name starts with `_`, the format of debug lines, and the internal layout of the engine's intermediate state.

### 5.2 SemVer policy

| Change | Bump |
|---|---|
| Bug fix, internal refactor, doc-only | patch (`1.0.0 -> 1.0.1`) |
| New export, new optional field, new error code, new event kind | minor (`1.0.0 -> 1.1.0`) |
| Renaming or removing an export, signature change, history-event schema change, CLI flag removal | major (`1.0.0 -> 2.0.0`) |

### 5.3 Deprecation policy

Breaking a public API requires announcing the deprecation in a minor of the current major (`@deprecated` JSDoc plus a debounced runtime warning), shipping the deprecated path for at least one further minor, and removing it only in the next major with a `MIGRATING.md`. Security-driven exceptions ship in the next patch with a `### Security` CHANGELOG entry.

### 5.4 License and provenance invariants

- License stays Apache-2.0 within a major.
- `NOTICE` is preserved verbatim in the tarball.
- Every release is published with `--provenance` (SLSA attestation by GitHub Actions). Verify with `npm view @takk/alkaline@<version> --json | jq .dist.attestations`.

---

## 6. Runtime expectations

- `alkaline` is a library; the core calls out to no service at import time and makes no network call of its own.
- Replay re-runs the handler from the top on each tick. Keep all non-determinism inside the context (`step`, `now`, `random`, `uuid`) so replay is faithful.
- Alkaline follows a single-writer model: one writer per execution. It is for a single embedded agent or a single self-hosted server, not for concurrent multi-writer drivers of the same execution.
- Durable timers (`ctx.sleep`) are advanced by the host via `runtime.runDueTimers`, or by an injected clock you control.

---

## 7. Test surface

- A shared `StateStore` conformance suite plus a suspend-and-resume workflow, run against all four cells (the Postgres and Redis cells against faithful in-memory client fakes).
- Engine tests for memoization, deterministic replay, seed reproducibility, failure propagation, the token budget, cycle detection, child suspension, timers, pause, resume, cancel, swap, and continue-as-new.
- Unit tests for the retry policy, the board lifecycle and zombie reclaim, the replay tools, the durable MCP helper, the clocks, the ids, serialization, and the CLI (in-process over an injected I/O surface, never the tsx wrapper).

Coverage thresholds enforced via `vitest.config.ts`: `lines >= 80`, `functions >= 80`, `statements >= 80`, `branches >= 60`. Current run (1.0.0): statements 88%, lines 88%, functions 93%, branches 73%, across 69 tests in 13 suites, green on Node 20, 22, and 24.

---

## 8. Non-goals (in 1.0)

- Distributed multi-writer leasing of a single execution (Alkaline is single-writer by design; a zero-dependency optimistic-concurrency option is on the roadmap).
- A real-server Postgres and Redis integration matrix (the cells are tested against client fakes today).
- A hosted observability dashboard (a separate product).
- Workflow hot code upgrade and a built-in worker poller (planned for a later release).

See [TASK.md](./TASK.md) for the live deferred-work list.
