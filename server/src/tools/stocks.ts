import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { koFetch, asEnvelope, KoApiError, type KoConfig, type KoEnvelope, type KoMeta } from "../ko-fetch.js";
import { fmtMoney, fmtShares, fmtPct, fmtPct2, truncate, num } from "../format.js";
import { pagingOf, pagingLines, noRows, windowLine, planLimitOf, dec, int, str, fmtIntExact } from "../paging.js";
import { resolveSecurity, securityLine } from "../security.js";
import { oldStockQuarterLine } from "../resolve.js";
import { holderExits, exitsText, EXIT_MEANS } from "../exits.js";
import { STOCK_HOLDERS_OUTPUT, STOCK_ACTIVITY_OUTPUT, STOCK_PROFILE_OUTPUT, STOCK_PRICE_OUTPUT } from "../output-schemas.js";

/** Pro default for get_stock_activity when the caller did not choose. */
const DEFAULT_ACTIVITY_QUARTERS = 8;

/**
 * Option legs of a 13F position (SPEC C1 fields: equity_shares / call_shares /
 * put_shares / has_option_legs). ko-api is adding them to every holder row; the
 * holders route already sends call_shares / put_shares on some rows. Absent =
 * unknown (null), never "no options".
 */
interface LegFields {
  equity_shares?: number | string | null;
  call_shares?: number | string | null;
  put_shares?: number | string | null;
  has_option_legs?: number | boolean | null;
  is_option?: number | boolean | null;
}

function optionFlag(h: LegFields): boolean | null {
  if (h.has_option_legs !== undefined && h.has_option_legs !== null) return Boolean(num(h.has_option_legs));
  if (h.call_shares !== undefined || h.put_shares !== undefined) return num(h.call_shares) + num(h.put_shares) > 0;
  if (h.is_option !== undefined && h.is_option !== null) return Boolean(num(h.is_option));
  return null;
}

/** A `family {slug,name,canonical_cik}` object from meigu.io (SPEC C2), or null. */
function familyRef(v: unknown): { slug: string | null; name: string | null; canonical_cik: string | null } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const f = v as Record<string, unknown>;
  return { slug: str(f.slug), name: str(f.name), canonical_cik: str(f.canonical_cik) };
}

function hasOptionLegs(h: LegFields): boolean {
  return optionFlag(h) === true;
}

/** "Name: 6,426,000 common + 43,119,100 via calls + 27,144,600 via puts (options at underlying value)". */
function legNote(name: string, h: LegFields): string {
  const parts: string[] = [];
  if (dec(h.equity_shares) !== null) parts.push(`${fmtIntExact(h.equity_shares)} common`);
  if (num(h.call_shares)) parts.push(`${fmtIntExact(h.call_shares)} via calls`);
  if (num(h.put_shares)) parts.push(`${fmtIntExact(h.put_shares)} via puts`);
  const legs = parts.length ? parts.join(" + ") : "includes option legs (breakdown not reported)";
  return `(opt) ${name}: ${legs}; 13F reports option lines at the underlying's value.`;
}

