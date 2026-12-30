/**
 * The names meigu.io itself uses: its named investors (Chinese and English name,
 * firm, CIK), members of Congress and well-known stocks.
 *
 * ONE LIST, NOT A COPY. The site publishes it as /search-index.json (its own
 * search box reads that file), rebuilt with every release, and it carries the
 * CIK each person files under NOW. This module reads it at run time and keeps it
 * for ten minutes per isolate. Only the site's "also known as" names are missing
 * from that file; they live in site-aliases.json, which `npm run names:check`
 * compares with the live site.
 *
 * A failed read is `null`, never an empty list: the callers then say the list
 * could not be read instead of claiming nobody has that name.
 */
import aliasFile from "./site-aliases.json";

export const SITE_NAMES_URL = "https://meigu.io/search-index.json";
const TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 5_000;
/** After a failed read the list is not asked for again this long, or every call would wait out the timeout. */
const RETRY_MS = 60_000;

export interface SiteInvestor {
  slug: string;
  /** Display name: Chinese where one is established, else English. */
  name: string;
  /** English name when `name` is Chinese, else "". */
  alt: string;
  firm: string;
  firmEn?: string;
  cik: string;
}
export interface SiteMember {
  slug: string;
  name: string;
  /** The name as filed, where it differs from `name`. */
  filed?: string;
}
export interface SiteTicker {
  t: string;
  name: string;
  issuer: string;
}
export interface SiteNames {
  investors: SiteInvestor[];
  members: SiteMember[];
  tickers: SiteTicker[];
}

const ALIASES: Record<string, string[]> = aliasFile.aliases;

let cached: { at: number; names: SiteNames } | null = null;
let failedAt = -Infinity;

/** Tests only: hold this list (or none, so the next call reads it). */
export function holdSiteNames(names: SiteNames | null): void {
  cached = names && { at: Date.now(), names };
  failedAt = -Infinity;
}

const text = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const rowsOf = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null) : [];

/** The published file, row by row: a row without its name or id is dropped, and no text keeps a line break. Null: not the list. */
export function readSiteNames(j: unknown): SiteNames | null {
  const f = (j ?? {}) as Record<string, unknown>;
  if (![f.gurus, f.members, f.tickers].every(Array.isArray)) return null;
  const investors = rowsOf(f.gurus)
    .map((g) => ({
      slug: text(g.slug), name: text(g.name), alt: text(g.alt), firm: text(g.firm), cik: text(typeof g.cik === "number" ? String(g.cik) : g.cik),
      ...(text(g.firmEn) ? { firmEn: text(g.firmEn) } : {}),
    }))
    .filter((g) => g.slug && g.name && /^[1-9]\d{0,9}$/.test(g.cik));
  if (investors.length === 0) return null;
  return {
    investors,
    members: rowsOf(f.members).map((m) => ({ slug: text(m.slug), name: text(m.name), ...(text(m.filed) ? { filed: text(m.filed) } : {}) })).filter((m) => m.slug && m.name),
    tickers: rowsOf(f.tickers).map((t) => ({ t: text(t.t), name: text(t.name), issuer: text(t.issuer) })).filter((t) => t.t && (t.name || t.issuer)),
  };
}

export async function loadSiteNames(): Promise<SiteNames | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.names;
  if (Date.now() - failedAt < RETRY_MS) return cached?.names ?? null;
  try {
    // No API key goes to the site: this is a public file.
    const res = await fetch(SITE_NAMES_URL, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) {
      const names = readSiteNames(await res.json());
      if (names) {
        cached = { at: Date.now(), names };
        return names;
      }
    }
  } catch {
    // Unreachable or slow: fall through to the last list read, else null.
  }
  failedAt = Date.now();
  return cached?.names ?? null;
}

export const hasHan = (s: string): boolean => /\p{Script=Han}/u.test(s);

/** Words that say what kind of company it is, not which one. */
const LEGAL = new Set([
  "inc", "incorporated", "corp", "corporation", "co", "company", "llc", "lp", "llp", "lllp", "ltd", "limited", "plc",
]);

