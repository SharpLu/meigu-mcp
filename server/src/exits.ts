/**
 * Positions that ended: held in the previous 13F, absent from this one. The
 * holdings and holder lists carry only what is still held, so "what did they
 * sell?" used to be answered without the sales that went to zero.
 * The API lists them on its public routes with `action=CLEARED`.
 */
import { asEnvelope, koFetch, type KoConfig } from "./ko-fetch.js";
import { dec, int, str } from "./paging.js";
import { num } from "./format.js";

/** listed / none = answered; the others say why there is no answer. */
export type ExitStatus = "listed" | "none" | "no_previous_quarter" | "family_not_fully_listed" | "not_read";

export interface Exits<R> {
  status: ExitStatus;
  /** How many ended, when known: more than `rows` when the list was cut. */
  total: number | null;
  rows: R[] | null;
}

export interface PositionExit {
  /** other_security = the filing gave a value and no share count: a note or the like, never the common stock. */
  kind: "stock" | "other_security";
  cusip: string | null; ticker: string | null; issuer: string | null; quarter_date: string | null; previous_shares: string | null; previous_value: string | null;
  /** More than one filer (or line) reported it, so no one figure is given. */
  several_lines: boolean;
}
export interface HolderExit { cik: string | null; name: string | null; share_change: string | null }

const without = <R>(status: ExitStatus): Exits<R> => ({ status, total: null, rows: null });

/** Rows a call for the exits asks for; the API gives a caller without a key 25. */
const EXITS_PAGE = 100;

/** The quarter-end before this one: 2026-09-30 -> 2026-06-30. */
function quarterBefore(q: string): string {
  const d = new Date(`${q}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 0)).toISOString().slice(0, 10);
}

/**
 * The positions of one manager that ended this quarter.
 *
 * At family grain the API answers per member filer, and a stock one member
 * dropped may still be held by another. So the family's exits are the members'
 * minus what the family still holds, which needs its whole book on the page.
 */
export async function positionExits(config: KoConfig, a: {
  cik: string;
  single: boolean;
  ticker?: string;
  family: boolean;
  /** Tickers still held, and whether that is the whole book. */
  held: string[];
  wholeBook: boolean;
  /** Some of the family's filers have not filed this quarter yet. */
  partial: boolean;
  quarter: string | null;
  /** Every held row lacks a baseline: nothing can be compared. */
  noBaseline: boolean;
}): Promise<Exits<PositionExit>> {
  if (a.noBaseline) return without("no_previous_quarter");
  if (a.family && (!a.wholeBook || a.partial)) return without("family_not_fully_listed");
  const path = `/api/v1/holdings/${encodeURIComponent(a.cik)}`;
  const single = a.single ? "true" : undefined;
  try {
    const env = asEnvelope<Array<Record<string, unknown>>>(await koFetch<unknown>(config, path, {
      ticker: a.ticker, raw_share_classes: a.ticker ? "true" : undefined, single_entity: single, action: "CLEARED", page: 1, per_page: EXITS_PAGE,
    }, { envelope: true }));
    const got = Array.isArray(env.data) ? env.data : [];
    if (a.quarter && got.some((r) => str(r.quarter_date) !== a.quarter)) return without("not_read");
    const held = new Set(a.held);
    const byStock = new Map<string, PositionExit>();
    for (const r of got) {
      const ticker = str(r.ticker);
      const kind = num(r.prev_shares) === 0 && num(r.prev_value) > 0 ? "other_security" as const : "stock" as const;
      const row = {
        kind, cusip: str(r.cusip), ticker, issuer: str(r.name_of_issuer), quarter_date: str(r.quarter_date), 
        previous_shares: kind === "stock" ? dec(r.prev_shares) : null, previous_value: dec(r.prev_value), several_lines: false,
      };
      if (kind === "stock" && ticker && held.has(ticker)) continue;
      const key = kind === "stock" && ticker ? ticker : `${ticker} ${str(r.cusip) ?? str(r.name_of_issuer)}`;
      // Two lines of one stock (two filers of a family, two CUSIPs): filers of a family can
      // report the same shares, so the lines are not added up.
      byStock.set(key, byStock.has(key) ? { ...row, previous_shares: null, previous_value: null, several_lines: true } : row);
    }
    const all = int(env.meta.total_count) ?? got.length;
    const whole = all <= got.length;
    const rows = [...byStock.values()];
    const last = (r: PositionExit) => Number(r.kind !== "stock") * 2 + Number(!r.ticker);
    rows.sort((x, y) => last(x) - last(y) || (whole ? num(y.previous_value) - num(x.previous_value) : 0));
    if (rows.length > 0) return { status: "listed", total: whole ? rows.length : a.family ? null : all, rows };
    if (!whole) return without("not_read");
    // Nothing ended -- or there is no earlier filing to have ended from.
    const list = await koFetch<{ quarters?: Array<{ quarter_date?: string }>; latest_quarter?: string }>(config, path, { type: "quarters", single_entity: single });
    const quarter = a.quarter ?? str(list?.latest_quarter);
    if (!quarter || !Array.isArray(list?.quarters)) return without("not_read");
    return list.quarters.some((q) => q.quarter_date === quarterBefore(quarter)) ? { status: "none", total: 0, rows: [] } : without("no_previous_quarter");
  } catch {
    return without("not_read"); // the holdings stand; only this part is missing
  }
}

/** The filers of a stock that held it in their previous 13F and filed this quarter without it, biggest first. */
export async function holderExits(config: KoConfig, ticker: string, limit: number, noBaseline: boolean): Promise<Exits<HolderExit>> {
  if (noBaseline) return without("no_previous_quarter");
  try {
    const env = asEnvelope<{ data?: Array<Record<string, unknown>>; totalCount?: number }>(await koFetch<unknown>(
      config, `/api/v1/stock-holders/${encodeURIComponent(ticker)}`, { type: "holders", action: "CLEARED", sort: "change", page: 1, limit }, { envelope: true },
    ));
    const got = env.data?.data;
    if (!Array.isArray(got)) return without("not_read");
    const rows = got.filter((r) => r.action === "CLEARED").map((r) => ({ cik: str(r.cik), name: str(r.name), share_change: dec(r.share_change) }));
    if (rows.length !== got.length) return without("not_read");
    const total = int(env.data.totalCount) ?? rows.length;
    return { status: total > 0 ? "listed" : "none", total, rows };
  } catch {
    return without("not_read");
  }
}

/** What stands in the answer when there is no list to print. */
export function exitsText(status: Exclude<ExitStatus, "listed">, of: "position" | "holder"): string {
  switch (status) {
    case "none": return of === "position"
      ? "None: everything held last quarter is still held."
      : "None on file: no filer that held it last quarter filed this quarter without it.";
    case "no_previous_quarter": return "There is no previous quarter on file to compare with, so what was sold out is not known.";
    case "family_not_fully_listed": return "Not listed for this manager family: a stock one of its filers dropped may still be held by another. Pass entity='filer' for the filer's own list. Do not say that nothing was sold out.";
    case "not_read": return "This list could not be read just now. Do not say that nothing was sold out.";
  }
}

/** Why a position is gone is not in a 13F. */
export const EXIT_MEANS = "in the previous 13F, not in this one. Usually sold; a merger, a change of ticker, or an option or warrant that expired looks the same, and a 13F does not say which. Figures before count option lines too, so they can be calls or puts, not shares owned.";
