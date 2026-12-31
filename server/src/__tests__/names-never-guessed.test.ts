/**
 * No tool answers for somebody it was not asked about (every other lookup by
 * name or ticker; institutions are in resolve.test.ts). Run through a real MCP
 * client, so the output schemas are enforced too.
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
import { registerInstitutionTools } from "../tools/institutions.js";
import { registerCryptoTools } from "../tools/crypto.js";
import { registerStockTools } from "../tools/stocks.js";
import { registerFinancialTools } from "../tools/financials.js";
import { registerMacroTools } from "../tools/macro.js";
import { registerForm144Tools } from "../tools/form144.js";
import { registerInsiderTools } from "../tools/insiders.js";
import { registerCongressTools } from "../tools/congress.js";
import { registerSearchTool } from "../tools/search.js";
import { hasWholeWords, isPerson } from "../person-match.js";
import { holdSiteNames } from "../site-names.js";
import { forgetRegistered } from "../resolve.js";
import { SAVED_NAMES } from "./setup-site-names.js";

const mock = vi.mocked(koFetch);
const config = { baseUrl: "https://api.meigu.io", apiKey: "" };

type Handler = (path: string, params: Record<string, unknown>) => unknown;
const upstream = (h: Handler) => mock.mockImplementation((async (_c: unknown, path: string, params = {}) => h(path, params)) as never);
const paths = () => mock.mock.calls.map((c) => c[1]);

async function call(name: string, args: Record<string, unknown>) {
  const server = new McpServer({ name: "t", version: "0" });
  for (const reg of [registerInstitutionTools, registerCryptoTools, registerStockTools, registerFinancialTools, registerMacroTools,
    registerForm144Tools, registerInsiderTools, registerCongressTools, registerSearchTool]) reg(server, config);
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

beforeEach(() => { mock.mockReset(); forgetRegistered(); }); // braces: a returned mock would be CALLED as the cleanup

const HOLDING = { cik: "1709323", quarter_date: "2026-09-30", ticker: "GOOG", name_of_issuer: "ALPHABET INC", shares_held: "4994600", holding_value: "1710354626", portfolio_weight_pct: 45.23, action: "UNCHANGED", share_change: "0" };

describe("institutions", () => {
  it("李录: the answer names the filer, the CIK and the quarter", async () => {
    upstream((p) => (p === "/api/v1/institutions" ? [{ cik: "1709323", name: "Himalaya Capital Management LLC", is_current_filer: true }] : { data: [HOLDING], meta: { entity_grain: "filer", requested_cik: "1709323" } }));
    const r = await call("get_institution_holdings", { institution: "李录" });
    expect([...new Set(paths())]).toEqual(["/api/v1/institutions", "/api/v1/holdings/1709323"]);
    expect(r.text).toContain("**Filer:** Himalaya Capital Management LLC -- Li Lu (李录) -- CIK 1709323 -- 13F quarter 2026-09-30");
    expect(r.sc).toMatchObject({ status: "answered", filer: { cik: "1709323", name: "Himalaya Capital Management LLC" }, candidates: [], quarter_date: "2026-09-30" });
  });

  it("an inexact name: candidates with CIK, quarter and size, and the holdings route is never called", async () => {
    upstream((p) => (p === "/api/v1/institutions" ? [{ cik: "1505817", name: "Fiera Capital Corp", portfolio_value: "40000000000", quarter_date: "2026-09-30", is_current_filer: true }] : { institutions: [] }));
    for (const [tool, rows] of [["get_institution_holdings", "rows"], ["get_crypto_holder", "positions"]]) {
      mock.mockClear();
      const r = await call(tool, { institution: "Fiera" });
      expect(r.isError).toBe(false);
      expect(r.text).toMatch(/^NOT ANSWERED/);
      // one registered name: confirm it; "ask which" would be a question with one answer
      expect(r.text).toContain("One filer came up; its name is not the same, at most similar. Confirm with the user that this is the one meant, then call again with its CIK.");
      expect(r.text).not.toMatch(/ask which is meant|share the name|The filers below/);
      expect(r.sc).toMatchObject({ status: "choose", filer: null, [rows]: null, candidates: [{ cik: "1505817", name: "Fiera Capital Corp", latest_quarter: "2026-09-30", portfolio_value: "40000000000" }] });
      expect(paths()).toEqual(["/api/v1/institutions", "/api/v1/search"]);
    }
  });

  it("a CIK nobody files under is not found, not an empty portfolio", async () => {
    upstream((p) => (p === "/api/v1/institutions" ? [] : { data: [], meta: {} }));
    const r = await call("get_institution_holdings", { institution: "9999999999" });
    expect(r.sc).toMatchObject({ status: "not_found", rows: null });
    expect(r.text).toMatch(/^NOT ANSWERED/);
  });

  it("list_institutions states the exact match apart from the similar rows, and an empty list in words", async () => {
    upstream(() => ({ data: [], meta: {} }));
    const r = await call("list_institutions", { search: "李录" });
    expect(r.text).toContain("**Exact match:** Li Lu (李录) -- Himalaya Capital, CIK 1709323");
    expect(r.text).not.toContain("| # |");
    expect(r.sc.exact_matches).toEqual([{ cik: "1709323", name: "Himalaya Capital", person: "Li Lu (李录)" }]);
  });
});

const TRADE = (member_name: string) => ({ member_name, chamber: "house", ticker: "NVDA", asset_description: "NVIDIA", transaction_type: "purchase", transaction_date: "2026-11-01", disclosure_date: "2026-11-20", amount_range: "$1,001 - $15,000", owner: "self" });

describe("members of Congress", () => {
  it.each(["佩洛西", "南希·佩洛西", "Nancy Pelosi", "nancy-pelosi"])("%s -> nancy-pelosi, named as filed", async (member) => {
    upstream(() => ({ data: [TRADE("Nancy Pelosi")], meta: { resolved_member: "Nancy Pelosi" } }));
    const r = await call("get_congress_member", { member });
    expect(paths()).toEqual(["/api/v1/congress-trades/nancy-pelosi"]);
    expect(r.text).toContain("## Nancy Pelosi — Trading History");
    expect(r.sc).toMatchObject({ answered_member: "Nancy Pelosi", candidates: [] });
  });

  it("several members: the list upstream gives, not 'no trades'", async () => {
    upstream(() => ({ data: [], meta: { ambiguous: true, candidates: [{ member_name: "Rick Scott", trades: 12 }, { member_name: "Scott H. Peters", trades: 30 }] } }));
    const r = await call("get_congress_member", { member: "scott" });
    expect(r.text).toMatch(/^NOT ANSWERED/);
    expect(r.text).not.toContain("No machine-readable trades");
    expect(r.text).toContain("Do not pick one for the user: ask which is meant");
    expect(r.sc).toMatchObject({ rows: null, candidates: [{ name: "Rick Scott", trades: 12 }, { name: "Scott H. Peters", trades: 30 }] });
  });

  it("one member who only contains the letters is offered, not answered", async () => {
    upstream(() => ({ data: [TRADE("Sam T. Liccardo")], meta: { resolved_member: "Sam T. Liccardo" } }));
    const r = await call("get_congress_member", { member: "Li" });
    expect(r.sc).toMatchObject({ rows: null, answered_member: null, candidates: [{ name: "Sam T. Liccardo" }] });
    expect(r.text).toContain("confirm with the user that this is the one meant, then call again with that name");
    expect(r.text).not.toContain("ask which is meant");
  });

  it("a Chinese name nobody has is not sent upstream", async () => {
    const r = await call("get_congress_member", { member: "张三" });
    expect(mock).not.toHaveBeenCalled();
    expect(r.text).toContain("this is not a statement that the person made none");
  });

  it("the trades feed is searched by the name as filed", async () => {
    upstream((p) => (p === "/api/v1/congress-trades/tommy-tuberville"
      ? { data: [], meta: { resolved_member: "Tuberville, Tommy" } }
      : { data: [TRADE("Tuberville, Tommy")], meta: {} }));
    const r = await call("get_congress_trades", { search: "Tommy Tuberville" });
    expect(mock.mock.calls[1][2]).toMatchObject({ search: "Tuberville, Tommy" });
    expect(r.sc.rows).toHaveLength(1);
  });

  it("feed rows that only contain the letters are not the person; several people are named", async () => {
    upstream(() => ({ data: [TRADE("Sam T. Liccardo")], meta: {} }));
    expect((await call("get_congress_trades", { search: "Li" })).sc).toMatchObject({ rows: null, candidates: [{ name: "Sam T. Liccardo" }] });
    upstream(() => ({ data: [TRADE("Rick Scott"), TRADE("Scott H. Peters")], meta: {} }));
    expect((await call("get_congress_trades", { search: "Scott" })).text).toContain("These rows are 2 different people: Rick Scott; Scott H. Peters.");
  });

  it("a full name nobody has is refused, an outage is an error", async () => {
    upstream(() => { throw new KoApiError("nf", 404, null, null); });
    expect((await call("get_congress_trades", { search: "Nobody Special" })).sc).toMatchObject({ rows: null, candidates: [] });
    upstream(() => { throw new KoApiError("down", 503, null, null); });
    expect((await call("get_congress_trades", { search: "Nobody Special" })).isError).toBe(true);
  });
});

const PRICE = { data: [{ date: "2026-12-29", open: 1, high: 1, low: 1, close: 1, volume: 1 }], meta: {} };
const stocks = (rows: unknown[]) => (p: string) => (p === "/api/v1/search" ? { stocks: rows } : PRICE);
const NO_PRICE = { data: [], meta: {} };
/** `trading`: the symbols that have prices this month. The probe asks without the envelope, for one row. */
const market = (rows: unknown[], trading: string[] = []) => (p: string, q: Record<string, unknown>) => {
  if (p === "/api/v1/search") return { stocks: rows };
  const traded = trading.includes(p.split("/").pop()!);
  if (q.per_page === 1 && q.days === 30) return traded ? PRICE.data : [];
  return traded ? PRICE : NO_PRICE;
};
const STOCK_TOOLS = ["get_stock_price", "get_stock_profile", "get_stock_holders", "get_stock_activity", "get_stock_financials", "get_insider_trades", "get_form144_notices", "get_ftd_data"];

