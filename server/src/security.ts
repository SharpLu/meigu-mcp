/**
 * Which company does a "ticker" argument mean?
 *
 * The stock routes answer whatever symbol they are sent, so a company name or a
 * symbol that changed hands came back as an answer about something else, or as
 * "no data": FORD is Forward Industries' former symbol (Ford Motor is F), FB is
 * an ETF now, BRKB has no price under that spelling. The rule here:
 *   - a listed symbol resolves, always, and the answer names its company and any
 *     other company called the same;
 *   - so does the exact company name of ONE listed symbol, when every list it is
 *     checked against could be read;
 *   - a name that fits several symbols, or only resembles one, is refused with
 *     the candidates.
 */
import { koFetch, KoApiError, KoTimeoutError, type KoConfig } from "./ko-fetch.js";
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

const SYMBOL = /^[A-Z0-9]{1,7}(?:[.\-/][A-Z0-9]{1,3})?$/;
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
        `NOT ANSWERED: "${input}" is not exactly one listed security, so no data is returned. ` +
          (candidates.length === 1
            ? "The one found is below: confirm with the user that it is the one meant, then call again with its ticker."
            : "Do not pick one for the user: ask which is meant, then call again with its ticker."),
        "",
        "| Ticker | Company | Note |",
        "|--------|---------|------|",
        ...candidates.slice(0, 8).map((c) => `| **${c.ticker}** | ${(c.company ?? "—").replace(/\|/g, "/")} | ${c.why ?? "similar name"} |`),
      ].join("\n");
  return { ok: false, refusal: { isError: true, content: [{ type: "text", text }] } };
}

/** "$AAPL", "NASDAQ:AAPL", full-width letters, "brk b": the same symbol, typed another way. */
function tidy(input: string): string {
  const s = input.normalize("NFKC").trim().replace(/^\$/, "").replace(/^(?:nasdaq|nyse|nysearca|nyse american|amex|arca|us)\s*:\s*/i, "");
  const spaced = /^([a-z]{1,5})\s+([a-c])$/i.exec(s);
  return spaced && BARE_CLASS.has((spaced[1] + spaced[2]).toUpperCase()) ? `${spaced[1]}-${spaced[2]}` : s.replace(/(\p{Script=Han})公司$/u, "$1");
}

/** The lookup did not work: a name cannot be settled, and an answer about "the only one left" would be a guess. */
function unavailable(input: string): SecurityResult {
  const text = `NOT ANSWERED: "${input}" could not be looked up just now, because one of the lists it has to be checked against did not answer. ` +
    "This says nothing about whether such a company or symbol exists. Try again in a minute; do not answer about another company instead.";
  return { ok: false, refusal: { isError: true, content: [{ type: "text", text }] } };
}

const isOutage = (e: unknown): boolean => e instanceof KoTimeoutError || (e instanceof KoApiError && e.status >= 500);

/** The search answers nothing below two letters, so F, T and C are asked for in the stock list. */
async function searchStocks(config: KoConfig, query: string): Promise<SearchStockRow[]> {
  if (query.length > 1) {
    const found = await koFetch<{ stocks?: SearchStockRow[] }>(config, "/api/v1/search", { q: query, limit: 10 });
    return Array.isArray(found?.stocks) ? found.stocks : [];
  }
  const found = await koFetch<Array<{ ticker: string; company_name?: string | null }>>(config, "/api/v1/stocks", { search: query, limit: 10 });
  return (Array.isArray(found) ? found : []).filter((r) => bareOf(r.ticker) === bareOf(query)).map((r) => ({ ticker: r.ticker, name: r.company_name ?? null }));
}

/** Does this symbol trade, though no company is on file for it (an ETF)? */
async function hasPrices(config: KoConfig, ticker: string): Promise<boolean> {
  const rows = await koFetch<unknown[]>(config, `/api/v1/stock-price/${encodeURIComponent(ticker)}`, { days: 30, per_page: 1 });
  return Array.isArray(rows) && rows.length > 0;
}

