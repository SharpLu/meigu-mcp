/**
 * An answer with no rows says what was searched, never "there is none". Run
 * through a real MCP client, so the output schemas are enforced too.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../ko-fetch.js", async () => ({
  ...(await vi.importActual<typeof import("../ko-fetch.js")>("../ko-fetch.js")),
  koFetch: vi.fn(),
}));
import { koFetch, KoApiError } from "../ko-fetch.js";
import { noRows, pagingOf } from "../paging.js";
import { registerEuTools } from "../tools/eu.js";
import { registerFilingTools } from "../tools/filings.js";
import { registerCongressTools } from "../tools/congress.js";
import { registerCryptoTools } from "../tools/crypto.js";
import { registerFinancialTools } from "../tools/financials.js";
import { registerGovTools } from "../tools/gov.js";
import { registerForm144Tools } from "../tools/form144.js";
import { registerInsiderTools } from "../tools/insiders.js";
import { registerInstitutionTools } from "../tools/institutions.js";
import { registerMacroTools } from "../tools/macro.js";
import { registerSearchTool } from "../tools/search.js";
import { registerStockTools, splitWords } from "../tools/stocks.js";

const mock = vi.mocked(koFetch);
const config = { baseUrl: "https://api.meigu.io", apiKey: "" };

async function call(name: string, args: Record<string, unknown>) {
  const server = new McpServer({ name: "t", version: "0" });
  for (const reg of [registerFilingTools, registerCongressTools, registerCryptoTools, registerFinancialTools, registerForm144Tools,
    registerInsiderTools, registerInstitutionTools, registerMacroTools, registerSearchTool, registerStockTools, registerEuTools, registerGovTools]) reg(server, config);
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    await client.listTools();
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as Array<{ text: string }>).map((c) => c.text).join("\n"), sc: r.structuredContent as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  } finally {
    await client.close();
    await server.close();
  }
}

/** SEC's recent list as the API serves it: newest first, filtered, at most 200 rows a call. */
function secList(dates: string[]) {
  const all = [...dates].sort().reverse().map((d, i) => ({ accession: `a-${i}`, form: "4", filingDate: d, primaryDocument: "x.xml", primaryDocDescription: "" }));
  mock.mockImplementation((async (_c: unknown, _p: string, q: { form?: string; from?: string; to?: string; limit?: number }) =>
    all.filter((f) => (!q.form || f.form === q.form) && (!q.from || f.filingDate >= q.from) && (!q.to || f.filingDate <= q.to)).slice(0, Math.min(200, q.limit ?? 50))) as never);
}
const days = (n: number, last = "2026-12-30") => Array.from({ length: n }, (_, i) => new Date(Date.parse(last) - i * 86_400_000).toISOString().slice(0, 10));

beforeEach(() => { mock.mockReset(); });