describe("tickers", () => {
  it.each([
    ["英伟达", "/api/v1/stock-price/NVDA", "**Security:** NVDA -- NVIDIA Corp Com (英伟达) (asked as \"英伟达\")"],
    ["nvda", "/api/v1/stock-price/NVDA", "**Security:** NVDA -- NVIDIA Corp Com (英伟达)"],
    ["BRK.B", "/api/v1/stock-price/BRK.B", "**Security:** BRK-B -- Berkshire Hathaway (伯克希尔 B)"],
    ["BRKB", "/api/v1/stock-price/BRK.B", "**Security:** BRK-B"],
    ["brk-b", "/api/v1/stock-price/BRK.B", "**Security:** BRK-B"],
  ])("%s -> %s", async (ticker, path, line) => {
    upstream(stocks([]));
    const r = await call("get_stock_price", { ticker });
    expect(paths().at(-1)).toBe(path);
    expect(r.text).toContain(line);
  });

  it("a share class whose prices are only under the hyphen spelling is asked for that way too", async () => {
    upstream((p) => (p === "/api/v1/search" ? { stocks: [{ ticker: "BF-B", name: "Brown-Forman" }] } : p.endsWith("BF-B") ? PRICE : { data: [], meta: {} }));
    const r = await call("get_stock_price", { ticker: "BF.B" });
    expect(paths().slice(1)).toEqual(["/api/v1/stock-price/BF.B", "/api/v1/stock-price/BF-B"]);
    expect(r.text).toContain("## BF-B Price");
  });

  it("the fails-to-deliver file spells the class share without a separator", async () => {
    upstream(() => ({ data: [], meta: {} }));
    await call("get_ftd_data", { ticker: "BRK.B" });
    expect(mock.mock.calls[0][2]).toMatchObject({ ticker: "BRKB" });
  });

  const refused: Array<[string, unknown[], string[]]> = [
    ["谷歌", [], ["GOOGL", "GOOG"]],
    ["FORD", [{ ticker: "FWDI", name: "Forward Industries, Inc.", former_ticker: "FORD" }, { ticker: "F", name: "Ford Motor Company" }], ["FWDI", "used the symbol FORD before"]],
    // As the API answered on 2026-12-30: the old symbol is still a row, with 13F data that stops in 2024.
    ["FORD", [{ ticker: "FWDI", name: "Forward Industries, Inc.", former_ticker: "FORD" }, { ticker: "FORD", name: "FORWARD INDUSTRIES INC" }, { ticker: "F", name: "FORD MOTOR CO" }], ["FWDI", "| **F** | FORD MOTOR CO"]],
    ["Costco", [{ ticker: "COST", name: "COSTCO WHOLESALE CORP /NEW" }], ["| **COST** | COSTCO WHOLESALE CORP /NEW |"]],
    ["General", [{ ticker: "GE", name: "General Electric" }, { ticker: "GM", name: "General Motors" }], ["GE", "GM"]],
    ["不存在的公司", [], ["not a ticker symbol"]],
  ];
  it.each(refused)("%s is refused with who it could be", async (ticker, rows, want) => {
    upstream(market(rows));
    for (const tool of STOCK_TOOLS) {
      mock.mockClear();
      const r = await call(tool, { ticker });
      expect(r.isError, tool).toBe(true);
      expect(r.text, tool).toMatch(/^NOT ANSWERED/);
      for (const w of want) expect(r.text, tool).toContain(w);
      expect(mock.mock.calls.filter((c) => c[1] !== "/api/v1/search" && !(c[1].startsWith("/api/v1/stock-price/") && c[2]?.days === 30)), tool).toEqual([]);
    }
  });

  // Rows as api.meigu.io answered on 2026-12-30.
  const TEAM = [{ ticker: "TEAM", name: "Atlassian Corp" }, { ticker: "TISI", name: "TEAM INC" }];
  it.each([
    ["TEAM", TEAM, "**Security:** TEAM -- Atlassian Corp. **Check:** TEAM INC has the symbol TISI and is also called \"TEAM\""],
    ["team", TEAM, "**Security:** TEAM -- Atlassian Corp"],
    ["FOX", [{ ticker: "FOX", name: "Fox Corp" }, { ticker: "FOXA", name: "Fox Corp" }], "**Security:** FOX -- Fox Corp. **Check:** Fox Corp has the symbol FOXA"],
    ["ICON", [{ ticker: "ICON", name: "Icon Energy Corp" }, { ticker: "ICLR", name: "ICON PLC" }], "**Security:** ICON -- Icon Energy Corp. **Check:** ICON PLC has the symbol ICLR"],
  ])("a symbol that exists always answers, whoever else has that name: %s", async (ticker, rows, line) => {
    upstream(market(rows, [ticker.toUpperCase()]));
    const r = await call("get_stock_price", { ticker });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(line);
    for (const tool of STOCK_TOOLS) expect((await call(tool, { ticker })).text, tool).not.toMatch(/^NOT ANSWERED/);
  });

  it("every symbol a refusal offers is answered when it is asked for", async () => {
    const rows = [{ ticker: "GE", name: "General Inc" }, { ticker: "GM", name: "General Corp" }];
    upstream(market(rows, ["GE", "GM"]));
    expect((await call("get_stock_price", { ticker: "General" })).text).toMatch(/^NOT ANSWERED/);
    for (const { ticker } of rows) expect((await call("get_stock_price", { ticker })).isError).toBe(false);
  });

  it("an ETF without a company row wins over a company of that name while it trades; else the name is meant", async () => {
    const rows = [{ ticker: "CPA", name: "Copa Holdings" }, { ticker: "COPX", name: "COPA INC" }];
    upstream(market(rows, ["COPA", "COPX"]));
    expect((await call("get_stock_price", { ticker: "COPA" })).text).toContain('**Security:** COPA -- company name not on file at meigu.io; check that this symbol is the security you mean. **Check:** COPA INC has the symbol COPX');
    upstream(market(rows, ["COPX"]));
    expect((await call("get_stock_price", { ticker: "COPA" })).text).toContain('**Security:** COPX -- COPA INC (asked as "COPA")');
  });

  it("a symbol the search calls another one's former symbol is answered while it trades", async () => {
    upstream(market([{ ticker: "FITB", name: "FIFTH THIRD BANCORP", former_ticker: "FITBI" }, { ticker: "FITBI", name: "FIFTH THIRD BANCORP" }], ["FITBI"]));
    const r = await call("get_stock_price", { ticker: "FITBI" });
    expect(r.text).toContain("**Security:** FITBI -- FIFTH THIRD BANCORP. **Check:** FIFTH THIRD BANCORP is listed under FITB too");
  });

  it.each(["TEAM", "ICON", "Apple Computer"])("the symbol lookup is down: %s is not answered with the company left over", async (ticker) => {
    holdSiteNames({ ...SAVED_NAMES, tickers: [{ t: "TISI", name: "Team", issuer: "Team" }, { t: "ICLR", name: "Icon", issuer: "Icon" }] });
    upstream(() => { throw new KoApiError("down", 503, null, null); });
    for (const tool of STOCK_TOOLS) {
      const r = await call(tool, { ticker });
      expect(r.isError, tool).toBe(true);
      expect(r.text, tool).toContain("could not be looked up just now");
      expect(r.text, tool).not.toMatch(/TISI|ICLR/);
    }
  });

  it("the price check is down: a name in capitals is not settled either; the caller's own limit keeps its message", async () => {
    const failing = (status: number) => upstream((p) => { if (p === "/api/v1/search") return { stocks: [{ ticker: "COPX", name: "COPA INC" }] }; throw new KoApiError("limit reached", status, null, null); });
    failing(503);
    expect((await call("get_stock_price", { ticker: "COPA" })).text).toContain("could not be looked up just now");
    failing(429);
    expect((await call("get_stock_price", { ticker: "COPA" })).text).toContain("limit reached");
  });

  it("the site's list is down: a company name gets its candidate, a symbol is answered", async () => {
    holdSiteNames(null);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    try {
      upstream(market([{ ticker: "SNOW", name: "Snowflake Inc." }], ["SNOW"]));
      const r = await call("get_stock_price", { ticker: "Snowflake" });
      expect(r.text).toMatch(/^NOT ANSWERED/);
      expect(r.text).toContain("| **SNOW** | Snowflake Inc. | has this name; not every list could be checked just now |");
      expect((await call("get_stock_price", { ticker: "SNOW" })).isError).toBe(false);
      expect((await call("get_stock_price", { ticker: "英伟达" })).text).toContain("could not be looked up just now");
    } finally { vi.unstubAllGlobals(); }
  });

  it("F is looked up in the stock list (the search answers nothing below two letters), BRKA under its hyphen", async () => {
    upstream((p) => (p === "/api/v1/stocks" ? [{ ticker: "F", company_name: "Ford Motor Co" }, { ticker: "FCX", company_name: "Freeport" }] : p === "/api/v1/search" ? { stocks: [{ ticker: "BRK-A", name: "BERKSHIRE HATHAWAY INC" }] } : PRICE));
    expect((await call("get_stock_price", { ticker: "F" })).text).toContain("**Security:** F -- Ford Motor Co");
    holdSiteNames({ ...SAVED_NAMES, tickers: [] });
    mock.mockClear();
    expect((await call("get_stock_price", { ticker: "BRKA" })).text).toContain("**Security:** BRK-A -- BERKSHIRE HATHAWAY INC");
    expect(mock.mock.calls[0][2]).toMatchObject({ q: "BRK-A" });
  });

  it.each([["$NVDA", "NVDA"], ["ＮＶＤＡ", "NVDA"], ["NASDAQ:NVDA", "NVDA"], ["NYSE: nvda", "NVDA"], ["brk b", "BRK-B"], ["英伟达公司", "NVDA"]])("%s is %s", async (ticker, want) => {
    upstream(market([], ["NVDA", "BRK.B"]));
    expect((await call("get_stock_price", { ticker })).text).toContain(`**Security:** ${want} -- `);
  });

  it("a symbol with no company on file is answered and says so; a full company name resolves", async () => {
    upstream(stocks([]));
    expect((await call("get_stock_price", { ticker: "FB" })).text).toContain("company name not on file at meigu.io");
    upstream(stocks([{ ticker: "BF-B", name: "" }]));
    expect((await call("get_stock_price", { ticker: "BF.B" })).text).toContain("**Security:** BF-B -- company name not on file at meigu.io");
    upstream(market([{ ticker: "SNOW", name: "Snowflake Inc." }], ["SNOW"]));
    expect((await call("get_stock_price", { ticker: "Snowflake" })).text).toContain("**Security:** SNOW -- Snowflake Inc.");
  });
});

