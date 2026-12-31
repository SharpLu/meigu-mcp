import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { defineTool } from "../tool-def.js";
import { koFetch, KoApiError, NOT_SOLD, KO_FETCH_TIMEOUT_MS, type KoConfig } from "../ko-fetch.js";
import { str, int } from "../paging.js";
import { FILINGS_LIST_OUTPUT, FILING_INDEX_OUTPUT, FILING_DOCUMENT_OUTPUT } from "../output-schemas.js";

/**
 * SEC source-document gateway tools (internal#104).
 *
 * These surface the ORIGINAL filing documents (10-K / 13F / 8-K / ...) served
 * under meigu.io. Design rule: get_filing_document returns a meigu.io LINK + metadata
 * (+ an optional extracted excerpt), and NEVER dumps a whole filing into model
 * context — iXBRL 10-Ks are 5-30 MB and would blow up context + cost.
 *
 * The worker is a thin client: it calls ko-api (which does the rate-limited,
 * fair-access EDGAR fetch on a registered origin IP). The worker never hits SEC.
 */

const MAX_EXCERPT = 6000; // chars — keep well under any model context budget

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
    "List an entity's SEC filings from EDGAR (most recent first), each with its accession number. Reads SEC's list of the filer's recent filings (the latest 1,000 or so, or the last year if that is more), not its whole history: an older filing is not on it, and the answer says how far back the list goes when that matters. Provide the company's CIK (use search or get_stock_profile to find it). Returns accession numbers to pass to sec_get_filing_index / sec_get_filing_document.",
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
    "Enumerate every file in a single SEC filing (primary document, exhibits, images, XBRL, the full .txt submission). Pass a file name from here to sec_get_filing_document.",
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

  // ---------------------------------------------------------------------------
  // sec_get_filing_document
  // ---------------------------------------------------------------------------
  defineTool(server, 
    "sec_get_filing_document",
    "Get a source document from a SEC filing, served by meigu.io. Returns a meigu.io LINK to the rendered document (open in a browser) plus, optionally, an extracted text excerpt. Never returns the whole file — for full content, open the link or request a specific section. " +
      "Not open here at present: the call returns an access-limit error. " +
      "Use sec_list_filings / sec_get_filing_index (both open) to find filings and their files.",
    {
      cik: z.string().max(200).describe("Company CIK number"),
      accession_no: z.string().max(200).describe("Accession number, e.g. '0000320193-23-000106'"),
      file: z.string().max(200).optional().describe("File name within the filing (from sec_get_filing_index). Omit for the primary document."),
      include_excerpt: z.boolean().optional().default(true).describe("Include a text excerpt (first ~6000 chars) in the response"),
    },
    async ({ cik, accession_no, file, include_excerpt }) => {
      const base = `/api/v1/filings/${encodeURIComponent(cik)}/${encodeURIComponent(accession_no)}/file`;
      const q = file ? `?file=${encodeURIComponent(file)}` : "";

      // Browsers can't send Authorization headers, so the View link must be a
      // signed share link (meigu.io-minted, expiring, scoped to this filing).
      // Fall back to the bare URL (works for API clients) if share fails.
      let htmlLink = new URL(`${base}${q}`, config.baseUrl).toString();
      let linkNote = "";
      // Both legs are paid upstream (/share = apiKeyPaid, /file =
      // signedTokenOrApiKeyPaid). A Free/keyless caller used to get a SUCCESS
      // envelope holding an unsigned link it could not open and
      // "(excerpt unavailable: 403)" -- which a model reports as "I fetched the
      // document". A plan refusal is now an error that names the plan.
      //
      // Rule (final-eval R1 #6): a CONFIRMED plan denial stays an error unless
      // something usable actually came back. "Usable" = a signed link, or an
      // excerpt that arrived. An unsigned link is not usable to a caller without
      // a paid key, so a 5xx / timeout on the other leg must not launder a
      // PLAN_REQUIRED into a success.
      let planDenied: string | null = null;
      let shareOk = false;
      let shareFailure: string | null = null;
      let expiresAt: string | null = null;
      try {
        const share = await koFetch<{ url: string; expires_at: string }>(
          config,
          `/api/v1/filings/${encodeURIComponent(cik)}/${encodeURIComponent(accession_no)}/share`,
          file ? { file } : {},
        );
        if (share && typeof share.url === "string" && share.url) {
          htmlLink = share.url;
          expiresAt = share.expires_at ?? null;
          shareOk = true;
          linkNote = ` *(link valid until ${share.expires_at})*`;
        } else {
          shareFailure = "share link response carried no url";
        }
      } catch (e) {
        if (e instanceof KoApiError && (e.status === 401 || e.status === 403)) planDenied = e.message;
        else shareFailure = e instanceof Error ? e.message : String(e);
      }
      if (!shareOk) linkNote = " *(unsigned link: it does not open in a browser)*";

      const lines = [
        `## SEC Filing Document`,
        `**CIK** ${cik} · **Accession** \`${accession_no}\`${file ? ` · **File** \`${file}\`` : " · primary document"}`,
        `**Source:** SEC EDGAR · served by meigu.io`,
        `\n**View:** ${htmlLink}${linkNote}`,
      ];

      let excerptStatus: "ok" | "unavailable" | "not_requested" = "not_requested";
      let excerptText: string | null = null;
      let excerptChars: number | null = null;
      let excerptFailure: string | null = null;
      if (include_excerpt) {
        try {
          const mdUrl = new URL(`${base}${file ? `?file=${encodeURIComponent(file)}&` : "?"}format=markdown`, config.baseUrl);
          // No key -> demo mode (mirror ko-fetch); without it the excerpt 401s.
          if (!config.apiKey) mdUrl.searchParams.set("demo", "true");
          // The one raw fetch in the tool layer. It gets the same bound as
          // koFetch (internal#127): an excerpt that never arrives must not be
          // able to hold the whole tool call open past the upstream's budget.
          const res = await fetch(mdUrl.toString(), {
            headers: config.apiKey
              ? { Authorization: `Bearer ${config.apiKey}`, "User-Agent": "ko-mcp-worker/1.0" }
              : { "User-Agent": "ko-mcp-worker/1.0" },
            signal: AbortSignal.timeout(KO_FETCH_TIMEOUT_MS),
          });
          if (res.ok) {
            const text = await res.text();
            excerptStatus = "ok";
            excerptChars = text.length;
            excerptText = text.slice(0, MAX_EXCERPT);
            lines.push(`\n---\n\n${excerptText}${text.length > MAX_EXCERPT ? `\n\n*[excerpt — ${text.length.toLocaleString()} chars total; open the link for the full document]*` : ""}`);
          } else {
            excerptStatus = "unavailable";
            if (res.status === 401 || res.status === 403) {
              planDenied ??= `meigu.io API error (${res.status}): excerpt refused (not open)`;
            }
            excerptFailure = `meigu.io API error (${res.status})`;
            lines.push(`\n*(excerpt unavailable: ${res.status})*`);
          }
        } catch (e) {
          excerptStatus = "unavailable";
          excerptFailure = e instanceof Error ? e.message : "fetch error";
          lines.push(`\n*(excerpt unavailable: ${excerptFailure})*`);
        }
      }

      const usable = shareOk || excerptStatus === "ok";
      if (!usable) {
        if (planDenied) return planLimitResult();
        return {
          isError: true,
          content: [{
            type: "text" as const,
            text:
              "meigu.io could not serve this filing document right now (no signed link and no excerpt). " +
              `Share link: ${shareFailure ?? "not attempted"}. Excerpt: ${excerptFailure ?? "not requested"}. ` +
              "This is a service failure, not evidence the document does not exist; retry, or use sec_get_filing_index.",
          }],
        };
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          cik,
          accession_no,
          file: file ?? null,
          link: { url: htmlLink, signed: shareOk, expires_at: expiresAt },
          excerpt: {
            status: excerptStatus,
            text: excerptText,
            chars_total: excerptChars,
            truncated: excerptChars !== null ? excerptChars > MAX_EXCERPT : null,
          },
        },
      };
    },
    { outputSchema: FILING_DOCUMENT_OUTPUT },
  );
}

function planLimitResult() {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text:
        "Access limit (PLAN_REQUIRED): meigu.io does not open filing documents here at present, neither the signed link nor " +
        `the excerpt. This is an access limit, not a missing document. ${NOT_SOLD} ` +
        "sec_list_filings and sec_get_filing_index are open; " +
        `SEC's own copy is on https://www.sec.gov/.`,
    }],
  };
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