export function registerStockTools(server: McpServer, config: KoConfig) {
  // ---------------------------------------------------------------------------
  // Tool: get_stock_profile
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_stock_profile",
    "Get a company's profile — sector, market cap, price, P/E ratio, 52-week range, beta, dividend yield, and other key financials.",
    {
      ticker: z.string().max(200).describe("Stock ticker symbol (e.g. 'AAPL', 'NVDA', 'MSFT')"),
    },
    async ({ ticker }) => {
      const sec = await resolveSecurity(config, ticker);
      if (!sec.ok) return sec.refusal;
      const { security } = sec;
      const data = await koFetch<StockProfileResponse>(
        config,
        `/api/v1/stocks/${encodeURIComponent(security.ticker)}`
      );

      const s = data.stock;
      // ko-api sends the as-of date as a SIBLING of `stock` (data.price_date);
      // an older shape nested it inside `stock`. Read the sibling first.
      const priceDate = str((data as { price_date?: unknown }).price_date) ?? str((s as { price_date?: unknown }).price_date);

      const lines: string[] = [
        `## ${s.ticker}`,
        securityLine(security),
        "",
        `| Metric | Value |`,
        `|--------|-------|`,
        `| **Sector** | ${s.sector || "N/A"} |`,
        `| **Industry** | ${s.industry || "N/A"} |`,
        `| **Market Cap** | ${fmtMoney(s.market_cap)} |`,
        `| **Price** | $${s.current_price?.toFixed(2) ?? "N/A"}${priceDate ? ` (as of ${priceDate}, Yahoo Finance)` : ""} |`,
        `| **Previous Close** | $${s.previous_close?.toFixed(2) ?? "N/A"} |`,
        `| **52W High** | $${s.fifty_two_week_high?.toFixed(2) ?? "N/A"} |`,
        `| **52W Low** | $${s.fifty_two_week_low?.toFixed(2) ?? "N/A"} |`,
        `| **P/E** | ${s.pe_ratio?.toFixed(2) ?? "N/A"} |`,
        `| **EPS** | $${s.eps?.toFixed(2) ?? "N/A"} |`,
        `| **Beta** | ${s.beta?.toFixed(2) ?? "N/A"} |`,
        `| **Dividend Yield** | ${s.dividend_yield ? s.dividend_yield.toFixed(2) + "%" : "N/A"} |`,
        `| **Profit Margins** | ${s.profit_margins ? (s.profit_margins * 100).toFixed(2) + "%" : "N/A"} |`,
        `| **Avg Volume** | ${fmtShares(s.avg_volume)} |`,
      ];

      if (data.top_holders?.length) {
        lines.push("", "### Top Institutional Holders\n");
        lines.push("| Institution | Shares | Value | Weight |");
        lines.push("|------------|--------|-------|--------|");
        const legNotes: string[] = [];
        for (const h of (truncate(data.top_holders, 10) as TopHolder[])) {
          const opt = hasOptionLegs(h) ? " (opt)" : "";
          if (hasOptionLegs(h)) legNotes.push(legNote(h.name, h));
          lines.push(
            `| **${h.name}**${opt} | ${fmtShares(h.shares_held)} | ${fmtMoney(h.holding_value)} | ${fmtPct2(h.portfolio_weight_pct)}% |`
          );
        }
        if (legNotes.length) lines.push("", ...legNotes.map((n) => `*${n}*`));
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          ticker: s.ticker ?? security.ticker,
          company: security.company,
          stock: {
            sector: str(s.sector), industry: str(s.industry), market_cap: dec(s.market_cap), current_price: dec(s.current_price),
            price_date: priceDate, previous_close: dec(s.previous_close), fifty_two_week_high: dec(s.fifty_two_week_high),
            fifty_two_week_low: dec(s.fifty_two_week_low), pe_ratio: dec(s.pe_ratio), eps: dec(s.eps), beta: dec(s.beta),
            dividend_yield_pct: dec(s.dividend_yield), profit_margins: dec(s.profit_margins), avg_volume: dec(s.avg_volume),
          },
          position_basis: str((data as { position_basis?: unknown }).position_basis),
          top_holders: (Array.isArray(data.top_holders) ? (truncate(data.top_holders, 10) as TopHolder[]) : []).map((h) => ({
            cik: str((h as { cik?: unknown }).cik), name: str(h.name), shares_held: dec(h.shares_held), holding_value: dec(h.holding_value),
            portfolio_weight_pct: dec(h.portfolio_weight_pct), equity_shares: dec(h.equity_shares), call_shares: dec(h.call_shares),
            put_shares: dec(h.put_shares), has_option_legs: optionFlag(h),
          })),
        },
      };
    },
    { outputSchema: STOCK_PROFILE_OUTPUT },
  );

  // ---------------------------------------------------------------------------
  // Tool: get_stock_holders
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_stock_holders",
    "Get top institutional holders of a stock from SEC 13F filings. Shows which hedge funds, mutual funds, and pension funds own the most shares, with quarter-over-quarter changes, and separately the filers that sold out since their previous 13F (page 1).",
    {
      ticker: z.string().max(200).describe("Stock ticker symbol (e.g. 'NVDA')"),
      page: z.number().int().min(1).optional().default(1).describe("Page number"),
      limit: z.number().int().min(1).max(50).optional().default(20).describe("Results per page"),
    },
    async ({ ticker, page, limit }) => {
      const sec = await resolveSecurity(config, ticker);
      if (!sec.ok) return sec.refusal;
      const { security } = sec;
      const t = security.ticker;
      const env = asEnvelope<HoldersResponse | HolderRow[]>(
        await koFetch<unknown>(
          config,
          `/api/v1/stock-holders/${encodeURIComponent(t)}`,
          { type: "holders", page, limit },
          { envelope: true },
        ),
      );
      const data = env.data;

      // ko-fetch strips the top-level { data } envelope. Today ko-api's
      // stock-holders route double-nests ({ data: { data:[...], totalCount,
      // quarterDate, ... }, meta }) so ko-fetch hands back an OBJECT. If it ever
      // returns the standard { data:[...], meta } shape, ko-fetch hands back a
      // bare ARRAY. Support both so a shape change doesn't silently 0-out the tool.
      const isArray = Array.isArray(data);
      const rows: HolderRow[] = isArray ? data : (data?.data ?? []);
      const totalCount = isArray ? num(env.meta.total_count) || data.length : data?.totalCount;
      const quarterDate = isArray ? undefined : data?.quarterDate;
      const totalPages = isArray ? undefined : data?.totalPages;
      const basis = typeof env.meta.position_basis === "string" ? env.meta.position_basis : null;
      // ENTITY GRAIN (final-eval R1 #8, SPEC C2). ko-api's C2 build states it
      // (meta.entity_grain; this route is filer grain: one row per 13F filer
      // CIK, never folded into its manager family). It used to be dropped at
      // this boundary. Carried through verbatim, with any family attribution
      // meigu.io sends (meta.family / requested_cik, row.family,
      // row.reported_by_members); absent on older builds -> null, not guessed.
      const entityGrain = env.meta.entity_grain === "filer" || env.meta.entity_grain === "family"
        ? (env.meta.entity_grain as "filer" | "family") : null;
      const holdersGrain = {
        entity_grain: entityGrain,
        requested_cik: str(env.meta.requested_cik),
        family: familyRef(env.meta.family),
        position_basis_note: str(env.meta.position_basis_note),
      };

      // The list holds only filers that still have the stock: those that left it are asked for apart.
      const exits = page === 1
        ? await holderExits(config, t, limit, rows.length > 0 && rows.every((h) => h.action === "UNKNOWN_NO_BASELINE"))
        : null;
      const soldOut: string[] = exits
        ? ["", "### Sold out", ...(exits.status !== "listed" ? [exitsText(exits.status, "holder")] : [
            `*${exits.total} filer${exits.total === 1 ? "" : "s"}: ${EXIT_MEANS} Not counted above; a filer that has not filed this quarter is not here.${(exits.total ?? 0) > (exits.rows?.length ?? 0) ? ` The ${exits.rows?.length} largest are listed.` : ""}*`,
            "",
            "| Institution | CIK | Change in shares |",
            "|-------------|-----|------------------|",
            ...(exits.rows ?? []).map((r) => `| **${r.name ?? "—"}** | ${r.cik ?? "—"} | ${r.share_change === null ? "—" : fmtIntExact(r.share_change)} |`),
          ])]
        : ["", "*Filers that sold out since the previous 13F are listed with page=1.*"];

      if (rows.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: noRows(
                pagingOf({ ...env.meta, total_count: totalCount ?? undefined }, { page, limit, returned: 0 }),
                `No 13F filer on file holds ${t}${quarterDate ? ` at ${quarterDate}` : ""}. That is not proof that no institution does: a 13F comes weeks after the quarter ends and only from larger managers, and a stock listed since then has none yet.`,
              ) + `\n${securityLine(security)}\n${soldOut.join("\n")}`,
            },
          ],
          structuredContent: {
            ticker: t, company: security.company, quarter_date: quarterDate ?? null, position_basis: basis, ...holdersGrain,
            total_institutions: int(totalCount), rows: [], sold_out: exits,
            paging: pagingOf({ ...env.meta, total_count: totalCount ?? undefined }, { page, limit, returned: 0 }),
            plan_limit: planLimitOf(env.meta),
          },
        };
      }

      const lines: string[] = [
        `## Institutional Holders of ${t}${quarterDate ? ` — Q${quarterDate}` : ""}`,
        securityLine(security),
        ...[oldStockQuarterLine(quarterDate ?? null)].filter((l): l is string => l !== null),
        `**Total institutions:** ${totalCount ?? rows.length}`,
        // 13F option lines are reported at the UNDERLYING's value, so a holder's
        // shares/value can be mostly calls and puts (SPEC R1: Susquehanna AAPL
        // 76.7M sh = 6.4M common + 43.1M calls + 27.1M puts). Say what is counted.
        "*Shares and Value are the 13F-reported totals over all legs (common + shares underlying calls + puts); " +
          "rows marked (opt) include option legs.*",
        entityGrain === "filer"
          ? "**Entity grain:** filer -- each row is ONE 13F filer CIK, not a manager family (one family's filers can appear as separate rows)."
          : entityGrain === "family"
            ? `**Entity grain:** family -- rows are consolidated manager families${holdersGrain.family?.name ? ` (${holdersGrain.family.name})` : ""}.`
            : "**Entity grain:** not stated by meigu.io for this response; rows are keyed by filer CIK.",
      ];
      const w = windowLine(env.meta);
      if (w) lines.push(w);
      lines.push(
        "",
        "| # | Institution | Value | Shares | Weight | Change | Action |",
        "|---|------------|-------|--------|--------|--------|--------|",
      );

      const legNotes: string[] = [];
      for (const [i, h] of rows.entries()) {
        const rank = (page - 1) * limit + i + 1;
        const change = num(h.share_change);
        const changeStr = change ? `${change > 0 ? "+" : ""}${fmtShares(change)}` : "—";
        const opt = hasOptionLegs(h) ? " (opt)" : "";
        if (hasOptionLegs(h)) legNotes.push(legNote(h.name, h));
        const fam = familyRef(h.family);
        const famTag = fam?.name ? ` (family: ${fam.name}${num(h.reported_by_members) > 1 ? `, ${num(h.reported_by_members)} filers` : ""})` : "";
        lines.push(
          `| ${rank} | **${h.name}**${famTag}${opt} | ${fmtMoney(h.holding_value)} | ${fmtShares(h.shares_held)} | ${fmtPct2(h.portfolio_weight_pct)}% | ${changeStr} | ${h.action} |`
        );
      }
      if (legNotes.length) lines.push("", ...legNotes.map((n) => `*${n}*`));

      const paging = pagingOf(
        { ...env.meta, total_count: totalCount ?? env.meta.total_count },
        { page, limit, returned: rows.length },
      );
      if (env.meta.softwall) {
        lines.push(...pagingLines(paging));
      } else if (totalPages && page < totalPages) {
        lines.push(`\n*Page ${page}/${totalPages} — use page=${page + 1} for more.*`);
      }

      lines.push(...soldOut);

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          ticker: t,
          company: security.company,
          quarter_date: quarterDate ?? null,
          position_basis: basis,
          ...holdersGrain,
          total_institutions: int(totalCount),
          rows: rows.map((h, i) => ({
            rank: (page - 1) * limit + i + 1,
            cik: h.cik ?? null,
            name: h.name ?? null,
            shares_held: dec(h.shares_held),
            holding_value: dec(h.holding_value),
            portfolio_weight_pct: dec(h.portfolio_weight_pct),
            share_change: dec(h.share_change),
            action: h.action ?? null,
            equity_shares: dec(h.equity_shares),
            call_shares: dec(h.call_shares),
            put_shares: dec(h.put_shares),
            has_option_legs: optionFlag(h),
            family: familyRef(h.family),
            reported_by_members: int(h.reported_by_members),
            // equity_filer_baseline view of the same row (common shares only,
            // split-restated). Passed through only when ko-api sent it; a null
            // equity_share_change means no usable prior-quarter baseline
            // (flags carries NO_BASELINE) -- unknown, never zero.
            ...("equity_share_change" in h ? { equity_share_change: dec(h.equity_share_change) } : {}),
            ...("equity_action" in h ? { equity_action: typeof h.equity_action === "string" ? h.equity_action : null } : {}),
            ...(Array.isArray(h.flags) ? { flags: h.flags.filter((f): f is string => typeof f === "string") } : {}),
          })),
          sold_out: exits,
          paging,
          plan_limit: planLimitOf(env.meta),
        },
      };
    },
    { outputSchema: STOCK_HOLDERS_OUTPUT },
  );

  // ---------------------------------------------------------------------------
  // Tool: get_stock_activity
  //
  // DEFAULT WITHIN THE CALLER'S PLAN (EVAL_CODEX_TECH #6). The old default of
  // quarters=8 is history on the Free plan: ko-api's soft wall allows exactly
  // one quarter there (policy counts: quarters max 1, injected when omitted),
  // so a model that called this tool with its advertised defaults got a 403.
  // Now:
  //   - keyless: always Free, so `quarters` is NOT sent and ko-api injects the
  //     plan maximum (1);
  //   - with a key: 8 is asked for, and if ko-api answers PLAN_REQUIRED on
  //     `quarters` (a Free key) the call is retried once without it;
  //   - an EXPLICIT `quarters` is never silently reduced: over the plan it
  //     returns the plan-limit error.
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_stock_activity",
    "Get institutional buying/selling activity trend for a stock over multiple quarters. Shows how many institutions are buying vs selling, net share changes, and value flows — useful for detecting accumulation or distribution patterns. " +
      "Open data: the latest 13F quarter only; the multi-quarter trend is not open here. " +
      "Omit `quarters` to get what is open. structuredContent carries the exact net shares/values. " +
      "Each quarter carries meigu.io's comparability state (comparable / split_adjusted with its split factor / " +
      "not_comparable / first_reported): a null share or value flow means UNKNOWN (withheld), never zero.",
    {
      ticker: z.string().max(200).describe("Stock ticker symbol"),
      quarters: z
        .number()
        .int()
        .min(1)
        .max(40)
        .optional()
        .describe(
          "Number of quarters to return. Omit for what is open (the latest quarter). " +
          "A larger value returns an access-limit error."
        ),
    },
    async ({ ticker, quarters }) => {
      const sec = await resolveSecurity(config, ticker);
      if (!sec.ok) return sec.refusal;
      const { security } = sec;
      const t = security.ticker;
      const path = `/api/v1/stock-holders/${encodeURIComponent(t)}`;
      const explicit = quarters !== undefined;
      const asked = explicit ? quarters : config.apiKey ? DEFAULT_ACTIVITY_QUARTERS : undefined;

      let env: KoEnvelope<ActivityResponse>;
      let planNote: string | null = null;
      try {
        env = asEnvelope<ActivityResponse>(
          await koFetch<unknown>(config, path, { type: "activity", quarters: asked }, { envelope: true }),
        );
      } catch (e) {
        if (!explicit && e instanceof KoApiError && e.isPlanLimit && e.details?.param === "quarters") {
          env = asEnvelope<ActivityResponse>(
            await koFetch<unknown>(config, path, { type: "activity" }, { envelope: true }),
          );
          planNote = `Fewer than the default ${DEFAULT_ACTIVITY_QUARTERS} quarters are open here; returned what is open.`;
        } else {
          throw e;
        }
      }
      const data = env.data;

      if (!data || !data.summary) {
        return {
          content: [
            {
              type: "text",
              text: `No 13F activity on file for ${t}. That is missing coverage, not zero buying or selling: a newly listed stock has no 13F quarter yet.\n${securityLine(security)}`,
            },
          ],
          structuredContent: {
            ticker: t, company: security.company, quarters_requested: asked ?? null, quarters_returned: 0, latest: null, trend: [],
            plan_note: null, plan_limit: planLimitOf(env.meta),
          },
        };
      }

      const trend = Array.isArray(data.trend) ? data.trend : [];
      if (!planNote && env.meta.softwall && asked === undefined) {
        planNote = "Open data: the latest 13F quarter only; the multi-quarter trend is not open here.";
      }

      // equity_filer_baseline (`changes`, PLAN_DATA 1.2 / 2A) is ADDITIVE: when
      // ko-api does not send it, the text below is byte-identical to the
      // legacy rendering and no basis line is shown.
      const latestChanges = changesOf(data.summary.changes);
      const latestComparability = comparabilityOf(data.summary);
      const lines: string[] = latestChanges
        ? [
            `Basis: ${latestChanges.basis ?? CHANGES_BASIS} -- ${changesDefinition(env.meta)}`,
            "",
            `## Institutional Activity — ${data.ticker}`,
            securityLine(security),
            ...[oldStockQuarterLine(str(data.summary.quarterDate))].filter((l): l is string => l !== null),
            "",
            `**Latest Quarter (${data.summary.quarterDate}):**`,
            ...comparabilityLines(latestComparability),
            ...changesLines(latestChanges),
            `- Note -- legacy counts (all filers, including those without a prior-quarter baseline): ` +
              `Institutions increased (incl. new): ${data.summary.institutionsIncreased} | Decreased (incl. exited): ${data.summary.institutionsDecreased} | ` +
              `New: ${data.summary.institutionsNew} | Exited: ${data.summary.institutionsExited} | ` +
              `Net shares: ${flowShares(data.summary.netShares)} | Net value: ${flowMoney(data.summary.netValue)}`,
            "",
            `### Quarterly Trend (${CHANGES_BASIS})\n`,
            "| Quarter | New | Added | Trimmed | Exited | Unchanged | No baseline | Holders | Net Shares | Net Value | Comparability |",
            "|---------|-----|-------|---------|--------|-----------|-------------|---------|------------|-----------|---------------|",
          ]
        : [
            `## Institutional Activity — ${data.ticker}`,
            securityLine(security),
            ...[oldStockQuarterLine(str(data.summary.quarterDate))].filter((l): l is string => l !== null),
            "",
            `**Latest Quarter (${data.summary.quarterDate}):**`,
            `- Institutions increased: ${data.summary.institutionsIncreased} | Decreased: ${data.summary.institutionsDecreased}`,
            `- New positions: ${data.summary.institutionsNew} | Exited: ${data.summary.institutionsExited}`,
            ...comparabilityLines(latestComparability),
            `- Net shares: ${flowShares(data.summary.netShares)} | Net value: ${flowMoney(data.summary.netValue)}`,
            "",
            "### Quarterly Trend\n",
            "| Quarter | Increased | Decreased | New | Exited | Net Shares | Net Value |",
            "|---------|-----------|-----------|-----|--------|------------|-----------|",
          ];

      if (latestChanges) {
        for (const r of trend) {
          const c = changesOf(r.changes);
          const cmp = comparabilityCell(comparabilityOf(r));
          lines.push(
            c
              ? `| ${r.quarter} | ${cnt(c.new)} | ${cnt(c.added)} | ${cnt(c.trimmed)} | ${cnt(c.exited)} | ${cnt(c.unchanged)} | ${cnt(c.no_baseline)} | ${cnt(c.holders)} | ${flowShares(c.net_shares)} | ${flowMoney(c.net_value)} | ${cmp} |`
              : `| ${r.quarter} | — | — | — | — | — | — | — | — | — | ${cmp} |`,
          );
        }
        lines.push(
          "",
          "*Note -- legacy counts (all filers, including those without a prior-quarter baseline; Increased includes New, Decreased includes Exited):*\n",
          "| Quarter | Increased (incl. new) | Decreased (incl. exited) | New | Exited | Net Shares | Net Value |",
          "|---------|-----------------------|--------------------------|-----|--------|------------|-----------|",
        );
      }
      for (const r of trend) {
        lines.push(
          `| ${r.quarter} | ${r.institutionsIncreased} | ${r.institutionsDecreased} | ${r.institutionsNew} | ${r.institutionsExited} | ${flowShares(r.netShares)} | ${flowMoney(r.netValue)} |`
        );
      }
      if (planNote) lines.push("", `*${planNote}*`);

      const row = (r: ActivityTrend) => ({
        quarter: r.quarter ?? null,
        institutions_increased: int(r.institutionsIncreased),
        institutions_decreased: int(r.institutionsDecreased),
        institutions_new: int(r.institutionsNew),
        institutions_exited: int(r.institutionsExited),
        net_shares: dec(r.netShares),
        net_value: dec(r.netValue),
        ...passThrough(r as unknown as Record<string, unknown>, ROW_PASS_THROUGH),
        ...withChanges(r),
      });
      const sm = data.summary;
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          ticker: data.ticker ?? t,
          company: security.company,
          quarters_requested: asked ?? null,
          quarters_returned: trend.length,
          latest: {
            ...row({ ...sm, quarter: sm.quarterDate }),
            institutions_total: int(sm.institutionsTotal),
            shares_added: dec(sm.sharesAdded),
            shares_removed: dec(sm.sharesRemoved),
            value_added: dec(sm.valueAdded),
            value_removed: dec(sm.valueRemoved),
          },
          trend: trend.map(row),
          plan_note: planNote,
          plan_limit: planLimitOf(env.meta),
        },
      };
    },
    { outputSchema: STOCK_ACTIVITY_OUTPUT },
  );

  // ---------------------------------------------------------------------------
  // Tool: get_stock_price
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_stock_price",
    "Get historical daily stock prices (OHLC). Returns a summary by default; set series=true to get the full daily price series (for backtesting / charting).",
    {
      ticker: z.string().max(200).describe("Stock ticker symbol"),
      period: z
        .enum(["1y", "3y", "5y", "10y"])
        .optional()
        .default("1y")
        .describe("Look-back window"),
      series: z
        .boolean()
        .optional()
        .default(false)
        .describe("If true, return the full daily OHLC series (up to `limit` rows) instead of just a summary."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(3000)
        .optional()
        .default(500)
        .describe("Max rows of the daily series to return when series=true."),
    },
    async ({ ticker, period, series, limit }) => {
      const sec = await resolveSecurity(config, ticker);
      if (!sec.ok) return sec.refusal;
      const { security } = sec;
      // REST /stock-price ignores period/aggregation; it scales coverage off `days`.
      // Map the look-back window to days so the summary (and series) actually cover it
      // instead of silently using the latest 50 rows.
      const daysByPeriod: Record<string, number> = { "1y": 365, "3y": 1095, "5y": 1825, "10y": 3650 };
      const days = daysByPeriod[period] ?? 365;
      const pricesOf = async (symbol: string) => asEnvelope<PriceRow[]>(
        await koFetch<unknown>(
          config,
          `/api/v1/stock-price/${encodeURIComponent(symbol)}`,
          { days, per_page: Math.min(5000, Math.max(days, series ? limit : 0) || days) },
          { envelope: true },
        ),
      );
      // Share-class prices are filed under two spellings: "BRK.B" has the whole
      // history, "BRK-B" only from 2026-04-01, and a few ("BF-B") have only that one.
      const dotted = security.ticker.replace("-", ".");
      let env = await pricesOf(dotted);
      if (dotted !== security.ticker && !(Array.isArray(env.data) && env.data.length > 0)) env = await pricesOf(security.ticker);
      const prices = Array.isArray(env.data) ? env.data : [];
      const t = security.ticker;
      const ohlcv = (p: PriceRow) => ({
        date: str(p.date), open: dec(p.open), high: dec(p.high), low: dec(p.low), close: dec(p.close), volume: dec(p.volume),
      });

      if (prices.length === 0) {
        return {
          content: [{ type: "text", text: `No daily price on file for ${t} in the last ${days} days. That is missing data; it does not say the stock is not traded.\n${securityLine(security)}` }],
          structuredContent: {
            ticker: t, company: security.company, source: PRICE_SOURCE, price_basis: PRICE_BASIS, period, days_requested: days, rows_returned: 0, latest: null, period_start: null,
            total_return_pct: null, period_high_close: null, period_low_close: null, basis_breaks: breaksOf(env.meta), rows: [], plan_limit: planLimitOf(env.meta),
          },
        };
      }

      // The API returns newest-first; sort defensively by date DESC so latest /
      // period-start / recent-prices never depend on the upstream row order.
      const desc = [...prices].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      const latest = desc[0];
      const first = desc[desc.length - 1];
      const breaks = breaksOf(env.meta);
      const comparable = !breaks?.length; // across a break the prices are on two footings: no change, high or low
      const change = ((latest.close - first.close) / first.close) * 100;
      const totalReturn = comparable && Number.isFinite(change) ? change : null;
      const high = comparable ? Math.max(...desc.map((p) => p.close)) : null;
      const low = comparable ? Math.min(...desc.map((p) => p.close)) : null;
      const NOT_COMPUTED = "not computed (see below)";

      const lines: string[] = [
        `## ${t} Price — ${period}`,
        securityLine(security),
        "",
        `| Metric | Value |`,
        `|--------|-------|`,
        `| **Latest** | $${latest.close.toFixed(2)} (${latest.date}) |`,
        `| **Period Start** | $${first.close.toFixed(2)} (${first.date}) |`,
        `| **Price Change** (no dividends) | ${comparable ? fmtPct(totalReturn) : NOT_COMPUTED} |`,
        `| **Period High** | ${high === null ? NOT_COMPUTED : `$${high.toFixed(2)}`} |`,
        `| **Period Low** | ${low === null ? NOT_COMPUTED : `$${low.toFixed(2)}`} |`,
        `| **Data Points** | ${prices.length} |`,
      ];
      if (breaks?.length) lines.push("", `Prices before and after these days cannot be compared, so no change, high or low is given: ${breaks.map(breakLine).join("; ")}.`);
      if (breaks === null) lines.push("", "Not checked for unconverted splits in this answer: the change, high and low may be wrong if the stock split in this period.");

      // Full daily series (newest-first) for backtesting/charting, or the recent 10.
      const rows = series ? desc.slice(0, limit) : desc.slice(0, 10);
      lines.push("", series ? `### Daily Series (${rows.length} rows)\n` : "### Recent Prices\n");
      lines.push("| Date | Open | High | Low | Close | Volume |");
      lines.push("|------|------|------|-----|-------|--------|");
      for (const p of rows) {
        lines.push(`| ${p.date} | $${p.open?.toFixed(2) ?? "—"} | $${p.high?.toFixed(2) ?? "—"} | $${p.low?.toFixed(2) ?? "—"} | $${p.close.toFixed(2)} | ${fmtShares(p.volume)} |`);
      }
      lines.push("", `Source: ${PRICE_SOURCE}, ${str(first.date)} to ${str(latest.date)} (${PRICE_BASIS}).`);
      const w = windowLine(env.meta);
      if (w) lines.push("", w);
      if (env.meta.softwall?.truncated) {
        lines.push(`*This series was capped at ${env.meta.softwall.row_cap} rows by meigu.io's access limit; the summary covers only the rows returned.*`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          ticker: t,
          company: security.company,
          source: PRICE_SOURCE,
          price_basis: PRICE_BASIS,
          period,
          days_requested: days,
          rows_returned: prices.length,
          latest: { date: str(latest.date), close: dec(latest.close) },
          period_start: { date: str(first.date), close: dec(first.close) },
          total_return_pct: totalReturn === null ? null : dec(totalReturn),
          period_high_close: dec(high),
          period_low_close: dec(low),
          basis_breaks: breaks,
          rows: rows.map(ohlcv),
          plan_limit: planLimitOf(env.meta),
        },
      };
    },
    { outputSchema: STOCK_PRICE_OUTPUT },
  );
}

