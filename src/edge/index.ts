/**
 * `@takk/alkaline/edge`: the edge-runtime entry point (Cloudflare Workers, Vercel Edge, Deno, and
 * similar Web-standard runtimes).
 *
 * Edge runtimes do not run Temporal; they run Alkaline. This entry re-exports the entire universal
 * surface, the runtime, the in-memory cell, the clocks, the task board, the replay tools, and the
 * durable MCP helpers, none of which import a Node built-in. The SQLite cell is deliberately absent,
 * because it needs `node:sqlite`; for durable storage at the edge, import `@takk/alkaline/redis` or
 * `@takk/alkaline/postgres` and inject your HTTP-or-socket client, both of which are edge-safe.
 *
 * @packageDocumentation
 */

export type { Board, CreateTaskInput } from '../board/index.js';
export { createBoard } from '../board/index.js';
export * from '../index.js';
export type { DurableToolOptions, ToolInvoker, ToolRequest } from '../mcp/index.js';
export { callTool, durableTool } from '../mcp/index.js';
export type { ExecutionTrace, TraceSummary } from '../replay/index.js';
export {
  formatTrace,
  historyDivergence,
  inspectExecution,
  summarizeHistory,
} from '../replay/index.js';
