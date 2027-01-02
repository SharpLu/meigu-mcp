<div align="center">

# meigu.io — Wall Street data feed for AI agents

**One command connects Claude, Cursor, Windsurf, Zed, Codex, and any MCP client
to 100M+ source-traced SEC records. Every answer traces to a real filing.**

[![CI](https://github.com/SharpLu/meigu-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/SharpLu/meigu-mcp/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/ko-edgar)](https://pypi.org/project/ko-edgar/)
[![npm](https://img.shields.io/npm/v/%40ko-io%2Fsdk)](https://www.npmjs.com/package/@ko-io/sdk)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Website](https://meigu.io) · [MCP setup](#connect-your-client) · [Tool and REST reference](llms.txt) · [Data notes (Chinese)](https://meigu.io/methodology/)

<img src="assets/demo.svg" alt="Claude querying NVDA institutional holders through the meigu.io MCP server" width="760"/>

</div>

## 30-second start

**In an AI agent (MCP)** — with your free key from https://meigu.io/en/ai/mcp/ :

```bash
claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp --header "Authorization: Bearer YOUR_KEY"
```

Then ask: *"who is buying NVDA?"*, *"what did Congress trade last month?"*,
*"which institutions hold spot BTC ETFs?"* — the agent calls real tools and
cites real filings.

**Over REST** — keyless demo mode:

```bash
curl "https://api.meigu.io/api/v1/institutions?search=berkshire&demo=true"
```

**In Python**:

```bash
pip install ko-edgar
```

```python
from ko_edgar import KoClient

# demo mode; add api_key="ko_live_..." if you have a key
ko = KoClient(base_url="https://api.meigu.io")
for h in ko.stocks.holders("NVDA"):
    print(h["name"], h["holding_value"], h["action"])
```

**In TypeScript**:

```bash
npm install @ko-io/sdk
```

```ts
import { KoClient } from "@ko-io/sdk";

// demo mode; add apiKey: "ko_live_..." if you have a key
const ko = new KoClient({ baseUrl: "https://api.meigu.io" });
const { rows } = await ko.congress.trades({ sort: "recent" });
```

Demo mode (REST and the SDKs) needs no account. Always pass
`https://api.meigu.io` to the SDKs as above (or set `KO_API_URL` to it): the address built
into the published packages is closed, and a client left on it only gets errors.

## What's in this repo

Browse the [documentation index](docs/README.md) for setup guides, package docs, and contributor workflows.

| Directory | What it is |
|-----------|------------|
| [`server/`](server) | **The hosted MCP server** (mcp.meigu.io) — Cloudflare Worker, 27 tools, deployed from this repo |
| [`docs/clients/`](docs/clients) | Verified setup guides for every MCP client |
| [`python/`](python) | `ko-edgar` — official Python SDK (sync + async, typed) |
| [`typescript/sdk/`](typescript/sdk) | `@ko-io/sdk` — official TypeScript SDK (Node 18+, browsers, edge) |
| [`typescript/mcp-proxy/`](typescript/mcp-proxy) | `@ko-io/mcp-sec-data` — stdio bridge; prefer the HTTP endpoint (see the note below) |
| [`cookbook/`](cookbook) | 10 runnable answers to real investing questions |
| [`llms.txt`](llms.txt) | Machine-readable map of every tool and endpoint |

The MCP server in [`server/`](server) is the exact code running at
`https://mcp.meigu.io/mcp` — every push to `main` that touches `server/` deploys
it. You can also self-host it on your own Cloudflare account (`cd server`,
drop the `routes` block in `wrangler.toml` — it is pinned to our own zones —
then `npx wrangler deploy`); it proxies to `api.meigu.io` with your API key, so
your quota follows you. The data pipelines behind the API run as a
managed service (ClickHouse in three regions: Europe, Asia and North America; 29 pipelines
refreshing on each source's publication schedule).

> **Renamed in December 2026**: the MCP server is now called `meigu-data` (it was
> `ko-sec-data`). The name is only a label in your own config, so an old entry may
> keep it, but **since January 2027 an entry without a key connects and then has every
> question refused**: put your key into it, or remove it and add it again. The
> `x-ko-api-key` header is still accepted next to `x-meigu-api-key`. The packages keep their names: `ko-edgar` on PyPI,
> `@ko-io/sdk` and `@ko-io/mcp-sec-data` on npm.
>
> **stdio bridge**: the published `@ko-io/mcp-sec-data` 0.1.0 points at a host that no
> longer exists and exits at startup. Connect to `https://mcp.meigu.io/mcp` directly. If
> your client can only start a local process, set `KO_MCP_URL=https://mcp.meigu.io/mcp`
> in its environment.

## Connect your client

| Client | Guide | One-liner |
|--------|-------|-----------|
| Claude Code | [guide](docs/clients/claude-code.md) | `claude mcp add meigu-data --transport http https://mcp.meigu.io/mcp --header "Authorization: Bearer YOUR_KEY"` |
| Claude Desktop | [guide](docs/clients/claude-desktop.md) | remote HTTP config |
| Cursor | [guide](docs/clients/cursor.md) | `~/.cursor/mcp.json` |
| Windsurf | [guide](docs/clients/windsurf.md) | Cascade → MCP |
| Zed | [guide](docs/clients/zed.md) | `context_servers` in settings |
| OpenAI Codex | [guide](docs/clients/codex.md) | `codex mcp add meigu-data --url https://mcp.meigu.io/mcp --bearer-token-env-var MEIGU_API_KEY` |
| ChatGPT / Gemini / Grok | [guide](docs/clients/chatgpt-gemini-grok.md) | REST API / Custom GPT Actions |

The key goes in a header: `Authorization: Bearer YOUR_KEY`. Each guide shows where. Keep it out of the
server URL: addresses end up in logs, histories and screenshots. ChatGPT's own MCP setup has no field for a key,
so it cannot be connected for now.

## The data

| Dataset | Coverage | Open now (see [Access](#access)) |
|---------|----------|-----------|
| 13F institutional holdings | 88M+ rows, 2013 → today, family-consolidated | latest quarter |
| Insider trades (Forms 3/4/5) | 11M+ transactions, open-market classified | trailing 92 days |
| Congress trading | STOCK Act disclosures, both chambers | every trade on file; without a key 25 rows a request, first page only |
| Crypto ETF exposure | Institutional spot-BTC-ETF holdings from 13F | latest quarter |
| Form 144 | Planned insider sales (forward-looking) | trailing 92 days |
| Fails-to-deliver + Reg SHO | Short-side stress footprints | trailing 92 days |
| Stock prices & financials | Daily OHLCV + XBRL-derived 10-K/10-Q statements incl. cash, capex, free cash flow, buybacks, dividends | prices: trailing 365 days · statements: latest quarter |
| SEC filings gateway | Any filing document, signed shareable links | list (each filer's recent filings: the latest 1,000 or so, or the last year if that is more) and index; not the documents |
| European disclosures (SE, NL, DK, UK) | Insider dealings (PDMR), major holdings, net short positions (not UK), annual reports; per-row source credit. Live: all four since 2026-10-17 (UK has no short positions) -- `get_eu_markets` shows what is live | trailing window |

All data is source-traced through the pipeline, and the filings gateway can
pull the underlying SEC documents — so your agent cites real filings instead
of inventing numbers.

## The 27 MCP tools

**Institutions**: `get_institution_holdings` · `list_institutions` ·
**Stocks**: `get_stock_profile` · `get_stock_holders` · `get_stock_activity` ·
`get_stock_price` · `get_stock_financials` ·
**Insiders**: `get_insider_trades` · `list_insider_traders` ·
**Congress**: `get_congress_trades` · `get_congress_member` ·
**Government contracts**: `get_gov_contracts` · `search_gov_contracts` ·
**Crypto**: `get_crypto_exposure` · `get_crypto_holders` · `get_crypto_holder` ·
**Filings**: `sec_list_filings` · `sec_get_filing_index` ·
**Short data**: `get_ftd_data` ·
**Search**: `search` · **Form 144**: `get_form144_notices` ·
**Europe**: `get_eu_markets` · `get_eu_insider_dealings` · `get_eu_major_holdings` ·
`get_eu_short_positions` · `get_eu_annual_reports` · `get_eu_issuer`

Full parameter reference: [llms.txt](llms.txt)

### Company financials

`get_stock_financials` returns 10-K/10-Q statement values: revenue, net income, EPS, margins, operating cash flow,
`cash_and_equivalents`, `total_assets`, `total_liabilities`, `capex`, `free_cash_flow`, `stock_repurchase` (buybacks),
`dividends_paid`, `investing_cashflow`, `financing_cashflow` and debt.
Capex, buybacks and dividends are each normally a positive cash payment (USD); negative values are passed through as filed or derived; a negative `capex` makes `free_cash_flow` null.
`free_cash_flow` = `operating_cashflow` - `capex` only when both are reported and `capex` >= 0; otherwise null (a missing value is never read as 0).
`cash_and_equivalents` excludes short-term investments; `long_term_debt` is us-gaap `LongTermDebt`, which includes the current portion.
Example: *"MSFT buybacks last quarter"* -> `get_stock_financials(ticker="MSFT", period_type="quarterly")`.
Only the latest quarter is open; earlier quarters and annual statements are not at present.

### Government contracts

`get_gov_contracts` returns issuer-level U.S. federal prime-contract obligations since FY2015.
Use `include=actions` for action rows or `award_id` for one award's attributed actions.
`search_gov_contracts` searches actions across companies or ranks companies with `view=companies`.
Amounts remain exact decimal strings. Gross is positive obligations; deobligations are negative; net is their sum.
The trailing 92 days are open; earlier history is not open at present.
Choose one window: `period`, `fiscal_year`, or `from`/`to`.
Automatic exact matches cover companies listed today, plus reviewed links with recorded evidence.
No linked actions does not prove no contracts. Recent months are provisional; Defense reports about 90 days late.

## Why not scrape EDGAR directly?

Excellent open-source tools exist for pulling raw filings from SEC EDGAR
(e.g. [sec-edgar-mcp](https://github.com/stefanoamorelli/sec-edgar-mcp) — if
you need one company's raw documents in a local process, it's a fine choice).
meigu.io solves a different problem — the questions raw EDGAR can't answer:

| | Raw EDGAR access | meigu.io |
|---|---|---|
| "Get AAPL's latest 10-K" | ✅ | ✅ (filings gateway) |
| "Who is buying NVDA across *all* institutions?" | ❌ needs every 13F parsed | ✅ 122ms |
| "What did Berkshire change last quarter?" | ❌ parse and compare two filings | ✅ precomputed |
| "Vanguard's 7 filing entities as one manager" | ❌ | ✅ family consolidation |
| Congress trades, FTD, crypto exposure | ❌ not in EDGAR | ✅ |
| Works in web-based AI (claude.ai, ChatGPT) | ❌ local process | ✅ hosted MCP |
| Setup | Python env + install | one command, zero install |

## Access

meigu.io is free: nothing is for sale, and there is no plan to buy.

**The MCP server needs a key.** Register free and copy one at https://meigu.io/ai/mcp/ (English: https://meigu.io/en/ai/mcp/).
Without it a client still connects and lists the tools; every call answers with that address and looks nothing up.

| | REST without a key | With a free key (MCP and REST) |
|---|---|---|
| Requests | 1,000 an hour per network address | 200 a day for the account; the count starts again at 00:00 UTC |
| Rows in one answer | 25 on most lists, first page only | up to 500, with further pages |
| 13F holdings, holders, crypto-ETF exposure | the latest settled quarter, and a newer one while it is being filed | the same |
| Insider trades, Form 144, government contracts, fails-to-deliver | the trailing 92 days | the same |
| Congress trades | every trade on file, no date limit; 25 rows a request, first page only | the same trades, up to 500 rows a request, with further pages |
| List of a company's SEC filings and their files | no date limit of ours: SEC's own recent list (the latest 1,000 or so, or the last year if that is more), which can reach back years; 200 a request | the same |
| Daily prices | the trailing 365 days | the same |
| Financial statements | the latest quarter | the same |
| Earlier history of the dated rows above, annual statements, the filing documents themselves, Treasury / Fed / CPI / stress series | not open at present | the same |

A request outside this returns an error with the code `PLAN_REQUIRED` or `SIGNIN_REQUIRED`: the data is withheld, not missing.

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](docs/CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md).

MIT — see [LICENSE](LICENSE).
