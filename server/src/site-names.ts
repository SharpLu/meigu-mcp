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

/** Tests only: hold this list (or none, so the next call reads it). */
export function holdSiteNames(names: SiteNames | null): void {
  cached = names && { at: Date.now(), names };
}

export async function loadSiteNames(): Promise<SiteNames | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.names;
  try {
    // No API key goes to the site: this is a public file.
    const res = await fetch(SITE_NAMES_URL, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) {
      const j = (await res.json()) as { gurus?: SiteInvestor[]; members?: SiteMember[]; tickers?: SiteTicker[] };
      if (Array.isArray(j?.gurus) && j.gurus.length > 0 && Array.isArray(j.members) && Array.isArray(j.tickers)) {
        cached = { at: Date.now(), names: { investors: j.gurus, members: j.members, tickers: j.tickers } };
      }
    }
  } catch {
    // Unreachable or slow: fall through to the last list read, else null.
  }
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
  while (w.length > 1 && LEGAL.has(w[w.length - 1])) w = w.slice(0, -1);
  return w.join("");
}

const sameName = (key: string, names: Array<string | undefined>) => names.some((n) => !!n && nameKey(n) === key);

/** Investors of the site that carry exactly this name (person, firm, slug or alias). */
export function siteInvestors(site: SiteNames | null, input: string): SiteInvestor[] {
  const key = nameKey(input);
  if (!site || !key) return [];
  return site.investors.filter((g) => sameName(key, [g.name, g.alt, g.firm, g.firmEn, g.slug, ...(ALIASES[g.slug] ?? [])]));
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
