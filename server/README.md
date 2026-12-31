# meigu.io Financial Data — MCP Server

**Real SEC, 13F, insider, congress & macro data your AI agent can cite.**
One command to plug clean, citable US financial data into Claude, Cursor, or ChatGPT.

```bash
claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp
```

No install, no API key to get started — it's a hosted remote MCP server (Streamable HTTP). Existing `ko_live_...` API keys keep working.

---

## Why meigu.io

Most "financial data" tools hand an LLM a blob of numbers with no provenance. meigu.io is built for agents: every answer traces back to the original SEC filing, so your agent can **cite its source**. Model-agnostic — works with any MCP client.

- **88M+ institutional holdings rows**, 13F data 2013 → today
- **Insider trades** (Form 4), **congressional trades**, **spot Bitcoin-ETF ownership**
- **Company financials** (incl. cash, capex, free cash flow, buybacks, dividends), **macro series** (Treasury, Fed, BLS, OFR; not open at present)
- **EDGAR source documents** — list the filings and files an answer came from (the documents themselves are not open at present)

## Example prompts

Once connected, just ask your assistant:

1. *"What did members of Congress trade last week?"*
2. *"Show me the biggest changes in Berkshire Hathaway's latest 13F."*
3. *"Which institutions hold the most spot Bitcoin ETF exposure?"*
4. *"List recent insider buying at NVDA and who the buyers were."*
5. *"Get Apple's quarterly revenue and net income for the latest quarter."*
6. *"MSFT buybacks last quarter"* -- `get_stock_financials` returns cash, capex, free cash flow
   (operating cash flow - capex), buybacks (`stock_repurchase`), dividends and total assets/liabilities.
   Only the latest quarter is open; earlier quarters are not at present.

> Live sample: institutions currently hold **$28B+** in US spot Bitcoin ETFs — BlackRock's IBIT alone is held by 1,400+ filers.

## Tools (32)

**Institutions / 13F** — `get_institution_holdings`, `list_institutions`, `get_stock_holders`, `get_stock_activity`
**Stocks** — `get_stock_profile`, `get_stock_price`, `get_stock_financials`, `search`
**Insiders** — `get_insider_trades`, `list_insider_traders`, `get_form144_notices`
**Congress** — `get_congress_trades`, `get_congress_member`
**Government contracts** — `get_gov_contracts`, `search_gov_contracts`
**Crypto** — `get_crypto_exposure`, `get_crypto_holders`, `get_crypto_holder`
**Macro** — `get_treasury_yields`, `get_fed_rates`, `get_economic_indicators`, `get_financial_stress`
**Short data** — `get_ftd_data`
**SEC filings (EDGAR)** — `sec_list_filings`, `sec_get_filing_index`, `sec_get_filing_document`
**Europe (SE, NL, DK, UK)** — `get_eu_markets`, `get_eu_insider_dealings`, `get_eu_major_holdings`, `get_eu_short_positions`, `get_eu_annual_reports`, `get_eu_issuer`

### Output contract

- Every tool advertises `annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true }`.
- All 32 tools declare an `outputSchema` and return `structuredContent` next to the Markdown on every
  successful answer (empty ones included): exact integers / decimal strings (the Markdown rounds `57,727` to nothing, the
  structured twin never rounds), the grain of every row, paging, and the access limits applied.
- Grain is always stated: insider rows are per insider per day (code P/S -- open market or private -- split from all
  other dispositions, partial dollar totals flagged) or, with `executive_cik`, per Form 4 line; holdings state entity grain (filer vs manager
  family, requested vs answered CIK), security grain (share classes merged vs one security) and snapshot
  vs history (a family + ticker answer is one row per quarter, labelled as history).
- European markets: a pending (not yet activated) or not-offered dataset, or an uncovered market, is a normal
  answer naming the state with `rows: null` -- not an error, not an outage, not "no rows". Every EU row carries its
  source credit (`source.attribution`); UK rows credit the filer and the National Storage Mechanism and have no record link.
- An access limit is an `isError` result that says so -- never "no data". Keyless answers never advertise
  a `page=2` they cannot open.

## Connect

| Client | How |
|--------|-----|
| **Claude Code** | `claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp` |
| **Claude Desktop / others** | Add a remote MCP server pointing at `https://mcp.meigu.io/mcp` (Streamable HTTP) |
| **Cursor** | Add an MCP server with URL `https://mcp.meigu.io/mcp` |

## Access

meigu.io is free: nothing is for sale, and there is no plan to buy. This is what the API and the MCP server serve today:

| | Without a key | With a key you already have |
|---|---|---|
| Requests | 1,000 an hour per network address (REST); over MCP, callers whose AI service shares an address share it | 200 a day |
| Rows in one answer | 25 on most lists, first page only | up to 500, with further pages |
| 13F holdings, holders, crypto-ETF exposure | the latest settled quarter, and a newer one while it is being filed | the same |
| Insider trades, Form 144, government contracts, fails-to-deliver | the trailing 92 days | the same |
| Congress trades | every trade on file, no date limit; 25 rows a request, first page only | the same trades, up to 500 rows a request, with further pages |
| List of a company's SEC filings and their files | no date limit of ours: SEC's own recent list (the latest 1,000 or so, or the last year if that is more), which can reach back years; 200 a request | the same |
| Daily prices | the trailing 365 days | the same |
| Financial statements | the latest quarter | the same |
| Earlier history of the dated rows above, annual statements, the filing documents themselves, Treasury / Fed / CPI / stress series | not open at present | the same |

A request outside this returns an error with the code `PLAN_REQUIRED` or `SIGNIN_REQUIRED`: the data is withheld, not missing.
Signing up on meigu.io is free, but the site has no page that creates an API key yet, so an account does not change this table.
A key's count resets at 00:00 UTC; MCP and REST share it.

## Links

- Website: https://meigu.io
- Tool and REST reference: [llms.txt](../llms.txt)
- MCP endpoint: https://mcp.meigu.io/mcp

Data sourced from SEC EDGAR, US Treasury, Federal Reserve, BLS, and OFR.

### Government contracts

`get_gov_contracts` returns issuer-level U.S. federal prime-contract obligations since FY2015.
Use `include=actions` for action rows or `award_id` for one award's attributed actions.
`search_gov_contracts` searches actions across companies or ranks companies with `view=companies`.
Amounts remain exact decimal strings. Gross is positive obligations; deobligations are negative; net is their sum.
The trailing 92 days are open; earlier history is not open at present.
Choose one window: `period`, `fiscal_year`, or `from`/`to`.
Automatic exact matches cover companies listed today, plus reviewed links with recorded evidence.
No linked actions does not prove no contracts. Recent months are provisional; Defense reports about 90 days late.