/** Where a price comes from and what it is: an AI quoting it must be able to say so. */
const PRICE_SOURCE = "Yahoo Finance, daily prices collected by meigu.io";
const PRICE_BASIS = "daily closes, not live quotes; adjusted for the splits and spin-offs known on the day each price was collected, so older prices may not yet be converted for a recent split (basis_breaks lists those found); dividends are not added back";

/** meta.basis_breaks: days where the stored prices change footing. Nothing may be computed across one. */
interface BasisBreak { date: string; prev_date: string | null; split_factor: number | null }
/** null = the API has not checked (or is too old to say): that is not "no break". */
const breaksOf = (meta: unknown): BasisBreak[] | null => {
  const b = (meta as { basis_breaks?: unknown } | undefined)?.basis_breaks;
  return Array.isArray(b) ? (b as BasisBreak[]).map((x) => ({ date: String(x.date), prev_date: x.prev_date ?? null, split_factor: x.split_factor ?? null })) : null;
};
/** 3 -> "a 3-for-1 split", 0.1 -> "a 1-for-10 reverse split", 1.5 -> "a 3-for-2 split". */
export function splitWords(factor: number): string {
  for (let den = 1; den <= 100; den++) {
    const num = factor * den;
    if (Math.round(num) >= 1 && Math.abs(num - Math.round(num)) < 1e-4 * den) return `a ${Math.round(num)}-for-${den} ${factor < 1 ? "reverse split" : "split"}`;
  }
  return `a split by a factor of ${factor}`;
}
const breakLine = (b: BasisBreak): string => b.split_factor
  ? `${b.date}: ${splitWords(b.split_factor)}; prices before that day are not converted for it`
  : `${b.date}: a jump in price that may be a split; not confirmed yet`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface StockProfileResponse {
  stock: {
    ticker: string;
    sector: string | null;
    industry: string | null;
    market_cap: number | null;
    current_price: number | null;
    previous_close: number | null;
    fifty_two_week_high: number | null;
    fifty_two_week_low: number | null;
    beta: number | null;
    avg_volume: number | null;
    pe_ratio: number | null;
    eps: number | null;
    dividend_yield: number | null;
    profit_margins: number | null;
  };
  top_holders: TopHolder[];
}

