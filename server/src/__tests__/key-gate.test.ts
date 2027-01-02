/** Without a key nothing is looked up, on any tool; connecting and the list of tools stay open. Through the Worker itself. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index.js";
import { koFetch } from "../ko-fetch.js";
// @ts-expect-error a plain script, without types
import { evaluateApiReached, NOBODYS_KEY } from "../../scripts/lib/deploy-guard.mjs";
import entry from "../index.ts?raw";
import wrangler from "../../wrangler.toml?raw";

const REFUSED = () => new Response(JSON.stringify({ error: { code: "INVALID_API_KEY", message: "Invalid or revoked API key" } }), { status: 401 });
const upstream = vi.fn(async () => REFUSED());
vi.stubGlobal("fetch", upstream);
beforeEach(() => { upstream.mockReset(); upstream.mockImplementation(async () => REFUSED()); });

const ARGS: Record<string, unknown> = {
  institution: "1067983", ticker: "NVDA", query: "nvidia", member: "nancy-pelosi", cik: "1045810", accession_no: "0001045810-26-000001",
  country: "se", issuer: "SE0000115446", product: "IBIT", insider_cik: "1", executive_cik: "1",
};
async function rpc(method: string, params: Record<string, unknown>, headers: Record<string, string> = {}, env: Env = {}, qs = "") {
  const res = await worker.fetch(new Request(`https://mcp.meigu.io/mcp${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), env, {} as ExecutionContext);
  return { status: res.status, result: ((await res.json()) as { result: any }).result }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
type Tool = { name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] } };
const tools = async () => (await rpc("tools/list", {})).result.tools as Tool[];
const needed = (t: Tool) => Object.fromEntries((t.inputSchema.required ?? []).map((k) => [k, ARGS[k]]));

describe("without a key", () => {
  it("connecting works, says where the key is, and lists every tool", async () => {
    const hello = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(hello.status).toBe(200);
    expect(hello.result.instructions).toContain("https://meigu.io/ai/mcp/");
    expect(await tools()).toHaveLength(27);
  });
  it("every tool refuses in one sentence with the address, as a tool error and not an HTTP 401; the API is not asked", async () => {
    for (const t of await tools()) {
      const r = await rpc("tools/call", { name: t.name, arguments: needed(t) });
      expect([r.status, r.result.isError, r.result.content[0].text.startsWith("查 meigu.io 的数据现在要先有一把密钥")], t.name).toEqual([200, true, true]);
    }
    expect(upstream).not.toHaveBeenCalled();
  });
  it("something else in the key's place is named as that", async () => {
    for (const r of [await rpc("tools/call", { name: "search", arguments: { query: "nvidia" } }, { authorization: "Bearer sk-other" }), await rpc("tools/call", { name: "search", arguments: { query: "nvidia" } }, {}, {}, "?key=abc")])
      expect(r.result.content[0].text).toContain("填进来的不是 meigu.io 的密钥");
    expect(upstream).not.toHaveBeenCalled();
  });
  it("no setting opens the deployed Worker: only the golden gate's own entry leaves the gate out", async () => {
    const r = await rpc("tools/call", { name: "search", arguments: { query: "nvidia" } }, {}, { KEYLESS_DEMO: "on", KEY_GATE: "off" } as Env);
    expect(r.result.isError).toBe(true);
    expect(upstream).not.toHaveBeenCalled();
    expect(wrangler).toMatch(/^main = "src\/index\.ts"$/m);
    expect(entry).toContain("export default createWorker() satisfies");
  });
});

describe("with a key", () => {
  it("the reader's key goes on to the API as it came, never in an address, whichever way it was sent", async () => {
    for (const [h, qs] of [[{ authorization: "Bearer mg_live_a" }, ""], [{ "x-api-key": "mg_live_a" }, ""], [{}, "?key=mg_live_a"], [{ authorization: "Bearer ko_live_a" }, ""]] as const) {
      upstream.mockClear();
      await rpc("tools/call", { name: "search", arguments: { query: "nvidia" } }, h, {}, qs);
      const [url, init] = (upstream.mock.calls as unknown as [string, { headers: Record<string, string> }][])[0]!;
      expect(init.headers.Authorization).toBe(`Bearer ${"authorization" in h ? h.authorization.slice(7) : "mg_live_a"}`);
      expect(url).not.toMatch(/_live_|demo/);
    }
  });
  it("a stopped key: every tool says so, and none says there is no data", async () => {
    for (const t of await tools()) {
      const r = await rpc("tools/call", { name: t.name, arguments: needed(t) }, { authorization: "Bearer mg_live_old" });
      expect(r.result.isError, t.name).toBe(true);
      expect(r.result.content[0].text, t.name).toContain("这把密钥已经停用");
    }
  });
  it("a made-up key gets nothing from the one route that is open to everyone, nor from the names this Worker holds", async () => {
    upstream.mockImplementation((async (u: string) =>
      u.includes("/eu/markets") ? Response.json({ data: [{ country: "SE", datasets: [{ dataset: "pdmr_dealings", status: "live", latest_source_date: "2026-12-30" }] }] })
        : REFUSED()) as never);
    for (const t of await tools()) for (const word of ["zzzz", "smith", "巴菲特", "Li Lu", "A"]) {
      const args = Object.fromEntries((t.inputSchema.required ?? []).map((k) => [k, word]));
      const r = await rpc("tools/call", { name: t.name, arguments: args }, { authorization: `Bearer ko_live_${"0".repeat(40)}` });
      expect([r.result.isError, r.result.structuredContent], `${t.name} ${word}`).toEqual([true, undefined]);
      // The words about the key, or the SDK's about an argument of the wrong form; never a name, a candidate or a row.
      expect(r.result.content[0].text, `${t.name} ${word}`).toMatch(/这把密钥已经停用|^MCP error -32602: Input validation/);
      if (!args || !Object.keys(args).length) break;
    }
  });
  it("a good key: the open route costs one small request more, every other tool none", async () => {
    upstream.mockImplementation((async () => Response.json({ data: [], meta: {} })) as never);
    const urls = async (name: string, args: unknown) => {
      upstream.mockClear();
      const r = await rpc("tools/call", { name, arguments: args }, { authorization: "Bearer ko_live_good" });
      expect(r.result.isError ?? false, name).toBe(false);
      return (upstream.mock.calls as unknown as [string][]).map(([u]) => new URL(u)).filter((u) => u.host === "api.meigu.io").map((u) => u.pathname + u.search);
    };
    expect(await urls("get_eu_markets", {})).toEqual(["/api/v1/eu/markets", "/api/v1/institutions?per_page=1"]);
    expect(await urls("search", { query: "nvidia" })).toHaveLength(1);
  });
  it("the key could not be checked: the answer is held back", async () => {
    upstream.mockImplementation((async (u: string) => u.includes("/eu/markets") ? Response.json({ data: [{ country: "SE", datasets: [] }] }) : new Response("", { status: 503 })) as never);
    const r = await rpc("tools/call", { name: "get_eu_markets", arguments: {} }, { authorization: "Bearer ko_live_x" });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).not.toMatch(/Sweden|European markets/);
  });
  it("an open route reached by an odd argument, or an address that does not exist, does not count as the key being taken", async () => {
    for (const path of ["/api/v1/stocks/../data-status", "/api/v1/nowhere"]) {
      upstream.mockImplementation((async () => path.includes("..") ? Response.json({ data: {} }) : new Response("{}", { status: 404 })) as never);
      const config = { baseUrl: "https://api.meigu.io", apiKey: "ko_live_x", key: { accepted: false } };
      await koFetch(config, path).catch(() => undefined);
      expect(config.key.accepted, path).toBe(false);
    }
  });
  it("the check after a deploy knows each answer the API can give about a key nobody has", async () => {
    for (const [status, message] of [[401, "Invalid or revoked API key"], [429, "Too many unknown API keys. Please try again later."], [429, "Rate limit exceeded"]] as const) {
      upstream.mockImplementation((async () => Response.json({ error: { message } }, { status })) as never);
      const { status: http, result } = await rpc("tools/call", { name: "get_eu_markets", arguments: {} }, { authorization: `Bearer ${NOBODYS_KEY}` });
      expect(evaluateApiReached({ ok: true, status: http, body: { result } }).ok, message).toBe(true);
    }
    const { status, result } = await rpc("tools/call", { name: "get_eu_markets", arguments: {} });
    expect(evaluateApiReached({ ok: true, status, body: { result } }).ok).toBe(false);
  });
  it("the key itself is in no answer", async () => {
    upstream.mockImplementation((async () => REFUSED()) as never);
    for (const qs of ["", "?key=ko_live_secret1"]) {
      const r = await rpc("tools/call", { name: "search", arguments: { query: "nvidia" } }, qs ? {} : { authorization: "Bearer ko_live_secret1" }, {}, qs);
      expect(JSON.stringify(r)).not.toContain("secret1");
    }
  });
});
