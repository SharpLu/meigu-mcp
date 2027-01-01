import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { koFetch, type KoConfig } from "../ko-fetch.js";
import { str, int } from "../paging.js";
import { FILINGS_LIST_OUTPUT, FILING_INDEX_OUTPUT } from "../output-schemas.js";

/**
 * Which filings a filer has, and which files are in one (internal#104). The documents themselves are not open;
 * sec_get_filing_document, which could only say so, went on 2027-01-01 (macro.ts).
 * The worker calls meigu-api, which does the rate-limited EDGAR fetch; it never asks SEC itself.
 */

/** The API gives at most this many rows a call, newest first. */
const LIST_PAGE = 200;
/** SEC's recent list holds the latest 1,000 or so filings (6 calls, as pages overlap by a day), or the last year if that is more: a big bank's runs to thousands and is not read to its end. */
const LIST_PAGES = 8;
const LIST_BUDGET_MS = 12_000;

/**
 * The oldest filing on the list the API reads (SEC's recent filings of a CIK, not
 * its whole history), found by reading the list to its end. `whole` = the end was
 * reached. null = the list could not be read, or has nothing on it.
 */
async function oldestOnList(config: KoConfig, cik: string): Promise<{ date: string; whole: boolean } | null> {
  const started = Date.now();
  let oldest: string | null = null;
  let to: string | undefined;
  try {
    for (let i = 0; i < LIST_PAGES; i++) {
      const left = LIST_BUDGET_MS - (Date.now() - started);
      if (left <= 0) break;
      const page = await koFetch<FilingListItem[]>(config, `/api/v1/filings/${encodeURIComponent(cik)}`, { to, limit: LIST_PAGE }, { timeoutMs: left });
      const dates = (Array.isArray(page) ? page : []).map((f) => f.filingDate).filter(Boolean).sort();
      if (dates.length > 0) oldest = dates[0];
      if (dates.length < LIST_PAGE) return oldest ? { date: oldest, whole: true } : null;
      // A page that is all one day would come back again: step to the day before.
      to = oldest === to ? new Date(Date.parse(`${oldest}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : oldest!;
    }
  } catch {
    // The main answer stands; it only cannot say how far back the list goes.
  }
  return oldest ? { date: oldest, whole: false } : null;
}

export function registerFilingTools(server: McpServer, config: KoConfig) {
  // ---------------------------------------------------------------------------
  // sec_list_filings
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "sec_list_filings",
    "List an entity's SEC filings from EDGAR (most recent first), each with its accession number. Reads SEC's list of the filer's recent filings (the latest 1,000 or so, or the last year if that is more), not its whole history: an older filing is not on it, and the answer says how far back the list goes when that matters. Provide the company's CIK (use search or get_stock_profile to find it). Returns accession numbers to pass to sec_get_filing_index.",
    {
      cik: z.string().max(200).describe("Company CIK number (e.g. '320193' for Apple)"),
      form_type: z.string().max(200).optional().describe("Exact SEC form filter, e.g. '10-K', '13F-HR', '8-K'"),
      from: z.string().max(200).optional().describe("Earliest filing date, ISO YYYY-MM-DD"),
      to: z.string().max(200).optional().describe("Latest filing date, ISO YYYY-MM-DD"),
      limit: z.number().int().min(1).max(200).optional().default(50).describe("Max filings to return"),
    },
    async ({ cik, form_type, from, to, limit }) => {
      const filings = await koFetch<FilingListItem[]>(config, `/api/v1/filings/${encodeURIComponent(cik)}`, {
        form: form_type, from, to, limit,
      });
      // How far back the list goes matters when nothing came back, and when the caller
      // asked for a start date and the rows ran out before the limit did.
      const none = filings.length === 0;
      const oldest = none || (from && filings.length < limit) ? await oldestOnList(config, cik) : null;
      const beyond = oldest !== null && Boolean(from ? from < oldest.date : to && to < oldest.date);
      const reach = oldest === null ? null : oldest.whole
        ? `the earliest filing on it is dated ${oldest.date}`
        : `it goes back at least to ${oldest.date} (it was not read to its end)`;
      const lines = [
        `## SEC Filings — CIK ${cik}`,
        `*${filings.length} filings · Source: SEC EDGAR*\n`,
        "| Filed | Form | Accession | Primary Document |",
        "|-------|------|-----------|------------------|",
      ];
      for (const f of filings) {
        lines.push(`| ${f.filingDate} | ${f.form} | \`${f.accession}\` | ${f.primaryDocument || "—"} |`);
      }
      if (none) lines.push("\nNothing on the list matches. That is not proof that no such filing exists.");
      lines.push(
        `\n*Searched: only SEC's list of this filer's recent filings (the latest 1,000 or so, or the last year if that is more)${reach ? `; ${reach}` : ""}.` +
        `${beyond && oldest?.whole ? " The dates asked for start before that: older filings are not covered here." : ""}` +
        `${none && !oldest ? " How far back it goes could not be read just now." : ""}` +
        " Older ones are on https://www.sec.gov/.*",
      );
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          cik,
          filters: { form_type: str(form_type), from: str(from), to: str(to) },
          searched: "sec_recent_filings_list" as const,
          list_oldest_filing_date: oldest?.date ?? null,
          list_read_to_end: oldest?.whole ?? null,
          rows: (Array.isArray(filings) ? filings : []).map((f) => ({
            filing_date: str(f.filingDate), form: str(f.form), accession: str(f.accession),
            primary_document: str(f.primaryDocument), description: str(f.primaryDocDescription),
          })),
        },
      };
    },
    { outputSchema: FILINGS_LIST_OUTPUT },
  );

  // ---------------------------------------------------------------------------
  // sec_get_filing_index
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "sec_get_filing_index",
    "Enumerate every file in a single SEC filing (primary document, exhibits, images, XBRL, the full .txt submission). The list only: the files themselves are on https://www.sec.gov/.",
    {
      cik: z.string().max(200).describe("Company CIK number"),
      accession_no: z.string().max(200).describe("Accession number, e.g. '0000320193-23-000106'"),
    },
    async ({ cik, accession_no }) => {
      const index = await koFetch<FilingIndex>(
        config,
        `/api/v1/filings/${encodeURIComponent(cik)}/${encodeURIComponent(accession_no)}`,
      );
      const lines = [
        `## Filing ${index.accession} — CIK ${index.cik}`,
        `*${index.files.length} files · Source: SEC EDGAR*\n`,
        "| File | Type | Size |",
        "|------|------|------|",
      ];
      for (const f of index.files) {
        lines.push(`| \`${f.name}\` | ${f.type || "—"} | ${f.size ? `${f.size.toLocaleString()} B` : "—"} |`);
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          cik: str(index.cik),
          accession: str(index.accession),
          files: index.files.map((f) => ({ name: str(f.name), type: str(f.type), size_bytes: int(f.size), last_modified: str(f.lastModified) })),
        },
      };
    },
    { outputSchema: FILING_INDEX_OUTPUT },
  );

}

// ---------------------------------------------------------------------------
// Types (mirror ko-api/src/lib/edgar/types.ts)
// ---------------------------------------------------------------------------
interface FilingListItem {
  accession: string;
  form: string;
  filingDate: string;
  primaryDocument: string;
  primaryDocDescription: string;
}
interface FilingFileEntry { name: string; type: string; size: number; lastModified: string }
interface FilingIndex { cik: string; accession: string; files: FilingFileEntry[] }