interface TopHolder extends LegFields {
  name: string;
  shares_held: number;
  holding_value: number;
  portfolio_weight_pct: number | null;
}

interface HoldersResponse {
  data: HolderRow[];
  totalCount: number;
  page: number;
  per_page: number;
  totalPages: number;
  quarterDate: string;
}

// Int64/UInt64 columns arrive from ko-api as STRINGS (coerce with num()).
interface HolderRow extends LegFields {
  family?: unknown;
  reported_by_members?: number | string | null;
  cik: string;
  name: string;
  slug: string;
  shares_held: number | string;
  holding_value: number | string;
  share_change: number | string;
  action: string;
  portfolio_weight_pct: number | null;
  equity_share_change?: number | string | null;
  equity_action?: string | null;
  flags?: unknown[];
}

// ---------------------------------------------------------------------------
// get_stock_activity `changes` (PLAN_DATA 1.2 / 2A, basis equity_filer_baseline)
//
// ko-api adds `changes` to `summary` and to every `trend[]` row. It is passed
// through into structuredContent with the SAME names and values as REST
// (counts and amounts are JSON numbers there); the legacy fields are untouched.
// ---------------------------------------------------------------------------
const CHANGES_BASIS = "equity_filer_baseline";

const CHANGES_DEFINITION =
  "common stock only (option legs excluded); one holder per filer CIK; only filers with a usable " +
  "prior-quarter 13F baseline in meigu.io are classified as new/added/trimmed/exited/unchanged -- filers " +
  "without one are counted as no_baseline, never as new buyers.";

