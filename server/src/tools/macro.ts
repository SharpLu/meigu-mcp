import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { resolveSecurity, securityLine } from "../security.js";
import { koFetch, asEnvelope, type KoConfig } from "../ko-fetch.js";
import { pagingOf, pagingLines, noRows, windowLine, planLimitOf, dec, fmtIntExact } from "../paging.js";
import { FTD_OUTPUT } from "../output-schemas.js";
import { str } from "../paging.js";

// get_ftd_data is what is left here. get_treasury_yields, get_fed_rates, get_economic_indicators and get_financial_stress
// (and sec_get_filing_document, filings.ts) were listed from the start and answered every caller with "not open": removed
// 2027-01-01. Open the route for everybody first, then bring the tool back from git history.
//
// Paging of a `days` window (internal#126): /sec/ftd reads `page` + `per_page` and caps a page at its own 50 rows when
// neither is sent. This tool sent neither, so `days: 1825` showed 50 rows of a 1,025-row answer as if they were all.
// `limit` is what the caller asks for, `per_page` what the API reads (at most 500); a full page names the next one.
const PAGE_SCHEMA = {
  page: z.number().int().min(1).optional().default(1).describe("Page number (default 1)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .default(100)
    .describe(
      "Rows per page, 1-500 (default 100). A long `days` window can hold more rows than one page; " +
      "the answer says when the page is full and names the next one."
    ),
};

/**
 * Disclosure line for a full page, or null.
 *
 * Deliberately claims only what this Worker can actually know. The honest
 * "showing N of M" needs `meta.total_count`, and koFetch discards `meta` when it
 * unwraps ko-api's `{ data, meta }` envelope; ko-fetch.ts is being changed under
 * internal#127 in a separate PR, so this one does not touch it. A page that
 * came back exactly full is evidence of a boundary and nothing more -- which is
 * what this says. Upgrade to a true total when koFetch surfaces meta.
 */
function pageNote(rows: number, limit: number, page: number): string | null {
  if (rows !== limit) return null;
  return `\n*Full page of ${limit} rows — more may exist; use page=${page + 1}.*`;
}

export function registerMacroTools(server: McpServer, config: KoConfig) {
  // get_short_volume tool removed 2026-06-14: backing FINRA short-volume DAG was
  // retired and market.finra_short_volume dropped, so /api/v1/finra/short-volume
  // 404s. Tool removed rather than serve a dead endpoint. Restore both the DAG
  // and the endpoint if short-volume data is reinstated.


  // ---------------------------------------------------------------------------
  // Tool: get_ftd_data
  //
  // WHAT THE NUMBER IS (EVAL_CODEX_TECH #7). SEC's fails-to-deliver file
  // reports, per security and settlement date, the aggregate net BALANCE of
  // shares that have failed to deliver and are still outstanding -- not the
  // fails that arose that day. A balance carries over, so summing across dates
  // counts the same unsettled shares again and again. And a fail has many
  // causes (processing delays, long sales, options-market-maker activity); the
  // SEC says outright that FTDs are not necessarily the result of short selling.
  // The old description pointed a model at "naked short selling"; this one
  // states the measure and its limits.
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_ftd_data",
    "Get SEC fails-to-deliver (FTD) data for a stock. Each quantity is the aggregate net BALANCE of shares that had " +
      "failed to deliver and were still outstanding on that settlement date, as published by the SEC -- NOT the " +
      "number of new fails that day. Balances carry over between days, so never sum quantities across dates (that " +
      "counts the same unsettled shares repeatedly); compare levels or take the maximum instead. Fails arise from " +
      "many causes (operational and processing delays, long sales, market-maker activity), and FTD data on its own is " +
      "not evidence of naked short selling. Open data: the trailing 92 days. structuredContent " +
      "carries the exact share quantities.",
    {
      ticker: z.string().max(200).describe("Stock ticker symbol (e.g. 'GME', 'TSLA')"),
      days: z
        .number()
        .int()
        .min(1)
        .max(1825)
        .optional()
        .default(90)
        .describe("Days of settlement-date history (default 90; up to 92 are open)"),
      ...PAGE_SCHEMA,
    },
    async ({ ticker, days, page, limit }) => {
      const sec = await resolveSecurity(config, ticker);
      if (!sec.ok) return sec.refusal;
      const { security } = sec;
      // SEC's fails file spells a share class without a separator (BRKB).
      const t = security.bare;
      const env = asEnvelope<FtdRow[]>(
        await koFetch<unknown>(
          config,
          "/api/v1/sec/ftd",
          { ticker: t, days, page, per_page: limit },
          { envelope: true },
        ),
      );
      const rows = Array.isArray(env.data) ? env.data : [];
      const paging = pagingOf(env.meta, { page, limit, returned: rows.length });
      const structured = {
        ticker: t,
        company: security.company,
        measure: "outstanding_fail_balance" as const,
        rows: rows.map((r) => ({
          settlement_date: r.settlement_date || r.date || null,
          ticker: r.ticker || r.symbol || t,
          quantity: dec(r.quantity),
          price: dec(r.price),
        })),
        paging,
        plan_limit: planLimitOf(env.meta),
      };

      if (rows.length === 0) {
        return {
          content: [{ type: "text", text: [
            noRows(paging, `No fails-to-deliver row on file for ${t} in the last ${days} days. SEC publishes these weeks late and lists a symbol only on days with a balance: recent dates may not be out yet, and earlier dates were not searched.`),
            securityLine(security),
            windowLine(env.meta, false),
          ].filter(Boolean).join("\n") }],
          structuredContent: structured,
        };
      }

      const lines: string[] = [
        `## SEC Failures-to-Deliver — ${t}`,
        securityLine(security),
        "*Quantity = outstanding fail balance on that settlement date (not new fails that day); do not sum across dates.*",
      ];
      const w = windowLine(env.meta);
      if (w) lines.push(w);
      lines.push(
        "",
        "| Date | Ticker | Quantity | Price |",
        "|------|--------|---------|-------|",
      );

      for (const r of rows) {
        lines.push(
          `| ${r.settlement_date || r.date} | ${r.ticker || r.symbol || t} | ${fmtIntExact(r.quantity)} | $${r.price?.toFixed(2) ?? "N/A"} |`
        );
      }

      if (env.meta.softwall || env.meta.total_count !== undefined) {
        lines.push(...pagingLines(paging));
      } else {
        const more = pageNote(rows.length, limit, page);
        if (more) lines.push(more);
      }

      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: structured };
    },
    { outputSchema: FTD_OUTPUT },
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface FtdRow {
  settlement_date: string;
  date?: string;
  ticker?: string;
  symbol?: string;
  quantity: number | null;
  price: number | null;
}