describe("sec_list_filings", () => {
  it("nothing before the list starts: says so, with the oldest date the API returned", async () => {
    const list = days(450);
    secList(list);
    const r = await call("sec_list_filings", { cik: "320193", to: "2014-12-31" });
    expect(r.isError).toBe(false);
    expect(r.text).not.toMatch(/No filings found/);
    expect(r.text).toContain("not proof that no such filing exists");
    expect(r.text).toContain(`the earliest filing on it is dated ${list[449]}`);
    expect(r.text).toContain("older filings are not covered here");
    expect(r.sc).toMatchObject({ rows: [], list_oldest_filing_date: list[449], list_read_to_end: true });
    expect(mock).toHaveBeenCalledTimes(4); // the question, then 450 rows in pages of 200
  });

  it("rows that stop where the list stops are not passed off as all since `from`", async () => {
    const list = days(30);
    secList(list);
    const r = await call("sec_list_filings", { cik: "1", from: "2010-01-01" });
    expect(r.sc.rows).toHaveLength(30);
    expect(r.text).toContain(`dated ${list[29]}. The dates asked for start before that`);
  });

  it("an empty answer inside the list's reach does not claim the dates are out of reach", async () => {
    secList(days(30));
    const r = await call("sec_list_filings", { cik: "1", form_type: "10-K" });
    expect(r.text).toContain("the earliest filing on it is dated 2026-12-01");
    expect(r.text).not.toContain("start before that");
  });

  it("a full answer costs one request and still names the list", async () => {
    secList(days(300));
    const r = await call("sec_list_filings", { cik: "1", from: "2020-01-01", limit: 10 });
    expect(mock).toHaveBeenCalledTimes(1);
    expect(r.text).toContain("only SEC's list of this filer's recent filings");
    expect(r.sc).toMatchObject({ list_oldest_filing_date: null, list_read_to_end: null });
  });

  it("a very long list is not read for ever: 'at least', not 'the earliest'", async () => {
    secList(days(3000));
    const r = await call("sec_list_filings", { cik: "1", to: "2001-01-01" });
    expect(mock).toHaveBeenCalledTimes(9);
    expect(r.text).toMatch(/goes back at least to \d{4}-\d\d-\d\d/);
    expect(r.text).not.toContain("start before that");
    expect(r.sc.list_read_to_end).toBe(false);
  });

  it("a day with more filings than a page does not stall the reading", async () => {
    secList([...Array(250).fill("2026-12-30"), "2026-12-01"]);
    const r = await call("sec_list_filings", { cik: "1", to: "2001-01-01" });
    expect(r.sc).toMatchObject({ list_oldest_filing_date: "2026-12-01", list_read_to_end: true });
  });

  it("when the list's reach cannot be read, the answer says that and stands", async () => {
    mock.mockResolvedValueOnce([] as never).mockRejectedValue(new Error("down"));
    const r = await call("sec_list_filings", { cik: "1", to: "2001-01-01" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("could not be read just now");
    expect(r.sc.list_oldest_filing_date).toBeNull();
  });
});

describe("no rows", () => {
  const WINDOW = { policy_version: "v1", window_start: "2026-09-30", window_end: "2026-12-31", date_basis: "d", row_cap: 25, truncated: false, returned: 0 };
  const EMPTY: Array<[string, Record<string, unknown>, unknown, RegExp]> = [
    ["get_congress_trades", { ticker: "NVDA" }, [], /not proof that none was made.*without a ticker/],
    ["get_congress_member", { member: "nancy-pelosi" }, [], /not proof that the member made none/],
    ["get_crypto_holders", { product: "ZZZ" }, { holders: [], total_count: 0 }, /outside that list gives this same answer/],
    ["get_insider_trades", { ticker: "NVDA" }, [], /Earlier dates were not searched/],
    ["get_insider_trades", { ticker: "NVDA", executive_cik: "1" }, [], /Earlier dates were not searched/],
    ["get_institution_holdings", { institution: "1067983", ticker: "NVDA" }, [], /other quarters were not searched/],
    ["get_form144_notices", { ticker: "NVDA" }, [], /not proof that nobody planned a sale/],
    ["get_ftd_data", { ticker: "NVDA" }, [], /SEC publishes these weeks late/],
    ["get_stock_holders", { ticker: "NVDA" }, { data: [], totalCount: 0, quarterDate: "2026-09-30" }, /at 2026-09-30\. That is not proof/],
    ["get_stock_activity", { ticker: "NVDA" }, { summary: null, trend: [] }, /missing coverage, not zero/],
    ["get_stock_price", { ticker: "NVDA" }, [], /missing data; it does not say the stock is not traded/],
    ["get_stock_financials", { ticker: "NVDA" }, { quarterly: [], annual: [] }, /not proof that none was filed/],
    ["search", { query: "zzzq" }, { institutions: [], stocks: [], insiders: [], congress: [] }, /not proof that no such company or person exists/],
  ];
  it.each(EMPTY)("%s %j says what was searched", async (tool, args, data, says) => {
    mock.mockImplementation((async (_c: unknown, path: string, _q: unknown, o?: { envelope?: boolean }) =>
      path === "/api/v1/institutions" ? [{ cik: "1067983", name: "Berkshire Hathaway Inc", is_current_filer: true }]
        : o?.envelope ? { data, meta: { total_count: 0, softwall: WINDOW } } : data) as never);
    const r = await call(tool, args);
    expect(r.text).toMatch(says);
    // nobody looked: with no rows, whether earlier data exists is not known
    expect(r.text).not.toContain("Earlier data exists");
  });

  const day = (date: string, close: number) => ({ date, open: close, high: close, low: close, close, volume: 5 });
  const priced = async (meta: unknown) => {
    mock.mockImplementation((async (_c: unknown, _p: string, _q: unknown, o?: { envelope?: boolean }) =>
      o?.envelope ? { data: [day("2026-12-31", 147.95), day("2026-12-04", 141.44), day("2026-12-03", 472.5), day("2026-01-02", 370)], meta } : []) as never);
    const r = await call("get_stock_price", { ticker: "NVDA" });
    return { text: r.text, s: r.sc };
  };

  it("a price says where it comes from, for which days, and that dividends are not in it", async () => {
    const { text, s } = await priced({ basis_breaks: [] });
    expect(text).toMatch(/Source: Yahoo Finance.*2026-01-02 to 2026-12-31.*dividends are not added back/);
    expect(text).toContain("| **Price Change** (no dividends) | -60.01% |");
    expect(text).not.toContain("Total Return");
    expect(text).not.toMatch(/Not checked|cannot be compared/);
    expect(s).toMatchObject({ basis_breaks: [], period_high_close: "472.5" });
  });

  it("a split the stored prices do not carry yet: no change, high or low, and why (SITM 2026-12-04)", async () => {
    const { text, s } = await priced({ basis_breaks: [{ date: "2026-12-04", prev_date: "2026-12-03", price_ratio: 0.299337, split_factor: 3, reason: "finra" }] });
    expect(text).not.toContain("60.01");
    expect(text).toContain("2026-12-04: a 3-for-1 split; prices before that day are not converted for it");
    expect(text.match(/not computed \(see below\)/g)).toHaveLength(3);
    expect(s).toMatchObject({ total_return_pct: null, period_high_close: null, period_low_close: null, basis_breaks: [{ date: "2026-12-04", prev_date: "2026-12-03", split_factor: 3 }] });
  });

  it("a jump nobody has confirmed is not called a split (FULC 2026-12-16)", async () => {
    const { text, s } = await priced({ basis_breaks: [{ date: "2026-12-16", prev_date: "2026-12-14", price_ratio: 2.75, split_factor: null, reason: "unconfirmed" }] });
    expect(text).toContain("2026-12-16: a jump in price that may be a split; not confirmed yet");
    expect(s).toMatchObject({ total_return_pct: null, basis_breaks: [{ split_factor: null }] });
  });

  it.each([[{ basis_breaks: null }], [{}]])("breaks not checked (%j) is said, never read as none", async (meta) => {
    const { text, s } = await priced(meta);
    expect(text).toContain("Not checked for unconverted splits");
    expect(s.basis_breaks).toBeNull();
  });

  it.each([[3, "a 3-for-1 split"], [0.1, "a 1-for-10 reverse split"], [1.5, "a 3-for-2 split"], [0.066667, "a 1-for-15 reverse split"], [0.333333, "a 1-for-3 reverse split"]])(
    "split factor %d reads %s", (f, words) => expect(splitWords(f)).toBe(words));

  it("a company the API has no statements for: missing coverage, still an error", async () => {
    mock.mockRejectedValue(new KoApiError("meigu.io API error (404): Not found: No financial data found for NVDA", 404, "NOT_FOUND", null));
    const r = await call("get_stock_financials", { ticker: "NVDA" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not proof that none was filed");
  });

  const LATE: Array<[string, Record<string, unknown>]> = [
    ["get_eu_insider_dealings", { country: "se" }],
    ["get_eu_major_holdings", { country: "se" }],
    ["get_eu_short_positions", { country: "se" }],
    ["get_eu_annual_reports", { country: "se" }],
    ["list_institutions", { search: "berkshire" }],
    ["list_insider_traders", { search: "cook" }],
    ["get_congress_trades", {}],
  ];
  it.each(LATE)("%s: a page past the end is not an empty answer", async (tool, args) => {
    mock.mockResolvedValue({ data: [], meta: { total_count: 108, per_page: 25 } } as never);
    const r = await call(tool, { ...args, page: 9, limit: 25 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Page 9 is past the last row: 108 rows match");
    expect(r.text).not.toMatch(/No row in|No insider trade found|rows on file|came back/);
  });

  it("a page past the end says rows exist", () => {
    const p = (total: number | undefined) => pagingOf({ total_count: total } as never, { page: 9, limit: 50, returned: 0 });
    expect(noRows(p(208), "none")).toBe("Page 9 is past the last row: 208 rows match, use a lower page.");
    expect(noRows(p(undefined), "none")).toContain("says nothing about the pages before it");
    expect(noRows(null, "none")).toBe("none");
    // rows were dropped from a page inside the list: it is not past the end
    expect(noRows(pagingOf({ total_count: 500 } as never, { page: 2, limit: 50, returned: 0 }), "none")).toBe("Page 2 holds no rows. This says nothing about the pages before it.");
  });
});
