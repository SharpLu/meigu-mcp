import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { koFetch, type KoConfig } from "../ko-fetch.js";
import { fmtMoney } from "../format.js";
import { loadSiteNames, personLabel, siteInvestors, siteMembers, siteTickersByName } from "../site-names.js";
import { dec, int, str } from "../paging.js";
import { SEARCH_OUTPUT } from "../output-schemas.js";

export function registerSearchTool(server: McpServer, config: KoConfig) {
  defineTool(server, 
    "search",
    "Search across institutions, stocks, and insider traders in the meigu.io SEC database. Institutions match by firm name OR manager name ('Seth Klarman' -> Baupost, 'Ackman' -> Pershing Square; person hits carry matched_person). Chinese names from meigu.io's own list work too ('李录', '佩洛西', '英伟达'). Results are similarity matches except those under Exact matches: never take the first row as the answer because it is first. Use this first when you have a name but need the CIK number, ticker, or slug to use with other tools.",
    {
      query: z
        .string()
        .min(2)
        .max(200)
        .describe("Search query in English or Chinese — company name, ticker, person name, or institution name (min 2 characters)"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .default(5)
        .describe("Max results per category"),
    },
    async ({ query, limit }) => {
      const data = (await koFetch<SearchData>(config, "/api/v1/search", { q: query, limit })) ?? ({} as SearchData);
      const arr = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
      const site = await loadSiteNames();
      const exact = [
        ...siteInvestors(site, query).map((g) => ({ kind: "investor" as const, name: personLabel(g), firm: g.firmEn || g.firm, id: g.cik })),
        ...siteMembers(site, query).map((m) => ({ kind: "congress_member" as const, name: m.name, firm: null, id: m.slug })),
        ...siteTickersByName(site, query).map((t) => ({ kind: "stock" as const, name: t.name, firm: t.issuer, id: t.t })),
      ];
      const structured = {
        query,
        exact_matches: exact,
        institutions: arr(data.institutions).map((r) => ({
          cik: str(r.cik), name: str(r.name), slug: str(r.slug), category: str(r.category), aum: dec(r.aum), rank: int(r.rank),
          matched_person: r.matched_person?.name ? { name: str(r.matched_person.name), role: str(r.matched_person.role) } : null,
        })),
        stocks: arr(data.stocks).map((r) => ({
          ticker: str(r.ticker), name: str(r.name), sector: str(r.sector), industry: str(r.industry), market_cap: dec(r.market_cap),
        })),
        insiders: arr(data.insiders).map((r) => ({ name: str(r.name), ticker: str(r.ticker), type: str(r.type) })),
        congress: arr(data.congress).map((r) => ({ name: str(r.name), type: str(r.type) })),
      };

      const hasResults = exact.length > 0 ||
        (data.institutions?.length || 0) +
        (data.stocks?.length || 0) +
        (data.insiders?.length || 0) +
        (data.congress?.length || 0) > 0;

      if (!hasResults) {
        return {
          content: [{ type: "text", text: `Nothing on meigu.io matches "${query}". Searched: 13F filers, US-listed stocks, insiders and members of Congress. That is not proof that no such company or person exists; try the ticker, the CIK or the name as filed in English.` }],
          structuredContent: structured,
        };
      }

      const lines: string[] = [`## Search Results for "${query}"\n`];

      if (exact.length > 0) {
        lines.push("### Exact matches\n");
        for (const e of exact) {
          const id = e.kind === "investor" ? `CIK ${e.id}` : e.kind === "stock" ? `ticker ${e.id}` : `member slug ${e.id}`;
          lines.push(`- **${e.name}**${e.firm && e.firm !== e.name ? ` -- ${e.firm}` : ""} -- ${id}`);
        }
        lines.push("");
      }
      lines.push(`*The tables below are similarity matches, best guess first: check the name before using a CIK.*\n`);

      if (data.institutions?.length) {
        lines.push("### Institutions\n");
        lines.push("| Name | Matched Person | CIK | Slug | Category |");
        lines.push("|------|----------------|-----|------|----------|");
        for (const r of data.institutions) {
          const person = r.matched_person?.name
            ? `${r.matched_person.name}${r.matched_person.role ? ` (${r.matched_person.role})` : ""}`
            : "—";
          lines.push(
            `| **${r.name}** | ${person} | ${r.cik} | ${r.slug || "—"} | ${r.category || "—"} |`
          );
        }
        lines.push("");
      }

      if (data.stocks?.length) {
        lines.push("### Stocks\n");
        lines.push("| Ticker | Company | Sector | Industry | Market Cap |");
        lines.push("|--------|---------|--------|----------|------------|");
        for (const r of data.stocks) {
          lines.push(
            `| **${r.ticker}** | ${r.name} | ${r.sector || "—"} | ${r.industry || "—"} | ${fmtMoney(r.market_cap)} |`
          );
        }
        lines.push("");
      }

      if (data.insiders?.length) {
        lines.push("### Insiders\n");
        lines.push("| Name | Ticker | Type |");
        lines.push("|------|--------|------|");
        for (const r of data.insiders) {
          lines.push(
            `| **${r.name}** | ${r.ticker || "—"} | ${r.type || "—"} |`
          );
        }
        lines.push("");
      }

      if (data.congress?.length) {
        lines.push("### Congress Members\n");
        lines.push("| Name | Type |");
        lines.push("|------|------|");
        for (const r of data.congress) {
          lines.push(`| **${r.name}** | ${r.type || "—"} |`);
        }
      }

      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: structured };
    },
    { outputSchema: SEARCH_OUTPUT },
  );
}

interface SearchData {
  institutions: SearchInstitution[];
  stocks: SearchStock[];
  insiders: SearchInsider[];
  congress: SearchCongress[];
  query: string;
  generated_at: string;
}

interface SearchInstitution {
  type: string;
  cik: string;
  name: string;
  slug: string;
  aum: number | null;
  rank: number | null;
  category: string | null;
  matched_person?: { name: string; role: string } | null;
}

interface SearchStock {
  type: string;
  ticker: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap: number | null;
}

interface SearchInsider {
  type: string;
  name: string;
  ticker: string | null;
}

interface SearchCongress {
  type: string;
  name: string;
}
