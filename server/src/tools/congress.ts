import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { koFetch, asEnvelope, KoApiError, type KoConfig, type KoMeta } from "../ko-fetch.js";
import { hasHan, loadSiteNames, siteMembers } from "../site-names.js";
import { hasWholeWords, isPerson } from "../person-match.js";
import { int, noRows, pagingOf, pagingLines, planLimitOf, str } from "../paging.js";
import { CONGRESS_TRADES_OUTPUT, CONGRESS_MEMBER_OUTPUT } from "../output-schemas.js";

interface Candidate { name: string; slug: string | null; trades: number | null }

/** Not exactly one member: name them, return no trades. */
function chooseMember(typed: string, candidates: Candidate[], siteListRead: boolean): string {
  const unread = siteListRead ? "" : " meigu.io's list of members could not be read just now, so Chinese names were not checked.";
  if (candidates.length === 0) {
    return `NOT ANSWERED: no member of Congress on file is called "${typed}".${unread} No trades are returned; this is not a statement that the person made none. Try the surname in English.`;
  }
  return [
    `NOT ANSWERED: "${typed}" is not exactly one member of Congress, so no trades are returned.${unread} ` +
      (candidates.length === 1
        ? "The member found is below: confirm with the user that this is the one meant, then call again with that name."
        : "Do not pick one for the user: ask which is meant, then call again with that name."),
    "",
    "| Member | Trades on file |",
    "|--------|----------------|",
    ...candidates.slice(0, 20).map((c) => `| **${c.name}** | ${c.trades ?? "not stated"} |`),
  ].join("\n");
}

const candidatesOf = (meta: KoMeta): Candidate[] =>
  (Array.isArray(meta.candidates) ? (meta.candidates as Array<{ member_name?: unknown; trades?: unknown }>) : [])
    .filter((c) => typeof c?.member_name === "string")
    .map((c) => ({ name: String(c.member_name), slug: null, trades: int(c.trades) }));