describe("who else it could be, and how old it is", () => {
  it("a symbol that belonged to another company before is answered, with that company named", async () => {
    upstream(stocks([{ ticker: "FB", name: "ProShares S&P 500 Dynamic Buffer ETF" }, { ticker: "META", name: "Meta Platforms", former_ticker: "FB" }]));
    const r = await call("get_stock_price", { ticker: "FB" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("**Check:** Meta Platforms (now META) used this symbol before");
  });

  it("a short word with no such symbol on file names the company that has it", async () => {
    upstream(stocks([{ ticker: "INTC", name: "Intel Corp" }]));
    expect((await call("get_stock_price", { ticker: "Intl" })).text).not.toContain("**Check:**");
    upstream(stocks([{ ticker: "PFE", name: "Dow Inc Holdings" }]));
    expect((await call("get_stock_price", { ticker: "DOWX" })).text).not.toContain("**Check:**");
    upstream(stocks([{ ticker: "ZD", name: "Ziff Davis Media" }]));
    expect((await call("get_stock_price", { ticker: "Ziff" })).text).toContain("**Check:** Ziff Davis Media is ZD");
  });

  it("holders from a quarter long past are called old", async () => {
    const row = { cik: "1", institution_name: "A", ticker: "OLD", quarter_date: "2024-03-31", holding_value: "1", shares_held: "1", portfolio_weight_pct: 1 };
    upstream((p) => (p === "/api/v1/search" ? { stocks: [{ ticker: "OLD", name: "Old Co" }] } : { data: { data: [row], totalCount: 1, quarterDate: "2024-03-31" }, meta: {} }));
    expect((await call("get_stock_holders", { ticker: "OLD" })).text).toContain("**Not current:** the newest 13F quarter on file for this symbol is 2024-03-31");
  });

  it("'not found' for a named filer says who that is", async () => {
    upstream(() => { throw new KoApiError("No spot crypto-ETF exposure for this institution", 404, null, null); });
    const r = await call("get_crypto_holder", { institution: "李录" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Himalaya Capital -- Li Lu (李录) -- CIK 1709323");
  });
});

const DAY = (person_name: string, person_cik: string) => ({ ticker: "AAPL", company_name: "Apple", person_name, person_cik, trade_date: "2026-12-01", total_transactions: "1" });

describe("insiders", () => {
  it("'Tim Cook' finds nobody as filed: the close name is offered, not 'none' and not Shane Cooke", async () => {
    upstream((_p, q) => ({ data: q.search === "cook" ? [DAY("Cooke Shane", "1"), DAY("COOK RICHARD D", "2"), DAY("COOK TIMOTHY D", "1214156")] : [], meta: {} }));
    const r = await call("list_insider_traders", { search: "Tim Cook" });
    expect(r.sc).toMatchObject({ rows: [], candidates: [{ name: "COOK TIMOTHY D", person_cik: "1214156", tickers: ["AAPL"] }] });
    expect(r.sc.candidates).toHaveLength(1);
    expect(r.text).toContain("confirm with the user that this is the person meant");
    expect(r.text).toContain("not a statement that the person made none");
  });

  it("the rows say who is a director or a 10% owner, whatever the title; unknown stays null", async () => {
    upstream(() => ({ data: [{ ...DAY("HUANG JEN HSUN", "1"), officer_title: "President and CEO", is_director: 1, is_ten_percent_owner: 0 }, DAY("COOK TIMOTHY D", "2")], meta: {} }));
    const r = await call("list_insider_traders", {});
    expect(r.sc.rows[0]).toMatchObject({ officer_title: "President and CEO", is_director: true, is_ten_percent_owner: false });
    expect(r.sc.rows[1]).toMatchObject({ is_director: null, is_ten_percent_owner: null });
  });

  it("names that only contain the letters are pointed out", async () => {
    upstream(() => ({ data: [DAY("Cooke Shane", "1"), DAY("COOK TIMOTHY D", "2")], meta: {} }));
    expect((await call("list_insider_traders", { search: "Cook" })).text).toContain('"Cook" is only part of a longer word in these names, so they are other people: Cooke Shane.');
  });

  it("executive_cik takes a number", async () => {
    const r = await call("get_insider_trades", { ticker: "AAPL", executive_cik: "Tim Cook" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("must be a number");
  });
});

describe("search", () => {
  const empty = { institutions: [], stocks: [], insiders: [], congress: [] };
  it.each([
    ["李录", { kind: "investor", id: "1709323" }],
    ["佩洛西", { kind: "congress_member", id: "nancy-pelosi" }],
    ["英伟达", { kind: "stock", id: "NVDA" }],
  ])("%s is found though the API's search knows no Chinese", async (query, hit) => {
    upstream(() => empty);
    const r = await call("search", { query });
    expect(r.sc.exact_matches).toEqual([expect.objectContaining(hit)]);
    expect(r.text).toContain("### Exact matches");
  });

  it("the rest is labelled as similarity matches", async () => {
    upstream(() => ({ ...empty, institutions: [{ cik: "1505817", name: "Fiera Capital Corp", matched_person: { name: "Lucas Emilio Pontillo", role: "CFO" } }] }));
    const r = await call("search", { query: "Lu Emilio" });
    expect(r.sc.exact_matches).toEqual([]);
    expect(r.text).toContain("similarity matches");
  });
});

describe("person-match", () => {
  it.each([
    ["Tuberville, Tommy", "Tommy Tuberville", true], ["Daniel Crenshaw", "dan-crenshaw", true], ["Michael T. McCaul", "mccaul", true],
    ["Van Hollen, Chris", "Chris Van Hollen", true], ["Rick Scott, Jr.", "Rick Scott", true],
    ["Nancy Pelosi", "nancy", false], ["Sam T. Liccardo", "Li", false], ["Rick Scott", "Tim Scott", false],
  ])("%s / %s: %s", (filed, typed, want) => expect(isPerson(filed, typed)).toBe(want));
  it("whole words only", () => {
    expect(hasWholeWords("Cooke Shane", "Cook")).toBe(false);
    expect(hasWholeWords("COOK TIMOTHY D", "cook timothy")).toBe(true);
  });
});