const CHANGE_COUNTS = ["new", "added", "trimmed", "exited", "unchanged", "no_baseline", "holders"] as const;
const CHANGE_AMOUNTS = ["shares_added", "shares_removed", "net_shares", "value_added", "value_removed", "net_value"] as const;

type ActivityChanges = { basis: string | null } & Record<(typeof CHANGE_COUNTS)[number], number | null> &
  Record<(typeof CHANGE_AMOUNTS)[number], number | null>;

/** A JSON number as REST sent it (a numeric string is coerced), or null. */
function jnum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// Comparability guard (ko-api split-guard): each quarter says whether its flows
// can be compared with other quarters -- comparable | split_adjusted (with
// split_factor) | not_comparable (flows null) | first_reported (no filer held
// it last quarter) | unknown (flows null). These fields are passed through
// VERBATIM and only when ko-api sent them (older builds: key absent, so the
// structuredContent of an old response is unchanged). A null flow is UNKNOWN:
// it is never coerced to 0, in structuredContent or in the text.
/** REST camelCase row key -> structuredContent snake_case key. */
const ROW_PASS_THROUGH = { comparability: "comparability", nullReason: "null_reason" } as const;

type ChangeMeta = {
  comparability?: string | null;
  comparability_reason?: string | null;
  split_factor?: number | null;
  price_corrected?: boolean | null;
  null_reason?: string | null;
  flow_excluded_filers?: number | null;
};

