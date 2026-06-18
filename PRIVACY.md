# Privacy Notice, Alkaline

This notice describes what data `@takk/alkaline` processes when you install and
run it. `alkaline` is an npm library and CLI that runs entirely inside your own
process and infrastructure. The author (David C Cavalcante) hosts no service,
sees no traffic, and collects no telemetry.

Last updated: **2026-06-18**.

---

## 1. What Alkaline is, and isn't

`alkaline` is a durable execution kernel you install and run in your own
environment. There is **no Alkaline cloud**, no account, no sign-up. The author
does not host any endpoint that your installation talks to. The only data
movement Alkaline produces is reading and writing your own durable state to the
state-store cell **you** chose, using the storage **you** configured.

---

## 2. Data Alkaline processes (in your process and your store)

### 2.1 Workflow state and history (in memory or in your store)

Alkaline is event-sourced. For each execution it records the workflow input, the
result of each step, recorded clock reads, signals, token-budget charges, and
the materialized queryable state, all as plain JSON. With the default `memory`
cell this lives only in process memory and is discarded on exit. With a durable
cell it is written to the storage you chose.

### 2.2 Durable cells (only the storage you configure)

- **`memory`**: nothing leaves the process; discarded on exit.
- **`sqlite`** (`@takk/alkaline/sqlite`): written to a local file at the path you
  specify, via the built-in `node:sqlite`. The file is yours, on your disk.
- **`postgres`** and **`redis`** (`@takk/alkaline/postgres`, `/redis`): Alkaline
  issues parameterized commands through the database client **you** inject, to
  **your** database. Alkaline bundles no driver and opens no connection of its
  own; all transport is your client to your server.

### 2.3 Secrets are your responsibility

Alkaline does not hold credentials and has no concept of an API key. If you store
a secret in a workflow input, a step result, or a board task, Alkaline persists
it to your cell exactly as you provided it, the same as any other JSON. Keep
secrets out of durable state, or encrypt them yourself before they enter a step.
The durable `FailureInfo` deliberately drops error stack traces so a thrown error
does not smuggle host paths into your history.

### 2.4 No outbound traffic of its own

The Alkaline core makes zero network calls. The only traffic is the query your
injected Postgres or Redis client issues to your own database, governed by your
own infrastructure policy.

---

## 3. Data Alkaline does NOT collect

- **No telemetry to the author.** Alkaline makes zero outbound network calls to
  the author's infrastructure. The observability surface is an in-process event
  listener you subscribe to yourself; nothing leaves your process unless you
  wire it to leave.
- **No analytics.** No usage statistics, no error reporting, no fingerprinting.
- **No third-party SDK that phones home.** Alkaline has zero required runtime
  dependencies. The Postgres and Redis clients are yours, injected by you; audit
  your own dependency tree with `npm ls --all`.

---

## 4. GDPR + LGPD posture

`alkaline` processes the durable state of the workflows **you** run, not end-user
personal data of its own. The inputs and payloads you put into a workflow are
**your** data under **your** control. If your application puts personal data into
a workflow input, a step result, or a board task, that flow is governed by your
own privacy program, not by Alkaline.

For operators in scope of **GDPR** or **LGPD**:

- **Minimisation**: Alkaline persists only what your workflows produce (inputs,
  step results, signals, materialized state, board records). It records nothing
  you do not route through it, and `ctx.continueAsNew` lets a long-running
  workflow reset its history to a compact summary.
- **Right to erasure**: delete the execution (`store.deleteExecution`), clear the
  store cell, or delete the SQLite file to remove all persisted Alkaline state.
- **Portability**: every cell exports a portable JSON snapshot
  (`store.export()` / `migrateStore`), so durable state is movable by
  construction.

---

## 5. Security disclosure

See [`SECURITY.md`](./SECURITY.md) for vulnerability reports and the threat
model. The author can be reached at **davcavalcante@proton.me** (preferred) or
**say@takk.ag** (Takk relay) with the `[SECURITY]` prefix.

---

## 6. Children

`alkaline` is developer infrastructure with no user-facing surface and no
features directed at children. It is not intended for direct use by children
under 13.

---

## 7. Changes to this notice

This file is versioned in git alongside the code. Material changes are announced
in [`CHANGELOG.md`](./CHANGELOG.md) and in the next release notes on GitHub.

---

## 8. Contact

- General (author): **davcavalcante@proton.me**
- Takk relay: **say@takk.ag**
- LinkedIn: <https://linkedin.com/in/hellodav>
- Security: **davcavalcante@proton.me** (or **say@takk.ag**) with the
  `[SECURITY]` prefix (see [`SECURITY.md`](./SECURITY.md)).
