/**
 * Positions that ended are in neither 13F list: the tools ask for them apart
 * and never let their absence read as "nothing was sold out".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../ko-fetch.js", async () => ({
  ...(await vi.importActual<typeof import("../ko-fetch.js")>("../ko-fetch.js")),
  koFetch: vi.fn(),
}));
import { koFetch } from "../ko-fetch.js";
import { registerInstitutionTools } from "../tools/institutions.js";
import { registerStockTools } from "../tools/stocks.js";

const mock = vi.mocked(koFetch);
type Row = Record<string, unknown>;
const Q = "2026-09-30";
const held = (ticker: string, over: Row = {}): Row => ({ cik: "1759760", ticker, name_of_issuer: ticker, quarter_date: Q, shares_held: "10", holding_value: "100", share_change: "1", action: "ADDED", ...over });
const gone = (ticker: string, value: string, over: Row = {}): Row => ({ cik: "1759760", ticker, name_of_issuer: `${ticker} INC`, quarter_date: Q, shares_held: "0", holding_value: "0", prev_shares: "300", prev_value: value, action: "CLEARED", ...over });

/** The API: what is held, what ended (`action=CLEARED`), and the filer's quarters. */
function api(o: { held?: Row[]; gone?: Row[] | Error; goneTotal?: number; meta?: Row; total?: number; quarters?: string[] }) {
  mock.mockImplementation((async (_c: unknown, path: string, q: Row = {}) => {
    if (path === "/api/v1/institutions") return [{ cik: "1759760", name: "H&H International Investment", is_current_filer: true }];
    if (q.type === "quarters") return { quarters: (o.quarters ?? [Q, "2026-06-30"]).map((quarter_date) => ({ quarter_date })), latest_quarter: Q };
    const list = q.action === "CLEARED" ? o.gone ?? [] : o.held ?? [];
    if (list instanceof Error) throw list;
    const total = q.action === "CLEARED" ? o.goneTotal ?? list.length : o.total ?? list.length;
    return path.startsWith("/api/v1/stock-holders/")
      ? { data: { data: list, totalCount: total, quarterDate: Q }, meta: {} }
      : { data: list, meta: { total_count: total, entity_grain: "filer", ...o.meta } };
  }) as never);
}

async function call(name: string, args: Row) {
  const server = new McpServer({ name: "t", version: "0" });
  registerInstitutionTools(server, { baseUrl: "https://api.meigu.io", apiKey: "" });
  registerStockTools(server, { baseUrl: "https://api.meigu.io", apiKey: "" });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    await client.listTools();
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError ?? false).toBe(false);
    return { text: (r.content as Array<{ text: string }>).map((c) => c.text).join("\n"), out: (r.structuredContent as { sold_out: unknown }).sold_out as { status: string; total: number | null; rows: Row[] | null } | null };
  } finally {
    await client.close();
    await server.close();
  }
}
const asked = (over: Row) => mock.mock.calls.filter(([, , q]) => Object.entries(over).every(([k, v]) => (q as Row)?.[k] === v)).length;
const FAMILY = { entity_grain: "family", is_family: true };

beforeEach(() => { mock.mockReset(); });