/** Copy the listed keys that ko-api actually sent (null stays null; absent stays absent). */
function passThrough(o: Record<string, unknown>, keys: Readonly<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(keys)) {
    if (!(from in o)) continue;
    const v = o[from];
    out[to] = v === undefined ? null : v;
  }
  return out;
}

function changeMetaOf(o: Record<string, unknown>): ChangeMeta {
  const out: ChangeMeta = {};
  if ("comparability" in o) out.comparability = typeof o.comparability === "string" ? o.comparability : null;
  if ("comparability_reason" in o) out.comparability_reason = typeof o.comparability_reason === "string" ? o.comparability_reason : null;
  if ("split_factor" in o) out.split_factor = jnum(o.split_factor);
  if ("price_corrected" in o) out.price_corrected = typeof o.price_corrected === "boolean" ? o.price_corrected : null;
  if ("null_reason" in o) out.null_reason = typeof o.null_reason === "string" ? o.null_reason : null;
  if ("flow_excluded_filers" in o) out.flow_excluded_filers = int(o.flow_excluded_filers);
  return out;
}

/** ko-api's `changes` object normalised, or null when absent / null / not an object. */
function changesOf(v: unknown): (ActivityChanges & ChangeMeta) | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out = { basis: typeof o.basis === "string" ? o.basis : null } as ActivityChanges & ChangeMeta;
  for (const k of CHANGE_COUNTS) out[k] = int(o[k]);
  Object.assign(out, changeMetaOf(o));
  for (const k of CHANGE_AMOUNTS) out[k] = jnum(o[k]);
  return out;
}

