/**
 * An argument a tool does not have is refused, not dropped. 2027-01-01: search_gov_contracts {"tickers":["LMT"]} came
 * back with AT&T and KBR, the same answer as no filter at all, and nothing in it said so.
 * Through the Worker itself, over HTTP, so that the schema the SDK really uses is the one tested.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import worker from "../index.js";

const env: Env = { MEIGU_API_URL: "https://api.meigu.io", CF_VERSION_METADATA: { id: "v-1" } };
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await worker.fetch(new Request("https://mcp.meigu.io/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer ko_live_t" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), env, {} as ExecutionContext);
  return { res, body: await res.json() as { result: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
type Tool = { name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown } };
const tools = async () => (await rpc("tools/list")).body.result.tools as Tool[];

describe("arguments a tool does not have", () => {
  const upstream = vi.fn(async () => new Response("{}", { status: 500 }));
  vi.stubGlobal("fetch", upstream);
  afterEach(() => upstream.mockClear());

  it("search_gov_contracts with `tickers`: an error that names the argument and lists the real ones; nothing is asked upstream", async () => {
    const { result } = (await rpc("tools/call", { name: "search_gov_contracts", arguments: { tickers: ["LMT"] } })).body;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('unknown argument "tickers"; nothing was searched. search_gov_contracts takes: view, ticker, ');
    expect(upstream).not.toHaveBeenCalled();
  });

  it("every tool that takes arguments does the same, and says so in tools/list", async () => {
    const all = await tools();
    expect(all.length).toBeGreaterThanOrEqual(27);
    const withInputs = all.filter((t) => Object.keys(t.inputSchema.properties ?? {}).length);
    expect(all.filter((t) => !withInputs.includes(t)).map((t) => t.name)).toEqual(["get_crypto_exposure", "get_eu_markets"]);
    for (const t of withInputs) {
      expect(t.inputSchema.additionalProperties, t.name).toBe(false);
      const { result } = (await rpc("tools/call", { name: t.name, arguments: { no_such_argument: 1 } })).body;
      expect(result.isError, t.name).toBe(true);
      expect(result.content[0].text, t.name).toContain(`unknown argument "no_such_argument"; nothing was searched. ${t.name} takes: ${Object.keys(t.inputSchema.properties!).join(", ")}`);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("a tool without arguments still answers a client that sends it a dummy one", async () => {
    await rpc("tools/call", { name: "get_crypto_exposure", arguments: { random_string: "x" } });
    expect(upstream).toHaveBeenCalled();
  });

  it("every answer names the version that gave it", async () => {
    expect((await rpc("tools/list")).res.headers.get("x-meigu-mcp-version")).toBe("v-1");
  });
});