describe("get_institution_holdings: what was sold out", () => {
  const ask = (args: Row = {}) => call("get_institution_holdings", { institution: "1759760", ...args });

  it("lists them, largest first, with what was held before", async () => {
    api({ held: [held("PDD")], gone: [gone("INOD", "5"), gone("BABA", "900"), gone("CRCL", "40")] });
    const r = await ask();
    expect(r.out).toMatchObject({ status: "listed", total: 3, rows: [{ ticker: "BABA", previous_shares: "300", previous_value: "900" }, { ticker: "CRCL" }, { ticker: "INOD" }] });
    expect(r.text).toContain(`### Sold out -- quarter ${Q}`);
    expect(r.text).toMatch(/3 positions in the previous 13F, not in this one\..*merger/);
    expect(r.text).toContain("| **BABA** | BABA INC | 300 |");
  });

  it("none, only when there is a previous quarter to compare with", async () => {
    api({ held: [held("PDD")] });
    expect((await ask()).out).toEqual({ status: "none", total: 0, rows: [] });
    api({ held: [held("PDD")], quarters: [Q, "2026-03-31"] });
    const r = await ask();
    expect(r.out).toEqual({ status: "no_previous_quarter", total: null, rows: null });
    expect(r.text).toContain("no previous quarter on file to compare with");
  });

  it("rows without a baseline: nothing to compare, no further request", async () => {
    api({ held: [held("PDD", { action: "UNKNOWN_NO_BASELINE" })], gone: [gone("X", "1")] });
    expect((await ask()).out?.status).toBe("no_previous_quarter");
    expect(asked({ action: "CLEARED" })).toBe(0);
  });

  it("a cut list says so, and does not pose as the largest", async () => {
    api({ held: [held("PDD")], gone: [gone("AAA", "1"), gone("BBB", "9")], goneTotal: 149 });
    const r = await ask({ entity: "filer" });
    expect(r.out).toMatchObject({ total: 149, rows: [{ ticker: "AAA" }, { ticker: "BBB" }] });
    expect(r.text).toContain("Only 2 are listed, not the largest ones");
    expect(asked({ action: "CLEARED", single_entity: "true" })).toBe(1);
  });

  it("a family: what one filer dropped and another holds did not end; shares are not added up", async () => {
    api({ held: [held("MU")], meta: FAMILY, gone: [gone("MU", "5"), gone("CRWV", "7"), gone("CRWV", "7", { cik: "2" })] });
    expect((await ask()).out).toMatchObject({ status: "listed", total: 1, rows: [{ ticker: "CRWV", previous_shares: null, several_lines: true }] });
  });

  it.each([["more pages", { total: 4000 }], ["a filer still to report", { meta: { ...FAMILY, partial_members: { quarter: Q } } }]])(
    "a family with %s: refuses, and says how to ask", async (_n, over) => {
      api({ held: [held("MU")], gone: [gone("CRWV", "7")], meta: FAMILY, ...over });
      const r = await ask();
      expect(r.out).toEqual({ status: "family_not_fully_listed", total: null, rows: null });
      expect(r.text).toContain("Pass entity='filer'");
      expect(r.text).toContain("Do not say that nothing was sold out");
    });

  it("a note that ended is not the stock sold out, and comes last", async () => {
    const note = gone("", "19940000", { ticker: "", cusip: "47775AAA9", name_of_issuer: "JOBY AVIATION INC", prev_shares: "0" });
    api({ held: [held("JOBY")], gone: [note, { ...note, cusip: "38046YAD3", name_of_issuer: "GOLAR LNG LTD" }, gone("BABA", "900")] });
    const r = await ask();
    expect(r.out).toMatchObject({ total: 3, rows: [{ ticker: "BABA", kind: "stock" }, { ticker: null, kind: "other_security", cusip: "47775AAA9", previous_shares: null }, { cusip: "38046YAD3" }] });
    expect(r.text).toContain("says nothing about the common stock, which may still be held");
    expect(r.text).toContain("| **no ticker** | JOBY AVIATION INC (a note or other security, not the common stock) | — |");
  });

  it("a note booked under the ticker of a stock still held is kept, as a note", async () => {
    api({ held: [held("JOBY")], gone: [gone("JOBY", "5", { prev_shares: "0" })] });
    expect((await ask()).out).toMatchObject({ rows: [{ ticker: "JOBY", kind: "other_security" }] });
  });

  it("one stock: sold out is told apart from never held", async () => {
    api({ gone: [gone("BABA", "900")] });
    expect((await ask({ ticker: "BABA" })).out).toMatchObject({ status: "listed", rows: [{ ticker: "BABA" }] });
    expect(asked({ action: "CLEARED", ticker: "BABA", raw_share_classes: "true" })).toBe(1);
    api({});
    expect((await ask({ ticker: "TSM" })).text).toContain("No: TSM was not in the previous 13F either.");
    api({ held: [held("PDD")] });
    expect((await ask({ ticker: "PDD" })).out).toBeNull();
  });

  it("a family's history cut to the open quarter does not claim the earlier ones were empty", async () => {
    const softwall = { policy_version: "v1", window_start: Q, window_end: "2026-12-31", effective_period: Q, date_basis: "quarter_date", row_cap: 25, truncated: false, returned: 1 };
    api({ held: [held("NVDA", { action: "TRIMMED", share_change: "-441000" })], meta: { ...FAMILY, softwall } });
    const r = await ask({ ticker: "NVDA" });
    expect(r.out).toBeNull();
    expect(r.text).not.toMatch(/without a row|without the position/);
    expect(r.text).toContain("Earlier quarters can be missing here because they are not open");
  });

  it("the list fails: the holdings stand and the gap is named", async () => {
    api({ held: [held("PDD")], gone: new Error("down") });
    const r = await ask();
    expect(r.out?.status).toBe("not_read");
    expect(r.text).toContain("**PDD**");
    expect(r.text).toContain("could not be read just now");
  });

  it("page 2 does not ask again", async () => {
    api({ held: [held("PDD")], total: 60 });
    const r = await ask({ page: 2 });
    expect(r.out).toBeNull();
    expect(r.text).toContain("listed with page=1");
    expect(asked({ action: "CLEARED" })).toBe(0);
  });
});

describe("get_stock_holders: filers that sold out", () => {
  const holder = (name: string, change: number, action: string) => ({ cik: "1", name, shares_held: 0, holding_value: 0, share_change: change, action });

  it("lists them apart from the holders", async () => {
    api({ held: [holder("Vanguard", 5, "ADDED")], gone: [holder("Keywise", -1240417, "CLEARED")], goneTotal: 82 });
    const r = await call("get_stock_holders", { ticker: "CRCL", limit: 1 });
    expect(r.out).toEqual({ status: "listed", total: 82, rows: [{ cik: "1", name: "Keywise", share_change: "-1240417" }] });
    expect(r.text).toMatch(/82 filers: in the previous 13F, not in this one\..*The 1 largest are listed/);
    expect(asked({ action: "CLEARED", sort: "change", limit: 1 })).toBe(1);
  });

  it("none, nothing to compare with, not read", async () => {
    api({ held: [holder("Vanguard", 5, "ADDED")] });
    expect((await call("get_stock_holders", { ticker: "CRCL" })).out).toEqual({ status: "none", total: 0, rows: [] });
    api({ held: [holder("Vanguard", 0, "UNKNOWN_NO_BASELINE")] });
    expect((await call("get_stock_holders", { ticker: "CRCL" })).out?.status).toBe("no_previous_quarter");
    api({ held: [holder("Vanguard", 5, "ADDED")], gone: new Error("down") });
    expect((await call("get_stock_holders", { ticker: "CRCL" })).out?.status).toBe("not_read");
  });

  it("a stock nobody holds any more still names who left", async () => {
    api({ gone: [holder("Keywise", -5, "CLEARED")] });
    const r = await call("get_stock_holders", { ticker: "CRCL" });
    expect(r.text).toContain("No 13F filer on file holds CRCL");
    expect(r.text).toContain("**Keywise**");
  });
});
