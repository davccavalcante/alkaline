/**
 * `@takk/alkaline/mcp`: durable orchestration of Model Context Protocol (MCP) tool calls.
 *
 * An MCP tool call is exactly the kind of non-deterministic, side-effecting, occasionally expensive
 * operation that durable execution exists to tame. Wrapping a call with {@link durableTool} records
 * its result as a memoized step, so a workflow that crashes after the call replays without invoking
 * the tool twice, and it charges the call against the execution's token budget, so a runaway tool
 * loop halts instead of draining a balance. This pairs naturally with @takk/mcpcustoms, which vets a
 * tool call before it runs; Alkaline makes the call that survives durable.
 *
 * @packageDocumentation
 */

import type { Json, WorkflowContext } from '../types.js';

/** A single MCP tool invocation. */
export interface ToolRequest {
  /** The tool name. */
  readonly name: string;
  /** The tool arguments. */
  readonly args?: Json;
}

/** A function that actually performs a tool call against an MCP server or SDK. */
export type ToolInvoker = (request: ToolRequest) => Promise<Json> | Json;

/** Per-call options for a durable tool invocation. */
export interface DurableToolOptions {
  /** Tokens to charge against the execution budget before the call; omit to charge nothing. */
  readonly costTokens?: number;
  /** A custom step name; defaults to `mcp:<tool name>`. */
  readonly step?: string;
}

/** Charges the optional cost and runs the request as a memoized durable step. */
async function invokeDurably(
  ctx: WorkflowContext,
  invoke: ToolInvoker,
  request: ToolRequest,
  options: DurableToolOptions | undefined,
): Promise<Json> {
  const stepName = options?.step ?? `mcp:${request.name}`;
  if (options?.costTokens !== undefined) {
    ctx.spend(options.costTokens, stepName);
  }
  return ctx.step(stepName, () =>
    invoke({ name: request.name, ...(request.args !== undefined ? { args: request.args } : {}) }),
  );
}

/**
 * Runs one MCP tool call durably: charges its optional cost, then records it as a memoized step.
 *
 * @param ctx - The workflow context.
 * @param invoke - The function that performs the call.
 * @param request - The tool request.
 * @param options - Optional cost and step-name overrides.
 * @returns The tool result, memoized on replay.
 */
export function callTool(
  ctx: WorkflowContext,
  invoke: ToolInvoker,
  request: ToolRequest,
  options?: DurableToolOptions,
): Promise<Json> {
  return invokeDurably(ctx, invoke, request, options);
}

/**
 * Binds an invoker to a context and returns a durable caller, so a workflow can issue many tool
 * calls through one function without repeating the wiring.
 *
 * @param ctx - The workflow context.
 * @param invoke - The function that performs each call.
 * @returns A caller that runs each request durably.
 */
export function durableTool(
  ctx: WorkflowContext,
  invoke: ToolInvoker,
): (request: ToolRequest, options?: DurableToolOptions) => Promise<Json> {
  return (request, options) => invokeDurably(ctx, invoke, request, options);
}