/**
 * `{ changes }` from a REST row: the normalised object when ko-api sent one,
 * `{ changes: null }` when it sent an explicit null (unknown for that quarter),
 * `{}` when the key is absent (keeps legacy structuredContent unchanged).
 */
function withChanges(row: { changes?: unknown }): { changes?: (ActivityChanges & ChangeMeta) | null } {
  if (!("changes" in row)) return {};
  const c = changesOf(row.changes);
  return c ? { changes: c } : row.changes === null ? { changes: null } : {};
}

interface Comparability {
  comparability: string;
  reason: string | null;
  splitFactor: number | null;
  priceCorrected: boolean;
  nullReason: string | null;
}

/** The quarter's comparability, from `changes` first, then the row itself; null when ko-api did not state it. */
function comparabilityOf(r: { comparability?: unknown; nullReason?: unknown; changes?: unknown }): Comparability | null {
  const c = changesOf(r.changes);
  const state = c?.comparability ?? (typeof r.comparability === "string" ? r.comparability : null);
  if (!state) return null;
  return {
    comparability: state,
    reason: c?.comparability_reason ?? null,
    splitFactor: c?.split_factor ?? null,
    priceCorrected: c?.price_corrected === true,
    nullReason: c?.null_reason ?? (typeof r.nullReason === "string" ? r.nullReason : null),
  };
}

