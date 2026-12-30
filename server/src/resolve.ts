/**
 * Which 13F filer does the caller mean? Answered exactly, or not at all.
 *
 * Until 2026-12-30 a name was sent to the institutions search and the FIRST row
 * was taken, whatever it was. That search is a similarity search ordered by
 * size, so "Li Lu" (Himalaya Capital) came back as Fiera Capital, whose CFO is
 * "Lucas Emilio Pontillo", and its portfolio was returned as his. The rule now:
 *   - a CIK, or a name that IS a filer's name / a known manager's name, resolves;
 *   - anything else returns candidates and NO holdings.
 */
import { koFetch, type KoConfig } from "./ko-fetch.js";
import { fmtMoney } from "./format.js";
import { loadSiteNames, nameKey, personLabel, siteInvestors, hasHan, type SiteNames } from "./site-names.js";

interface InstRow {
  cik: string;
  name: string;
  slug?: string | null;
  family_slug?: string | null;
  founder_name?: string | null;
  portfolio_value?: string | number | null;
  quarter_date?: string | null;
  is_current_filer?: boolean | null;
}

interface SearchInst {
  cik: string;
  matched_person?: { name?: string | null; slug?: string | null } | null;
}

export interface Filer {
  cik: string;
  /** null: meigu.io lists no filer under this CIK. */
  name: string | null;
  person: string | null;
  /** Latest 13F quarter, when the lookup stated one. */
  quarter: string | null;
  value: string | null;
  /** false: this filer has stopped reporting. null: not stated. */
  current: boolean | null;
}

export type Resolution =
  | { kind: "match"; filer: Filer; note: string }
  | { kind: "candidates"; candidates: Filer[]; siteListRead: boolean }
  | { kind: "none"; siteListRead: boolean };

/** A page of the keyless plan; an exact name can sit below larger, merely similar ones. */
const LOOKUP_ROWS = 25;
const MAX_CANDIDATES = 8;

/**
 * The CIK an input names, or null when the input is not a CIK.
 *
 * Only two forms are a CIK: the whole input is digits ("1512857"), or the
 * explicit "CIK 1512857" / "CIK:1512857" / "CIK#1512857" form. Digits embedded
 * in a name are NOT a CIK -- "Point72 Asset Management" stripped to its digits
 * is "72", which is some other filer (or nobody).
 */