export function registerCongressTools(server: McpServer, config: KoConfig) {
  // ---------------------------------------------------------------------------
  // Tool: get_congress_trades
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_congress_trades",
    "Search individual stock trades disclosed by U.S. Congress members (House and Senate) under the STOCK Act. Returns a markdown table of transactions: member name, chamber, ticker, buy/sell type, transaction date, disclosure date (the gap between the two reveals reporting delay), dollar amount range, and owner (self/spouse/joint). Use for questions like 'What did Nancy Pelosi trade recently?', 'Which members bought NVDA?', or 'Show the largest Senate trades this quarter'. Filter by chamber, ticker, or member name; sort by traded value, trade count, or recency. For one member's profile and complete trading history, use get_congress_member instead.",
    {
      chamber: z
        .enum(["house", "senate", "all"])
        .optional()
        .default("all")
        .describe("Congressional chamber: house, senate, or all (default all)"),
      // party / state REMOVED 2026-09-12 (internal#125). They were advertised
      // and silently discarded. The fix was not to implement them: party and
      // state live on marts.dim_congress_members, where 215 of 350 members have
      // BOTH columns blank -- 38.6% fill, 41.8% trade-weighted. A filter that
      // can cover at most 41.8% of the data without saying so is the #126
      // disease in a new place, so the ko-api implementation was written,
      // measured and reverted. Re-add these only after the dimension is filled.
      ticker: z.string().max(200).optional().describe("Stock ticker symbol to filter by, e.g. NVDA or AAPL"),
      search: z.string().max(200).optional().describe("One member's surname or full name, in English or Chinese, e.g. 'Pelosi', 'Dan Crenshaw' or '佩洛西'"),
      sort: z
        .enum(["volume", "trades", "recent"])
        .optional()
        .default("volume")
        .describe("Sort order — volume (most traded value), trades (most trades), recent (latest first)"),
      page: z.number().int().min(1).optional().default(1)
        .describe("Page number for pagination (default 1)"),
      limit: z.number().int().min(1).max(50).optional().default(20)
        .describe("Trades per page, 1-50 (default 20)"),
    },
    async ({ chamber, ticker, search, sort, page, limit }) => {
      // The feed filters on the name AS FILED ("Tuberville, Tommy", "Daniel
      // Crenshaw") and on any part of it. So a full name is looked up first, and
      // rows that only contain the letters are not passed off as the person.
      let filed = search?.trim() || undefined;
      const refuse = (candidates: Candidate[], siteListRead: boolean) => ({
        content: [{ type: "text" as const, text: chooseMember(filed ?? "", candidates, siteListRead) }],
        structuredContent: {
          filters: { chamber: str(chamber), ticker: str(ticker), search: str(search), sort: str(sort) },
          candidates, rows: null, paging: null, plan_limit: null,
        },
      });
      const typed = filed;
      if (typed && (hasHan(typed) || /[\s-]/.test(typed))) {
        const site = await loadSiteNames();
        const known = siteMembers(site, typed);
        if (known.length > 1) return refuse(known.map((m) => ({ name: m.name, slug: m.slug, trades: null })), true);
        if (known.length === 0 && hasHan(typed)) return refuse([], site !== null);
        try {
          const who = asEnvelope<unknown>(
            await koFetch<unknown>(config, `/api/v1/congress-trades/${encodeURIComponent(known[0]?.slug ?? typed.toLowerCase())}`,
              { page: 1, per_page: 1 }, { envelope: true }),
          ).meta;
          if (who.ambiguous === true) return refuse(candidatesOf(who), true);
          const name = str(who.resolved_member);
          if (name && (known.length === 1 || isPerson(name, typed))) filed = name;
          else return refuse(name ? [{ name, slug: null, trades: null }] : [], true);
        } catch (e) {
          if (!(e instanceof KoApiError && e.status === 404)) throw e;
          return refuse([], true);
        }
      }
      // koFetch returns the array directly
      const env = asEnvelope<CongressTrade[]>(
        await koFetch<unknown>(
          config,
          "/api/v1/congress-trades",
          { chamber, ticker, search: filed, sort, page, limit },
          { envelope: true },
        ),
      );
      const trades = Array.isArray(env.data) ? env.data : [];

      const names = [...new Set(trades.map((t) => t.member_name))];
      const same = filed ? names.filter((n) => hasWholeWords(n, filed)) : names;
      if (filed && names.length > 0 && same.length === 0) {
        return refuse(names.map((n) => ({ name: n, slug: null, trades: null })), true);
      }

      const lines: string[] = [];
      lines.push(`## Congress Trades${filed ? ` — ${same.length === 1 && names.length === 1 ? names[0] : `name contains "${filed}"`}` : ""}\n`);
      if (filed && names.length > 1) {
        lines.push(`*These rows are ${names.length} different people: ${names.join("; ")}. Do not add them up as one member.*\n`);
      }
      if (ticker && /^(brk|bf|heia|lenb|mog)|[.\-/]/i.test(ticker.trim())) {
        lines.push(`*Members write share classes differently (BRK.B, BRK-B, BRKB) and this filter matches one spelling: rows under the others are not here.*\n`);
      }

      if (trades.length > 0) {
        lines.push("| # | Member | Chamber | Ticker | Asset | Type | Date | Disclosed | Amount | Owner |");
        lines.push("|---|--------|---------|--------|-------|------|------|-----------|--------|-------|");

        for (const [i, t] of trades.entries()) {
          const num = (page - 1) * limit + i + 1;
          lines.push(
            `| ${num} | **${t.member_name}** | ${t.chamber} | ${t.ticker || "—"} | ${t.asset_description?.slice(0, 40) || "—"} | ${t.transaction_type} | ${t.transaction_date} | ${t.disclosure_date} | ${t.amount_range} | ${t.owner || "—"} |`
          );
        }
      } else {
        lines.push(noRows(
          pagingOf(env.meta, { page, limit, returned: 0 }),
          "No trade on file matches these filters. That is not proof that none was made: disclosures filed on paper are not all read" +
            (ticker ? ", and a trade disclosed without a ticker is not found by ticker." : "."),
        ));
      }

      if (env.meta.softwall || env.meta.total_count !== undefined) {
        lines.push(...pagingLines(pagingOf(env.meta, { page, limit, returned: trades.length })));
      } else if (trades.length === limit) {
        lines.push(`\n*Page ${page} — use page=${page + 1} for more.*`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          filters: { chamber: str(chamber), ticker: str(ticker), search: str(search), sort: str(sort) },
          candidates: [],
          rows: trades.map(congressRow),
          paging: pagingOf(env.meta, { page, limit, returned: trades.length }),
          plan_limit: planLimitOf(env.meta),
        },
      };
    },
    { outputSchema: CONGRESS_TRADES_OUTPUT },
  );

  // ---------------------------------------------------------------------------
  // Tool: get_congress_member
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "get_congress_member",
    "Get detailed trading history of a specific U.S. Congress member. Shows individual trades with transaction types, amounts, and disclosure dates.",
    {
      member: z
        .string()
        .describe(
          "Member name in English or Chinese, or slug (e.g. 'Nancy Pelosi', '佩洛西', 'dan-crenshaw'). A name that fits several members returns the list of them and no trades."
        ),
      page: z.number().int().min(1).optional().default(1),
      limit: z.number().int().min(1).max(100).optional().default(50),
    },
    async ({ member, page, limit }) => {
      const site = await loadSiteNames();
      const known = siteMembers(site, member);
      const refuse = (candidates: Candidate[]) => ({
        content: [{ type: "text" as const, text: chooseMember(member, candidates, site !== null) }],
        structuredContent: { member, answered_member: null, coverage: null, candidates, rows: null, paging: null, plan_limit: null },
      });
      if (known.length > 1) return refuse(known.map((m) => ({ name: m.name, slug: m.slug, trades: null })));
      if (known.length === 0 && hasHan(member)) return refuse([]);
      const memberSlug = encodeURIComponent(known[0]?.slug ?? member.toLowerCase().trim());

      // Keep meta.coverage: an empty machine-readable list can still have
      // paper disclosures. Use the existing envelope and canonical page size.
      const env = asEnvelope<CongressTrade[]>(
        await koFetch<unknown>(
          config,
          `/api/v1/congress-trades/${memberSlug}`,
          { type: "trades", page, per_page: limit },
          { envelope: true },
        ),
      );
      const trades = Array.isArray(env.data) ? env.data : [];

      const rawCoverage = env.meta.coverage as {
        paper_filings?: number | string | null; note?: string | null;
      } | undefined;
      const coverage = rawCoverage ? {
        paper_filings: rawCoverage.paper_filings == null ? null : Number(rawCoverage.paper_filings),
        note: rawCoverage.note ?? null,
      } : null;
      // Upstream matches any part of a name. Several people: it lists them. One
      // person: it says who, and that has to be the person who was asked for.
      if (env.meta.ambiguous === true) return refuse(candidatesOf(env.meta));
      const answered = str(env.meta.resolved_member) ?? str(trades[0]?.member_name);
      if (answered && known.length === 0 && !isPerson(answered, member)) return refuse([{ name: answered, slug: null, trades: null }]);
      const lines: string[] = [`## ${answered ?? member} — Trading History`];

      if (trades.length > 0) {
        lines.push(`*${trades.length} trades returned*\n`);
        lines.push("| Date | Ticker | Asset | Type | Amount | Disclosed | Owner |");
        lines.push("|------|--------|-------|------|--------|-----------|-------|");
        for (const t of trades) {
          lines.push(
            `| ${t.transaction_date} | **${t.ticker || "N/A"}** | ${t.asset_description?.slice(0, 40) || "—"} | ${t.transaction_type} | ${t.amount_range} | ${t.disclosure_date} | ${t.owner || "—"} |`
          );
        }
      } else {
        lines.push(`\n${noRows(pagingOf(env.meta, { page, limit, returned: 0 }), "No machine-readable trades returned for this member. That is not proof that the member made none.")}`);
      }
      // Mixed paper/electronic histories also need the upstream caveat.
      if (coverage?.note) lines.push(`\n**Coverage:** ${coverage.note}`);

      if (env.meta.softwall || env.meta.total_count !== undefined) {
        lines.push(...pagingLines(pagingOf(env.meta, { page, limit, returned: trades.length })));
      } else if (trades.length === limit) {
        lines.push(`\n*Showing ${trades.length} trades — use page=${page + 1} for more.*`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          member,
          answered_member: answered,
          coverage,
          candidates: [],
          rows: trades.map(congressRow),
          paging: pagingOf(env.meta, { page, limit, returned: trades.length }),
          plan_limit: planLimitOf(env.meta),
        },
      };
    },
    { outputSchema: CONGRESS_MEMBER_OUTPUT },
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
const congressRow = (t: CongressTrade) => ({
  member_name: str(t.member_name), chamber: str(t.chamber), ticker: str(t.ticker),
  asset_description: str(t.asset_description), transaction_type: str(t.transaction_type),
  transaction_date: str(t.transaction_date), disclosure_date: str(t.disclosure_date),
  amount_range: str(t.amount_range), owner: str(t.owner),
});

interface CongressTrade {
  member_name: string;
  chamber: string;
  ticker: string | null;
  asset_description: string | null;
  transaction_type: string;
  transaction_date: string;
  disclosure_date: string;
  amount_range: string;
  owner: string | null;
}
