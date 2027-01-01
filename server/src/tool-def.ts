import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodRawShape } from "zod";

/**
 * Every meigu.io tool only READS public SEC / market data from api.meigu.io: it never
 * writes, deletes or changes anything, and its answer depends on an external
 * data source that changes as filings arrive (open world). Declared once so
 * all tools advertise the same hints in tools/list.
 */
export const KO_TOOL_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

/** What a handler returns: Markdown text, optional structured twin, optional error flag. */
export interface ToolResultLike {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolExtras {
  /** Declared only by tools whose every success path returns structuredContent. */
  outputSchema?: ZodRawShape;
  title?: string;
}

/**
 * The input schema that refuses an argument the tool does not have. A plain zod object DROPS it: a misspelt filter
 * (`tickers` for `ticker`) then came back as an unfiltered answer that looks like the filtered one.
 * A tool without inputs stays as it is: nothing can be filtered wrongly, and some clients send such a tool a dummy argument.
 */
export function inputsOf<Args extends ZodRawShape>(name: string, shape: Args) {
  const known = Object.keys(shape);
  if (!known.length) return shape;
  return z.strictObject(shape, {
    error: (issue) => (issue.code === "unrecognized_keys"
      ? `unknown argument ${(issue.keys as string[]).map((k) => `"${k}"`).join(", ")}; nothing was searched. ${name} takes: ${known.join(", ")}`
      : undefined),
  });
}

/**
 * `server.tool(name, description, inputSchema, handler)` with the annotations
 * (and, where the tool has one, the outputSchema) that `server.tool` cannot
 * carry. Same positional shape on purpose: the call sites read as before.
 *
 * Contract when `outputSchema` is set: the SDK REJECTS a success result without
 * structuredContent, or with structuredContent that does not validate -- so a
 * tool may only declare one if every non-error return path builds it.
 */
export function defineTool<Args extends ZodRawShape>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: Args,
  handler: (args: z.infer<z.ZodObject<Args>>) => Promise<ToolResultLike>,
  extras: ToolExtras = {},
): void {
  server.registerTool(
    name,
    {
      title: extras.title,
      description,
      inputSchema: inputsOf(name, inputSchema),
      outputSchema: extras.outputSchema,
      annotations: KO_TOOL_ANNOTATIONS,
    },
    // The SDK types the callback against the exact zod shapes; the handlers
    // are typed at their own call sites, so this one boundary is erased.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler as any,
  );
}