export async function resolveSecurity(config: KoConfig, input: string): Promise<SecurityResult> {
  const asked = input.trim();
  const raw = tidy(input);
  const up = raw.toUpperCase();
  const isSymbol = SYMBOL.test(up);
  const site = await loadSiteNames();
  const byName = siteTickersByName(site, raw).map((t) => ({ ticker: t.t, company: siteCompany(t) }));
  // A SYMBOL THAT EXISTS ALWAYS WINS over a company of that name: TEAM is Atlassian, though Team, Inc. (TISI) exists.
  // Who asks with a symbol a candidate list gave them has to get that symbol. The other company goes into the caution.
  const alsoNamed = (own: string, others: Array<{ ticker: string; company: string | null }>, more: string[] = []) => {
    const seen = new Set([bareOf(own)]);
    const parts = [...more, ...others.filter((o) => !seen.has(bareOf(o.ticker)) && seen.add(bareOf(o.ticker))).slice(0, 3)
      .map((o) => `${o.company ?? "another security"} has the symbol ${o.ticker} and is also called "${asked}"`)];
    return parts.length ? { caution: parts.join("; ") } : {};
  };

  const listed = isSymbol ? site?.tickers.find((t) => bareOf(t.t) === bareOf(up)) : undefined;
  if (listed) return { ok: true, security: { ...security(up, siteCompany(listed), null), ...alsoNamed(up, byName) } };

  if (hasHan(raw)) {
    if (!site) return unavailable(asked);
    if (byName.length === 1) return { ok: true, security: security(byName[0].ticker, byName[0].company, asked) };
    return refuse(asked, byName.map((t) => ({ ...t, why: "one of its share classes" })));
  }

  let rows: SearchStockRow[];
  try {
    rows = await searchStocks(config, BARE_CLASS.has(up) ? security(up, null, null).ticker : raw);
  } catch (e) {
    // The caller's own problems (key, plan, allowance) keep their message.
    if (!isOutage(e)) throw e;
    return unavailable(asked);
  }
  const symbolRow = isSymbol ? rows.find((r) => bareOf(r.ticker) === bareOf(up)) : undefined;
  const named = [
    ...byName,
    ...rows.filter((r) => r !== symbolRow && nameKey(r.name ?? "") === nameKey(raw)).map((r) => ({ ticker: r.ticker, company: r.name })),
  ].filter((n, i, all) => all.findIndex((x) => bareOf(x.ticker) === bareOf(n.ticker)) === i);

  const former = isSymbol ? rows.filter((r) => r !== symbolRow && r.former_ticker && bareOf(r.former_ticker) === bareOf(up)) : [];
  // Other companies with this very word in their name: "FORD" is typed for Ford Motor (F).
  const alike = rows.filter((r) => r !== symbolRow && !former.includes(r) && hasWholeWords(r.name ?? "", raw));
  const firstWord = (n: string | null) => nameKey((n ?? "").split(/[\s,]+/)[0]);
  const movedOn = symbolRow && former.find((r) => firstWord(r.name) === firstWord(symbolRow.name));
  const looksLikeSymbol = isSymbol && !(up.length >= TOO_LONG && /^[A-Z0-9]+$/.test(up));
  const was = former.map((r) => `${r.name} (now ${r.ticker}) used this symbol before`);
  // The search names a "former" symbol by the company data alone, and does not know that COPA is an ETF as well as
  // Copa Holdings (CPA). What decides is whether the symbol itself trades.
  const doubtful = former.length > 0 && (!symbolRow || movedOn);
  if (doubtful || (!symbolRow && named.length > 0 && looksLikeSymbol)) {
    let trades: boolean;
    try {
      trades = await hasPrices(config, up);
    } catch (e) {
      if (!isOutage(e)) throw e;
      return unavailable(asked);
    }
    if (trades) {
      const now = movedOn ? former.map((r) => `${r.name} is listed under ${r.ticker} too; look there if data here is missing or old`) : was;
      return { ok: true, security: { ...security(up, symbolRow?.name || null, null), ...alsoNamed(up, doubtful ? [] : named, now) } };
    }
    if (doubtful) {
      // Not a symbol any more: the data stops where the company changed it, and the row says so.
      return refuse(asked, [
        ...former.map((r) => ({ ticker: r.ticker, company: r.name, why: `used the symbol ${up} before` })),
        ...alike.map((r) => ({ ticker: r.ticker, company: r.name, why: "has this word in its name" })),
      ]);
    }
  }
  if (symbolRow) return { ok: true, security: { ...security(up, symbolRow.name || null, null), ...alsoNamed(up, named, was) } };
  if (named.length === 1 && site) return { ok: true, security: security(named[0].ticker, named[0].company, asked) };
  if (named.length > 0) return refuse(asked, named.map((n) => ({ ...n, why: site ? "has this name" : "has this name; not every list could be checked just now" })));

  // A symbol with no company on file (an ETF, a delisted share): ask the route, and say so. Six letters and more are
  // taken for a name, unless they trade (a few fund share classes are that long).
  if (looksLikeSymbol || (isSymbol && (await hasPrices(config, up)))) {
    const other = alike.slice(0, 3).map((r) => `${r.name} is ${r.ticker}`);
    return { ok: true, security: { ...security(up, null, null), ...(other.length ? { caution: other.join("; ") } : {}) } };
  }
  return refuse(asked, rows.map((r) => ({ ticker: r.ticker, company: r.name })));
}

/** Which security an answer is about: on every answer. */
export function securityLine(s: Security): string {
  const who = s.company ?? "company name not on file at meigu.io; check that this symbol is the security you mean";
  return `**Security:** ${s.ticker} -- ${who}${s.from ? ` (asked as "${s.from}")` : ""}${s.caution ? `${who.endsWith(".") && !s.from ? "" : "."} **Check:** ${s.caution}` : ""}`;
}