/** Lower-case words of a name: accents, punctuation and a trailing "/NY/" state mark dropped. */
export function nameWords(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\/\s*[a-z]{2,3}\s*\/?\s*$/, "")
    .replace(/&/g, " and ")
    .replace(/[.'’·・]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * What two spellings of ONE name have in common: case, punctuation, spacing and
 * the legal form do not matter ("Berkshire Hathaway" = "BERKSHIRE HATHAWAY INC").
 * Every other word does: "Citadel" is not "Citadel Advisors LLC".
 */
export function nameKey(name: string): string {
  let w = nameWords(name);
  if (w.length > 1 && w[0] === "the") w = w.slice(1);
  for (;;) {
    if (w.length > 2 && w[w.length - 2] === "l" && w[w.length - 1] === "p") w = w.slice(0, -2); // "HARRIS ASSOCIATES L P"
    else if (w.length > 1 && LEGAL.has(w[w.length - 1])) w = w.slice(0, -1);
    else return w.join("");
  }
}

const sameName = (key: string, names: Array<string | undefined>) => names.some((n) => !!n && nameKey(n) === key);

/** `name` without punctuation and its legal form: what a search that matches text literally should be asked for. */
export function searchWords(name: string): string {
  const w = name.normalize("NFKC").replace(/[.'’]/g, "").split(/[^\p{L}\p{N}&]+/u).filter((x) => x && x !== "&");
  while (w.length > 1 && LEGAL.has(w[w.length - 1].toLowerCase())) w.pop();
  return w.join(" ");
}

/**
 * Investors of the site that carry exactly this name: the person's, the slug or a reviewed alias. NOT the firm: the
 * site prints it shortened ("Gabelli", "Atlantic"), and other filers answer to the same word (siteInvestorsByFirm).
 */
export function siteInvestors(site: SiteNames | null, input: string): SiteInvestor[] {
  const key = nameKey(input);
  if (!site || !key) return [];
  return site.investors.filter((g) => sameName(key, [g.name, g.alt, g.slug, ...(ALIASES[g.slug] ?? [])]));
}

/** Investors whose firm the site prints as this name. A short name: the caller has to check who else carries it. */
export function siteInvestorsByFirm(site: SiteNames | null, input: string): SiteInvestor[] {
  const key = nameKey(input);
  if (!site || !key) return [];
  return site.investors.filter((g) => sameName(key, [g.firm, g.firmEn]));
}

/** Members of Congress on the site that carry exactly this name. An alias works for a member the list does not hold today. */
export function siteMembers(site: SiteNames | null, input: string): SiteMember[] {
  const key = nameKey(input);
  if (!key) return [];
  const hit = (site?.members ?? []).filter((m) => sameName(key, [m.name, m.filed, m.slug, ...(ALIASES[m.slug] ?? [])]));
  if (hit.length > 0) return hit;
  const investorSlugs = new Set((site?.investors ?? []).map((g) => g.slug));
  return Object.entries(ALIASES)
    .filter(([slug, also]) => site && !investorSlugs.has(slug) && sameName(key, also))
    .map(([slug]) => ({ slug, name: slug }));
}

/** Words an issuer name carries about the security, not the company ("NVIDIA Corp Com", "Alphabet Inc Class A"). */
function companyKey(name: string): string {
  return nameKey(
    name
      .replace(/\s+(com|common|new|adr|ads|sponsored|ord|shs|stock|cl(ass)?\s+[a-c])\b\.?/gi, " ")
      .replace(/(\p{Script=Han})\s+[A-C]$/u, "$1"),
  );
}

/** Stocks of the site whose company name is exactly the input ("英伟达", "Apple"); several for several share classes. */
export function siteTickersByName(site: SiteNames | null, input: string): SiteTicker[] {
  const key = companyKey(input);
  if (!site || !key) return [];
  return site.tickers.filter((t) => companyKey(t.name) === key || companyKey(t.issuer) === key || nameKey(t.name) === key);
}

/** "Li Lu (李录)", or the one name there is. */
export const personLabel = (g: SiteInvestor): string => (g.alt ? `${g.alt} (${g.name})` : g.name);