const fmtFactor = (k: number): string => (Number.isInteger(k) ? String(k) : k.toFixed(4).replace(/0+$/, ""));

/** Short state for a table cell. */
function comparabilityCell(c: Comparability | null): string {
  if (!c) return "—";
  if (c.comparability === "split_adjusted" && c.splitFactor !== null) return `split_adjusted (x${fmtFactor(c.splitFactor)})`;
  return c.comparability;
}

/** The summary bullet(s): state, what it means for the numbers, meigu.io's reason. */
function comparabilityLines(c: Comparability | null): string[] {
  if (!c) return [];
  const reason = c.reason ? ` Reason: ${c.reason}` : "";
  const price = c.priceCorrected ? " Values use the holders' median implied price (the quarter-end close was off by > 50%)." : "";
  switch (c.comparability) {
    case "comparable":
      return [`- Comparability: comparable${price ? ` --${price}` : ""}`];
    case "split_adjusted":
      return [
        `- Comparability: split_adjusted -- ` +
          (c.splitFactor !== null
            ? `split factor ${fmtFactor(c.splitFactor)}: last quarter's shares were multiplied by ${fmtFactor(c.splitFactor)} before classifying.`
            : "last quarter's shares were split-restated before classifying.") +
          price,
      ];
    case "first_reported":
      return [
        "- Comparability: first_reported -- first reported this quarter: no 13F filer held it last quarter, so there is " +
          "no prior-quarter baseline; every holder is new and the flows are not comparable with other quarters." + price,
      ];
    case "not_comparable":
      return [
        `- Comparability: not_comparable -- share and value flows are withheld as unknown (${c.nullReason ?? "no reason given"}), not zero.${reason}`,
      ];
    default:
      return [
        `- Comparability: ${c.comparability} -- share and value flows are unknown${c.nullReason ? ` (${c.nullReason})` : ""}, not zero.${reason}`,
      ];
  }
}

const cnt = (v: number | null): string => (v === null ? "—" : String(v));

/**
 * A share/value FLOW for the text. null/absent = unknown (withheld by ko-api:
 * not comparable, above the sanity cap, not recomputable) -- rendered as the
 * word, never as 0. Numeric strings (Int64) are coerced as before.
 */
const UNKNOWN_FLOW = "unknown";
const isMissing = (v: unknown): boolean => v === null || v === undefined || v === "";
const flowShares = (v: unknown): string => (isMissing(v) ? UNKNOWN_FLOW : fmtShares(num(v)));
const flowMoney = (v: unknown): string => (isMissing(v) ? UNKNOWN_FLOW : fmtMoney(num(v)));

function changesLines(c: ActivityChanges): string[] {
  const exact = c.net_shares === null ? "" : ` (${fmtIntExact(c.net_shares)})`;
  return [
    `- New positions: ${cnt(c.new)} | Added: ${cnt(c.added)} | Trimmed: ${cnt(c.trimmed)} | Exited: ${cnt(c.exited)} | Unchanged: ${cnt(c.unchanged)}`,
    `- No prior-quarter baseline (not classified): ${cnt(c.no_baseline)} | Holders: ${cnt(c.holders)}`,
    `- Net shares: ${flowShares(c.net_shares)}${exact} | Net value: ${flowMoney(c.net_value)}`,
    `- Shares added: ${flowShares(c.shares_added)} | Shares removed: ${flowShares(c.shares_removed)} | Value added: ${flowMoney(c.value_added)} | Value removed: ${flowMoney(c.value_removed)}`,
  ];
}

/** ko-api's own one-line definition (meta.definitions.changes) when present. */
function changesDefinition(meta: KoMeta): string {
  const defs = meta.definitions;
  const d = defs && typeof defs === "object" ? (defs as Record<string, unknown>).changes : undefined;
  // "Basis: <name> -- <definition>": drop a leading "<name>:" or
  // "changes (basis <name>):" so the basis is not said twice.
  const lead = new RegExp(`^(?:changes\\s*\\(basis\\s+${CHANGES_BASIS}\\)|${CHANGES_BASIS})\\s*[:\\-]+\\s*`);
  const text = typeof d === "string" ? d.trim().replace(lead, "") : "";
  return text || CHANGES_DEFINITION;
}

interface ActivityResponse {
  ticker: string;
  summary: ActivitySummary;
  trend: ActivityTrend[];
}

interface ActivitySummary {
  quarterDate: string;
  institutionsIncreased: number;
  institutionsDecreased: number;
  institutionsNew: number;
  institutionsExited: number;
  institutionsTotal: number;
  sharesAdded: number | string | null;
  sharesRemoved: number | string | null;
  netShares: number | string | null;
  valueAdded: number | string | null;
  valueRemoved: number | string | null;
  netValue: number | string | null;
  nullReason?: string | null;
  comparability?: string | null;
  changes?: unknown;
}

interface ActivityTrend {
  quarter: string;
  institutionsIncreased: number;
  institutionsDecreased: number;
  institutionsNew: number;
  institutionsExited: number;
  netShares: number | string | null;
  netValue: number | string | null;
  nullReason?: string | null;
  comparability?: string | null;
  changes?: unknown;
}

interface PriceRow {
  ticker: string;
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}
