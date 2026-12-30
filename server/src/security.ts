/**
 * Which company does a "ticker" argument mean?
 *
 * The stock routes answer whatever symbol they are sent, so a company name or a
 * symbol that changed hands came back as an answer about something else, or as
 * "no data": FORD is Forward Industries' former symbol (Ford Motor is F), FB is
 * an ETF now, BRKB has no price under that spelling. The rule here:
 *   - a listed symbol, or the exact company name of ONE listed symbol, resolves,
 *     and the answer names the company;
 *   - a name that fits several symbols, or only resembles one, is refused with
 *     the candidates.
 */
import { koFetch, KoApiError, type KoConfig } from "./ko-fetch.js";
import type { ToolResultLike } from "./tool-def.js";
import { hasWholeWords } from "./person-match.js";
import { hasHan, loadSiteNames, nameKey, siteTickersByName, type SiteTicker } from "./site-names.js";

interface SearchStockRow { ticker: string; name: string | null; former_ticker?: string | null }

export interface Security {
  /** Upper case, with a hyphen before a share class ("BRK-B"): the spelling the stock routes share. */
  ticker: string;
  /** No separator ("BRKB"): the spelling SEC's fails-to-deliver file uses. */
  bare: string;
  company: string | null;
  /** What the caller typed, when it was a name and not the symbol. */
  from: string | null;
  /** Another company the caller may have meant by the same letters. */
  caution?: string;
}

type SecurityResult = { ok: true; security: Security } | { ok: false; refusal: ToolResultLike };

const SYMBOL = /^[A-Z0-9]{1,6}(?:[.\-/][A-Z0-9]{1,3})?$/;
/** No US symbol is this long without a share-class separator: "COSTCO" is a name. */
const TOO_LONG = 6;
/** Share classes people type without the separator, which the price and profile routes need. */
const BARE_CLASS = new Set(["BRKA", "BRKB", "BFA", "BFB", "HEIA", "LENB", "MOGA", "MOGB", "CWENA"]);

const bareOf = (s: string) => s.toUpperCase().replace(/[.\-/]/g, "");

function security(symbol: string, company: string | null, from: string | null): Security {
  const up = symbol.trim().toUpperCase();
  const ticker = BARE_CLASS.has(up) ? `${up.slice(0, -1)}-${up.slice(-1)}` : up.replace(/[./]/g, "-");
  return { ticker, bare: bareOf(up), company, from };
}

const siteCompany = (t: SiteTicker) => (hasHan(t.name) ? `${t.issuer} (${t.name})` : t.name);

function refuse(input: string, candidates: Array<{ ticker: string; company: string | null; why?: string }>): SecurityResult {
  const text = candidates.length === 0
    ? `NOT ANSWERED: "${input}" is not a ticker symbol or an exact company name meigu.io knows. Use the search tool to find the ticker.`
    : [
        `NOT ANSWERED: "${input}" is not exactly one listed security, so no data is returned. Do not pick one for the user: ask which is meant, then call again with its ticker.`,
        "",
        "| Ticker | Company | Note |",
        "|--------|---------|------|",
        ...candidates.slice(0, 8).map((c) => `| **${c.ticker}** | ${(c.company ?? "—").replace(/\|/g, "/")} | ${c.why ?? "similar name"} |`),
      ].join("\n");
  return { ok: false, refusal: { isError: true, content: [{ type: "text", text }] } };
}