export function parseCik(input: string): string | null {
  const m = /^\s*(?:cik\s*[:#]?\s*)?(\d{1,10})\s*$/i.exec(input ?? "");
  return m ? m[1] : null;
}

const bareCik = (cik: string): string => cik.replace(/^0+(?=\d)/, "");

const filerOf = (r: InstRow): Filer => ({
  cik: String(r.cik),
  name: r.name || null,
  person: r.founder_name || null,
  quarter: r.quarter_date || null,
  value: r.portfolio_value === null || r.portfolio_value === undefined ? null : String(r.portfolio_value),
  current: r.is_current_filer ?? null,
});

async function lookup(config: KoConfig, search: string, limit = LOOKUP_ROWS): Promise<InstRow[]> {
  const rows = await koFetch<InstRow[]>(config, "/api/v1/institutions", { search, limit });
  return Array.isArray(rows) ? rows : [];
}

/** The CIK search is a substring search ("72" lists 72971): only the row with this very CIK counts. */
const rowOfCik = async (config: KoConfig, cik: string) =>
  (await lookup(config, cik)).find((r) => bareCik(String(r.cik)) === cik);

async function byCik(config: KoConfig, site: SiteNames | null, cik: string): Promise<Filer> {
  const listed = site?.investors.find((g) => g.cik === cik);
  if (listed) return { cik, name: listed.firmEn || listed.firm, person: personLabel(listed), quarter: null, value: null, current: null };
  const row = await rowOfCik(config, cik);
  return row ? filerOf(row) : { cik, name: null, person: null, quarter: null, value: null, current: null };
}

/** Candidates carry their latest quarter and size, which the site's list does not hold. */
async function withFigures(config: KoConfig, site: SiteNames | null, ciks: string[]): Promise<Filer[]> {
  const out: Filer[] = [];
  for (const cik of ciks.slice(0, MAX_CANDIDATES)) {
    const row = await rowOfCik(config, cik);
    out.push(row ? filerOf(row) : await byCik(config, site, cik));
  }
  return out;
}

/**
 * Resolve a CIK / slug / name. A failed lookup (401/403/429/5xx/timeout) THROWS:
 * it is not "no such institution", and swallowing it once turned outages into
 * that claim.
 */
export async function resolveInstitution(config: KoConfig, input: string): Promise<Resolution> {
  const raw = (input ?? "").trim();
  const site = await loadSiteNames();
  const siteListRead = site !== null;
  const key = nameKey(raw);
  if (!key) return { kind: "none", siteListRead };

  const cik = parseCik(raw);
  if (cik) {
    const filer = await byCik(config, site, bareCik(cik));
    const now = filer.current === false && filer.person ? siteInvestors(site, filer.person).filter((g) => g.cik !== filer.cik) : [];
    const note = now.map((g) => `*${personLabel(g)} reports under another CIK now: ${g.firmEn || g.firm}, CIK ${g.cik}.*`).join("\n");
    return { kind: "match", filer, note };
  }

  // 1. The site's own list: the CIK the person files under now.
  const listed = siteInvestors(site, raw);
  if (listed.length === 1) {
    return { kind: "match", filer: await byCik(config, site, listed[0].cik), note: "" };
  }
  if (listed.length > 1) {
    return { kind: "candidates", candidates: await withFigures(config, site, listed.map((g) => g.cik)), siteListRead };
  }

  // 2. A full slug ends in the CIK. The name in front of it has to agree.
  const tail = /^[a-z0-9]+(?:-[a-z0-9]+)*-(\d{4,10})$/.exec(raw)?.[1];
  if (tail) {
    const row = (await lookup(config, tail)).find((r) => String(r.cik) === tail);
    if (row && [row.slug, row.family_slug].includes(raw)) return { kind: "match", filer: filerOf(row), note: "" };
  }

  // 3. The filer's registered name, or the name of the person who runs it.
  const rows = await lookup(config, tail ? raw.slice(0, -tail.length - 1).replace(/-/g, " ") : /\s/.test(raw) ? raw : raw.replace(/-/g, " "));
  const byName = rows.filter((r) => nameKey(r.name ?? "") === key);
  const exact = byName.length > 0 ? byName : rows.filter((r) => nameKey(r.founder_name ?? "") === key);
  const reporting = exact.filter((r) => r.is_current_filer !== false);
  if (reporting.length === 1) {
    const stopped = exact.filter((r) => r !== reporting[0]);
    return {
      kind: "match",
      filer: filerOf(reporting[0]),
      note: stopped.length
        ? `*${stopped.length} older filer${stopped.length === 1 ? "" : "s"} of the same name stopped reporting: ` +
          `${stopped.map((r) => `${r.name} (CIK ${r.cik}, last 13F ${r.quarter_date ?? "not stated"})`).join("; ")}.*`
        : "",
    };
  }
  if (reporting.length > 1) return { kind: "candidates", candidates: reporting.slice(0, MAX_CANDIDATES).map(filerOf), siteListRead };
  if (exact.length === 1) {
    // Only a filer that has stopped. If its manager reports under another CIK now, let the caller choose.
    const now = exact[0].founder_name ? siteInvestors(site, exact[0].founder_name) : [];
    if (now.length === 0) return { kind: "match", filer: filerOf(exact[0]), note: "" };
    return { kind: "candidates", candidates: [...(await withFigures(config, site, now.map((g) => g.cik))), filerOf(exact[0])], siteListRead };
  }
  if (exact.length > 1) return { kind: "candidates", candidates: exact.slice(0, MAX_CANDIDATES).map(filerOf), siteListRead };

  // 4. A manager the API lists by name (a person slug marks a reviewed entry; an
  //    officer who merely has that name does not count). Reached when the site's
  //    list could not be read, or for a manager it does not carry.
  if (!hasHan(raw)) {
    const found = await koFetch<{ institutions?: SearchInst[] }>(config, "/api/v1/search", { q: raw, limit: 10 });
    const people = (Array.isArray(found?.institutions) ? found.institutions : []).filter(
      (r) => r.matched_person?.slug && nameKey(r.matched_person.name ?? "") === key,
    );
    if (people.length > 0) {
      const filers = await withFigures(config, site, people.map((r) => String(r.cik)));
      const live = filers.filter((f) => f.current !== false);
      if (live.length === 1) return { kind: "match", filer: live[0], note: "" };
      return { kind: "candidates", candidates: live.length ? live : filers, siteListRead };
    }
  }
  if (rows.length > 0) return { kind: "candidates", candidates: rows.slice(0, MAX_CANDIDATES).map(filerOf), siteListRead };
  return { kind: "none", siteListRead };
}

/** Who an answer is about: on every answer, whatever the caller typed. */
export function filerLine(f: Filer, quarter: string | null): string {
  const who = f.name ? `${f.name}${f.person && nameKey(f.person) !== nameKey(f.name) ? ` -- ${f.person}` : ""}` : "name not on file at meigu.io";
  return `**Filer:** ${who} -- CIK ${f.cik} -- 13F quarter ${quarter ?? "none returned"}`;
}

/** Quarter-end to the 13F deadline of the NEXT quarter (92 + 45 days), and a week for late filers. */
const SUPERSEDED_AFTER_MS = (92 + 45 + 7) * 86_400_000;

/** Said when the answer's quarter is no longer the newest one filers have reported. */
export function oldQuarterLine(f: Filer, quarter: string | null, now = Date.now()): string | null {
  const age = quarter ? now - Date.parse(quarter) : NaN;
  if (f.current !== false && !(age > SUPERSEDED_AFTER_MS)) return null;
  return (
    `**Not current:** the newest 13F here is for ${quarter ?? f.quarter ?? "an earlier quarter"}` +
    `${f.current === false ? ", and this filer has stopped reporting" : ", and the next quarter's filing deadline has passed"}. ` +
    "Do not present these as holdings of today."
  );
}

const cell = (s: string | null) => (s ?? "—").replace(/\|/g, "/");

/** The same warning for an answer about a stock, whose newest 13F quarter can be years old. */
export function oldStockQuarterLine(quarter: string | null, now = Date.now()): string | null {
  if (!quarter || !(now - Date.parse(quarter) > SUPERSEDED_AFTER_MS)) return null;
  return `**Not current:** the newest 13F quarter on file for this symbol is ${quarter}. It may have been delisted or renamed; do not present this as today's.`;
}

/** The answer when the name is not exactly one filer: candidates, and no holdings. */
export function notResolvedText(input: string, r: Exclude<Resolution, { kind: "match" }>): string {
  const unread = r.siteListRead
    ? ""
    : " meigu.io's list of well-known investors could not be read just now, so Chinese names and other names from it were not checked; a CIK works.";
  if (r.kind === "none") {
    return `NOT ANSWERED: no institution found matching "${input}".${unread} No holdings are returned. Use list_institutions or search to find the CIK.`;
  }
  return [
    `NOT ANSWERED: "${input}" is not exactly the name of one 13F filer, so no holdings are returned.${unread}`,
    "The names below are only similar, or share the name. Do not pick one for the user: ask which is meant, then call again with its CIK.",
    "",
    "| Name | Manager | CIK | Latest 13F quarter | Portfolio value |",
    "|------|---------|-----|--------------------|-----------------|",
    ...r.candidates.map(
      (c) => `| **${cell(c.name)}** | ${cell(c.person)} | ${c.cik} | ${c.quarter ?? "not stated"}${c.current === false ? " (stopped reporting)" : ""} | ${c.value === null ? "not stated" : fmtMoney(c.value)} |`,
    ),
  ].join("\n");
}

/** The same facts for structuredContent. */
export function resolutionOut(r: Resolution) {
  const out = (f: Filer) => ({ cik: f.cik, name: f.name, person: f.person, latest_quarter: f.quarter, portfolio_value: f.value, reporting_now: f.current });
  return {
    status: r.kind === "match" ? ("answered" as const) : r.kind === "candidates" ? ("choose" as const) : ("not_found" as const),
    filer: r.kind === "match" ? out(r.filer) : null,
    candidates: r.kind === "candidates" ? r.candidates.map(out) : [],
  };
}