export async function resolveSecurity(config: KoConfig, input: string): Promise<SecurityResult> {
  const raw = input.trim();
  const up = raw.toUpperCase();
  const isSymbol = SYMBOL.test(up);
  const site = await loadSiteNames();

  const listed = isSymbol ? site?.tickers.find((t) => bareOf(t.t) === bareOf(up)) : undefined;
  if (listed) return { ok: true, security: security(up, siteCompany(listed), null) };

  const byName = siteTickersByName(site, raw);
  // "谷歌" is two securities; so is any name the site lists under two symbols.
  if (byName.length > 1) return refuse(raw, byName.map((t) => ({ ticker: t.t, company: siteCompany(t), why: "one of its share classes" })));
  if (hasHan(raw)) {
    return byName.length === 1 ? { ok: true, security: security(byName[0].t, siteCompany(byName[0]), raw) } : refuse(raw, []);
  }

  let rows: SearchStockRow[];
  try {
    const found = await koFetch<{ stocks?: SearchStockRow[] }>(config, "/api/v1/search", { q: raw, limit: 10 });
    rows = Array.isArray(found?.stocks) ? found.stocks : [];
  } catch (e) {
    // A symbol can still be asked for by itself; the answer then says its
    // company is not on file. A NAME cannot be looked up without this.
    if (!isSymbol || !(e instanceof KoApiError)) throw e;
    rows = [];
  }
  const symbolRow = isSymbol ? rows.find((r) => bareOf(r.ticker) === bareOf(up)) : undefined;
  const named = byName.length === 1
    ? [{ ticker: byName[0].t, company: siteCompany(byName[0]) }]
    : rows.filter((r) => r !== symbolRow && nameKey(r.name ?? "") === nameKey(raw)).map((r) => ({ ticker: r.ticker, company: r.name }));

  const former = isSymbol ? rows.filter((r) => r !== symbolRow && r.former_ticker && bareOf(r.former_ticker) === bareOf(up)) : [];
  // Other companies with this very word in their name: "FORD" is typed for Ford Motor (F).
  const alike = rows.filter((r) => r !== symbolRow && !former.includes(r) && hasWholeWords(r.name ?? "", raw));
  const firstWord = (n: string | null) => nameKey((n ?? "").split(/[\s,]+/)[0]);
  const movedOn = symbolRow && former.find((r) => firstWord(r.name) === firstWord(symbolRow.name));
  if (former.length > 0 && (!symbolRow || movedOn)) {
    // Nobody trades under it now: the data stops where the company changed its symbol.
    return refuse(raw, [
      ...former.map((r) => ({ ticker: r.ticker, company: r.name, why: `used the symbol ${up} before` })),
      ...alike.map((r) => ({ ticker: r.ticker, company: r.name, why: "has this word in its name" })),
    ]);
  }
  if (symbolRow && named.length === 0) {
    const was = former.map((r) => `${r.name} (now ${r.ticker}) used this symbol before`);
    return { ok: true, security: { ...security(up, symbolRow.name, null), ...(was.length ? { caution: was.join("; ") } : {}) } };
  }
  if (symbolRow) return refuse(raw, [{ ticker: symbolRow.ticker, company: symbolRow.name, why: "has this symbol" }, ...named.map((n) => ({ ...n, why: "has this name" }))]);
  if (named.length === 1) return { ok: true, security: security(named[0].ticker, named[0].company, raw) };
  if (named.length > 1) return refuse(raw, named.map((n) => ({ ...n, why: "has this name" })));

  // A symbol with no company on file (an ETF, a delisted share): ask the route, and say so.
  if (isSymbol && !(up.length >= TOO_LONG && /^[A-Z0-9]+$/.test(up))) {
    const other = alike.slice(0, 3).map((r) => `${r.name} is ${r.ticker}`);
    return { ok: true, security: { ...security(up, null, null), ...(other.length ? { caution: other.join("; ") } : {}) } };
  }
  return refuse(raw, rows.map((r) => ({ ticker: r.ticker, company: r.name })));
}

/** Which security an answer is about: on every answer. */
export function securityLine(s: Security): string {
  const who = s.company ?? "company name not on file at meigu.io; check that this symbol is the security you mean";
  return `**Security:** ${s.ticker} -- ${who}${s.from ? ` (asked as "${s.from}")` : ""}${s.caution ? `. **Check:** ${s.caution}` : ""}`;
}
