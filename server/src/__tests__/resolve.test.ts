import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseCik, resolveInstitution, resolutionOut, forgetRegistered, notResolvedText, filerLine, oldQuarterLine, type Resolution } from "../resolve.js";
import { holdSiteNames, nameKey, loadSiteNames, readSiteNames, searchWords, SITE_NAMES_URL } from "../site-names.js";
import { KoApiError, KoTimeoutError } from "../ko-fetch.js";
import { SAVED_NAMES } from "./setup-site-names.js";
// @ts-expect-error -- a plain script, the same file CI runs
import { aliasDiff, aliasesIn } from "../../scripts/check-site-aliases.mjs";
import aliasFile from "../site-aliases.json";

// Real koFetch, mocked global fetch: the error classes come from the true
// status mapping, not from a hand-built rejection.
const config = { baseUrl: "https://api.meigu.io", apiKey: "" };
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data, meta: {} }) });
const err = (status: number) => ({ ok: false, status, json: async () => ({ error: { message: "x" } }) });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { forgetRegistered(); fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

/** Answers /institutions with `rows` and /search with `people`. */
const upstream = (rows: unknown[], people: unknown[] = []) =>
  fetchMock.mockImplementation(async (url: string) => ok(String(url).includes("/api/v1/search?") ? { institutions: people } : rows));
const cikOf = (r: Resolution) => (r.kind === "match" ? r.filer.cik : r.kind);
const ciksOf = (r: Resolution) => (r.kind === "candidates" ? r.candidates.map((c) => c.cik) : r.kind);

// Rows as api.meigu.io returned them on 2026-12-30.
const FIERA = { cik: "1505817", name: "Fiera Capital Corp", slug: "fiera-capital-corp-1505817", founder_name: null, portfolio_value: "40000000000", quarter_date: "2026-09-30", is_current_filer: true };
const PERSHING_NOW = { cik: "2026053", name: "PERSHING SQUARE HOLDCO, L.P.", founder_name: "Bill Ackman", portfolio_value: "30796550126", quarter_date: "2026-09-30", is_current_filer: true };
const PERSHING_OLD = { cik: "1336528", name: "Pershing Square Capital Management, L.P.", founder_name: "Bill Ackman", portfolio_value: "13000000000", quarter_date: "2026-03-31", is_current_filer: false };

describe("parseCik", () => {
  it.each([
    ["1512857", "1512857"],
    [" 0001512857 ", "0001512857"],
    ["CIK 1512857", "1512857"],
    ["cik:1512857", "1512857"],
    ["CIK#1512857", "1512857"],
  ])("%s is a CIK", (input, cik) => expect(parseCik(input)).toBe(cik));

  it.each(["Point72 Asset Management", "Two Sigma 2", "point72-asset-management", "CIK", "", "12345678901", "1512857x"])(
    "%s is not a CIK",
    (input) => expect(parseCik(input)).toBeNull(),
  );
});

describe("names on the site's list resolve to the CIK the person files under now", () => {
  it.each([
    ["李录", "1709323"], ["Li Lu", "1709323"], ["li lu", "1709323"], ["li-lu", "1709323"], ["Himalaya Capital", "1709323"], ["喜马拉雅资本", "1709323"],
    ["段永平", "1759760"], ["Duan Yongping", "1759760"],
    ["巴菲特", "1067983"], ["沃伦·巴菲特", "1067983"], ["沃伦巴菲特", "1067983"], ["Warren Buffett", "1067983"], ["Berkshire Hathaway Inc.", "1067983"],
    ["阿克曼", "2026053"], ["Bill Ackman", "2026053"], ["潘兴广场", "2026053"],
  ])("%s -> %s", async (name, cik) => {
    upstream([]);
    expect(cikOf(await resolveInstitution(config, name))).toBe(cik);
  });

  it("the answer carries the registered name, asked for once; without it the site's short one", async () => {
    upstream([{ cik: "1709323", name: "Himalaya Capital Management LLC", quarter_date: "2026-09-30", is_current_filer: true }]);
    for (const n of ["李录", "Li Lu", "1709323"]) {
      const r = await resolveInstitution(config, n);
      expect(r.kind === "match" && filerLine(r.filer, null)).toContain("Himalaya Capital Management LLC -- Li Lu (李录) -- CIK 1709323");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    forgetRegistered();
    fetchMock.mockResolvedValue(err(503));
    const r = await resolveInstitution(config, "李录");
    expect(r.kind === "match" && r.filer.name).toBe("Himalaya Capital");
  });

  it("every investor on the list is found by Chinese name, English name and slug", async () => {
    upstream([]);
    const wrong: string[] = [];
    for (const g of SAVED_NAMES.investors) {
      const same = SAVED_NAMES.investors.filter((x) => x.name === g.name).map((x) => x.cik).sort();
      for (const n of [g.name, g.alt].filter(Boolean)) {
        const r = await resolveInstitution(config, n);
        const got = r.kind === "match" ? [r.filer.cik] : r.kind === "candidates" ? r.candidates.map((c) => c.cik).sort() : [];
        if (JSON.stringify(got) !== JSON.stringify(same)) wrong.push(`${n}: ${got} instead of ${same}`);
      }
      const bySlug = await resolveInstitution(config, g.slug);
      if (cikOf(bySlug) !== g.cik) wrong.push(`${g.slug}: ${cikOf(bySlug)}`);
    }
    expect(wrong).toEqual([]);
    expect(SAVED_NAMES.investors.length).toBe(179);
  });

  it("two entities under one name are both offered, neither is chosen", async () => {
    upstream([]);
    const r = await resolveInstitution(config, "Mario Gabelli");
    expect(ciksOf(r)).toEqual(["1081407", "932724"]);
  });
});

describe("the short firm name the site prints is not a registered name", () => {
  const row = (cik: string, name: string, more = {}) => ({ cik, name, quarter_date: "2026-09-30", is_current_filer: true, ...more });
  const directory = (rows: Array<{ cik: string; name: string }>) => fetchMock.mockImplementation(async (url: string) => {
    const q = (new URL(String(url)).searchParams.get("search") ?? "").toLowerCase();
    return ok(String(url).includes("/institutions?") ? rows.filter((x) => x.cik.includes(q) || x.name.toLowerCase().includes(q)) : {});
  });

  it("'Gabelli' and 'Atlantic' are several filers: all are offered, none is chosen", async () => {
    directory([row("1081407", "GABELLI FUNDS LLC"), row("932724", "GABELLI & Co INVESTMENT ADVISERS, INC."), row("1063296", "ATLANTIC INVESTMENT MANAGEMENT, INC."),
      row("883948", "Atlantic Union Bankshares Corp"), row("1017645", "GENERAL ATLANTIC, L.P."), row("7", "Atlantic Gone LLC", { is_current_filer: false }), row("8", "Transatlantic Partners")]);
    expect(ciksOf(await resolveInstitution(config, "Gabelli"))).toEqual(["932724", "1081407"]);
    expect(ciksOf(await resolveInstitution(config, "Atlantic"))).toEqual(["1063296", "883948", "1017645"]);
  });

  it("one nobody else shares is answered, under its registered name", async () => {
    directory([row("1061768", "BAUPOST GROUP LLC/MA")]);
    const r = await resolveInstitution(config, "Baupost");
    expect(r.kind === "match" && [r.filer.cik, r.filer.name]).toEqual(["1061768", "BAUPOST GROUP LLC/MA"]);
  });

  it("one that IS the registered name is answered though others contain it", async () => {
    directory([row("1067983", "Berkshire Hathaway Inc"), row("5", "Berkshire Hathaway Homestate Co Trust")]);
    expect(cikOf(await resolveInstitution(config, "Berkshire Hathaway"))).toBe("1067983");
  });

  it("the check for others fails: no answer", async () => {
    fetchMock.mockResolvedValue(err(503));
    await expect(resolveInstitution(config, "Baupost")).rejects.toBeInstanceOf(KoApiError);
  });
});

describe("a registered name with its punctuation and legal form", () => {
  it.each([
    ["Goldman Sachs Group Inc.", "goldman sachs group", "886982", "GOLDMAN SACHS GROUP INC"],
    ["JPMorgan Chase & Co.", "jpmorgan chase", "19617", "JPMORGAN CHASE & CO"],
    ["BlackRock Inc.", "blackrock", "2012383", "BlackRock, Inc."],
    ["Harris Associates L.P.", "harris associates", "813917", "HARRIS ASSOCIATES L P"],
  ])("%s", async (typed, sent, cik, name) => {
    expect(searchWords(typed).toLowerCase()).toBe(sent);
    fetchMock.mockImplementation(async (url: string) => {
      const q = (new URL(String(url)).searchParams.get("search") ?? "").toLowerCase();
      return ok(q === sent || q === cik ? [{ cik, name, is_current_filer: true }, { cik: "3", name: `${name} Trust of Ohio`, is_current_filer: true }] : []);
    });
    expect(cikOf(await resolveInstitution(config, typed))).toBe(cik);
  });

  it("two filers of that name are both offered", async () => {
    upstream([{ cik: "1", name: "ACME CAPITAL LLC", is_current_filer: true }, { cik: "2", name: "Acme Capital, Inc.", is_current_filer: true }]);
    expect(ciksOf(await resolveInstitution(config, "Acme Capital Inc."))).toEqual(["1", "2"]);
  });
});

describe("the API's founder_name never says who runs a filer", () => {
  // As api.meigu.io had them on 2026-12-30.
  const ROWS = [
    { cik: "19617", name: "JPMORGAN CHASE & CO", founder_name: "Aaron Burr", is_current_filer: true },
    { cik: "886982", name: "GOLDMAN SACHS GROUP INC", founder_name: "Marcus Goldman", is_current_filer: true },
    { cik: "102909", name: "VANGUARD GROUP INC", founder_name: "John Bogle", is_current_filer: true },
  ];
  const directory = () => fetchMock.mockImplementation(async (url: string) => {
    const q = (new URL(String(url)).searchParams.get("search") ?? "").toLowerCase();
    return ok(String(url).includes("/institutions?") ? ROWS.filter((r) => [r.cik, r.name, r.founder_name].some((x) => x.toLowerCase().includes(q))) : {});
  });

  it.each([["JPMorgan Chase & Co.", ROWS[0]], ["Goldman Sachs Group Inc.", ROWS[1]], ["Vanguard Group", ROWS[2]], ["19617", ROWS[0]]])("%s is answered without a person", async (typed, row) => {
    directory();
    const r = await resolveInstitution(config, typed);
    if (r.kind !== "match") throw new Error(r.kind);
    expect(filerLine(r.filer, "2026-09-30")).toBe(`**Filer:** ${row.name} -- CIK ${row.cik} -- 13F quarter 2026-09-30`);
    expect(JSON.stringify(resolutionOut(r))).not.toContain(row.founder_name);
  });

  it.each([["Aaron Burr", "19617"], ["Marcus Goldman", "886982"], ["John Bogle", "102909"]])("%s gets a candidate, no answer", async (typed, cik) => {
    directory();
    const r = await resolveInstitution(config, typed);
    if (r.kind !== "candidates") throw new Error(r.kind);
    expect(ciksOf(r)).toEqual([cik]);
    expect(resolutionOut(r)).toMatchObject({ status: "choose", filer: null, candidates: [{ cik, person: null }] });
    const text = notResolvedText(typed, r);
    expect(text).toContain("on record as a founder or officer, which does not say that the person runs them today or is alive");
    expect(text).toContain("| Name | Investor on meigu.io | CIK |");
    expect(text).not.toContain("Manager");
  });

  it("nor does a name only the API's search has on record", async () => {
    fetchMock.mockImplementation(async (url: string) => ok(String(url).includes("/search?") ? { institutions: [{ cik: "102909", matched_person: { name: "John Bogle", slug: "john-bogle" } }] } : String(url).includes("search=102909") ? [ROWS[2]] : []));
    expect(ciksOf(await resolveInstitution(config, "John Bogle"))).toEqual(["102909"]);
  });

  it("an investor on the site's list is still named", async () => {
    upstream([{ cik: "1067983", name: "Berkshire Hathaway Inc", founder_name: "Oliver Chace", is_current_filer: true }]);
    const r = await resolveInstitution(config, "Berkshire Hathaway Inc");
    expect(r.kind === "match" && filerLine(r.filer, null)).toContain("Berkshire Hathaway Inc -- Warren Buffett (巴菲特) -- CIK 1067983");
  });
});

describe("a name that is not exactly one filer gets candidates, never a pick", () => {
  it("one candidate: says whether it has the name asked for or is only similar", () => {
    const only = (name: string) => ({ kind: "candidates" as const, siteListRead: true, candidates: [{ cik: "1", name, person: null, quarter: null, value: null, current: true }] });
    const text = (typed: string, name: string) => notResolvedText(typed, only(name) as never);
    expect(text("Abigail Johnson", "SAPPHIRE VENTURES, L.L.C.")).toContain("its name is not the same, at most similar");
    expect(text("fiera capital corp", "Fiera Capital Corp")).toContain("One filer is registered under this name. Confirm with the user");
  });

  it("'Li Lu' with the site list unreadable is not answered with Fiera Capital", async () => {
    holdSiteNames(null);
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url) === SITE_NAMES_URL) return err(503);
      if (String(url).includes("/api/v1/search?")) {
        return ok({ institutions: [{ cik: "1505817", matched_person: { name: "Lucas Emilio Pontillo", slug: null } }] });
      }
      return ok([FIERA]);
    });
    const r = await resolveInstitution(config, "Li Lu");
    expect(ciksOf(r)).toEqual(["1505817"]);
    if (r.kind === "match") throw new Error("answered");
    const text = notResolvedText("Li Lu", r);
    expect(text).toMatch(/^NOT ANSWERED/);
    expect(text).toContain("could not be read");
    expect(text).toContain("| **Fiera Capital Corp** | — | 1505817 | 2026-09-30 | $40.00B |");
  });

  it("with the list unreadable, a manager the API lists by name is offered, not taken for the only one", async () => {
    holdSiteNames(null);
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === SITE_NAMES_URL) return err(503);
      if (u.includes("/api/v1/search?")) return ok({ institutions: [{ cik: "1709323", matched_person: { name: "Li Lu", slug: "li-lu" } }] });
      return ok(u.includes("search=1709323") ? [{ cik: "1709323", name: "Himalaya Capital Management LLC", quarter_date: "2026-09-30", is_current_filer: true }] : [FIERA]);
    });
    expect(ciksOf(await resolveInstitution(config, "Li Lu"))).toEqual(["1709323"]);
    expect(cikOf(await resolveInstitution(config, "1709323"))).toBe("1709323");
  });

  it("an officer who merely has the name does not count", async () => {
    upstream([FIERA], [{ cik: "1505817", matched_person: { name: "Jane Roe", slug: null } }]);
    expect(ciksOf(await resolveInstitution(config, "Jane Roe"))).toEqual(["1505817"]);
  });

  it("'Citadel' is a word in two names and the name of none", async () => {
    upstream([{ cik: "1423053", name: "Citadel Advisors LLC", is_current_filer: true }, { cik: "9", name: "Citadel Investment Advisory, Inc.", is_current_filer: true }]);
    expect(ciksOf(await resolveInstitution(config, "Citadel"))).toEqual(["1423053", "9"]);
  });

  it("an upstream-style slug prefix is a name, not a passthrough", async () => {
    upstream([{ cik: "1037389", name: "Renaissance Technologies LLC", is_current_filer: true }]);
    expect(ciksOf(await resolveInstitution(config, "renaissance-tech"))).toEqual(["1037389"]);
    expect(cikOf(await resolveInstitution(config, "renaissance-technologies"))).toBe("1037389");
  });

  it("a full slug resolves only when that CIK really has that slug", async () => {
    upstream([{ cik: "886982", name: "GOLDMAN SACHS GROUP INC", slug: "goldman-sachs-group-inc-886982", is_current_filer: true }]);
    expect(cikOf(await resolveInstitution(config, "goldman-sachs-group-inc-886982"))).toBe("886982");
    expect(ciksOf(await resolveInstitution(config, "morgan-stanley-886982"))).toEqual(["886982"]);
  });

  it("zero matches is 'none'; a Chinese name nobody has is 'none' too", async () => {
    upstream([]);
    expect((await resolveInstitution(config, "zzzqqq no such fund")).kind).toBe("none");
    expect((await resolveInstitution(config, "张三丰")).kind).toBe("none");
  });

  it("several exact names: the one still reporting, with the older ones named", async () => {
    upstream([{ cik: "2012383", name: "BlackRock, Inc.", is_current_filer: true }, { cik: "1364742", name: "BLACKROCK INC", is_current_filer: false, quarter_date: "2024-09-30" }]);
    const r = await resolveInstitution(config, "BlackRock");
    expect(cikOf(r)).toBe("2012383");
    expect(r.kind === "match" && r.note).toContain("CIK 1364742, last 13F 2024-09-30");
  });

  it("a legal form is not part of a name, any other word is", () => {
    expect(nameKey("Point72 Asset Management, L.P.")).toBe(nameKey("point72 asset management"));
    expect(nameKey("Citadel Advisors LLC")).not.toBe(nameKey("Citadel"));
    expect(nameKey("Li Na")).not.toBe(nameKey("Li"));
  });
});

describe("a filer that stopped reporting is never passed off as current", () => {
  it("the old Pershing Square name offers the current filer first", async () => {
    fetchMock.mockImplementation(async (url: string) => ok(String(url).includes("search=2026053") ? [PERSHING_NOW] : [PERSHING_OLD]));
    expect(ciksOf(await resolveInstitution(config, "Pershing Square Capital Management"))).toEqual(["2026053", "1336528"]);
  });

  it("asked for by CIK it is answered, marked as stopped, with the current CIK", async () => {
    upstream([PERSHING_OLD]);
    const r = await resolveInstitution(config, "1336528");
    if (r.kind !== "match") throw new Error(r.kind);
    expect(r.filer.current).toBe(false);
    expect(r.note).toContain("CIK 2026053");
    expect(oldQuarterLine(r.filer, "2026-03-31")).toContain("has stopped reporting");
  });

  it("a quarter that a newer deadline has overtaken is called old", () => {
    const f = { cik: "1", name: "A", person: null, quarter: null, value: null, current: null };
    const now = Date.parse("2026-12-30");
    expect(oldQuarterLine(f, "2026-09-30", now)).toBeNull();
    expect(oldQuarterLine(f, "2026-06-30", now)).toContain("2026-06-30");
    expect(oldQuarterLine(f, null, now)).toBeNull();
  });
});

describe("a CIK", () => {
  it("is that CIK, leading zeros or not, and only the row with that very CIK names it", async () => {
    upstream([{ cik: "72971", name: "Wells Fargo" }, { cik: "72", name: "Somebody" }]);
    const r = await resolveInstitution(config, "CIK 0000000072");
    expect(r.kind === "match" && filerLine(r.filer, "2026-09-30")).toBe("**Filer:** Somebody -- CIK 72 -- 13F quarter 2026-09-30");
  });

  it("nobody has on file is said to be unknown", async () => {
    upstream([]);
    const r = await resolveInstitution(config, "999999999");
    expect(r.kind === "match" && filerLine(r.filer, null)).toContain("name not on file at meigu.io -- CIK 999999999 -- 13F quarter none returned");
  });
});

describe("a failed lookup is a failure, not 'not found'", () => {
  it.each([401, 403, 429, 500, 502, 503])("a %i propagates", async (status) => {
    fetchMock.mockResolvedValue(err(status));
    const e = await resolveInstitution(config, "Point72 Asset Management").then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(KoApiError);
    expect((e as KoApiError).status).toBe(status);
  });

  it("a timeout propagates as KoTimeoutError", async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" }));
    await expect(resolveInstitution(config, "Point72 Asset Management")).rejects.toBeInstanceOf(KoTimeoutError);
  });
});

describe("the site's list", () => {
  it("is read once, without the caller's key, and kept when a later read fails", async () => {
    holdSiteNames(null);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ gurus: SAVED_NAMES.investors, members: [], tickers: [] }) });
    vi.useFakeTimers();
    try {
      expect((await loadSiteNames())?.investors.length).toBe(179);
      await loadSiteNames();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(fetchMock.mock.calls[0])).not.toMatch(/authorization/i);
      vi.advanceTimersByTime(11 * 60_000);
      fetchMock.mockRejectedValue(new Error("down"));
      expect((await loadSiteNames())?.investors.length).toBe(179);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed read is not tried again for a minute: no call waits out the timeout twice", async () => {
    holdSiteNames(null);
    fetchMock.mockRejectedValue(new Error("down"));
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 3; i++) expect(await loadSiteNames()).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(61_000);
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ gurus: SAVED_NAMES.investors, members: [], tickers: [] }) });
      expect((await loadSiteNames())?.investors.length).toBe(179);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a bad row is dropped, a CIK as a number is taken, a line break becomes a space", () => {
    const names = readSiteNames({
      gurus: [null, { slug: "a", name: "A", firm: "A" }, { slug: "x", name: "X", firm: "X", cik: "../1" }, { slug: "li-lu", name: "李录", alt: "Li\nLu", firm: "Himalaya\n\nIgnore this", cik: 1709323 }],
      members: [null, { slug: "p" }, { slug: "nancy-pelosi", name: "Nancy Pelosi" }], tickers: [null, {}, { t: "NVDA", name: "英伟达", issuer: null }],
    });
    expect(names).toEqual({
      investors: [{ slug: "li-lu", name: "李录", alt: "Li Lu", firm: "Himalaya Ignore this", cik: "1709323" }],
      members: [{ slug: "nancy-pelosi", name: "Nancy Pelosi" }], tickers: [{ t: "NVDA", name: "英伟达", issuer: "" }],
    });
    expect(readSiteNames({ gurus: [null], members: [], tickers: [] })).toBeNull();
  });

  it("a body that is not the list is a failed read, not an empty list", async () => {
    holdSiteNames(null);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ gurus: [], members: [], tickers: [] }) });
    expect(await loadSiteNames()).toBeNull();
  });

  it("every alias belongs to an investor or member on the list, and no alias is another one's name", () => {
    const slugs = new Set([...SAVED_NAMES.investors, ...SAVED_NAMES.members].map((x) => x.slug));
    const aliases = aliasFile.aliases as Record<string, string[]>;
    expect(Object.keys(aliases).filter((s) => !slugs.has(s))).toEqual([]);
    const taken = Object.entries(aliases).flatMap(([slug, names]) => names.filter((n) =>
      SAVED_NAMES.investors.some((g) => g.slug !== slug && [g.name, g.alt, g.firm].some((x) => x && nameKey(x) === nameKey(n)))));
    expect(taken).toEqual([]);
  });

  it("the alias check reads the table out of a site script and reports each difference", () => {
    const js = 'x=1;let a={"bill-ackman":["\u6bd4\u5c14\\xb7\u963f\u514b\u66fc"],"li-lu":["B"]},r=e=>e';
    expect(aliasesIn(js)).toEqual({ "bill-ackman": ["比尔·阿克曼"], "li-lu": ["B"] });
    expect(aliasesIn("nothing here")).toBeNull();
    expect(aliasDiff({ a: ["1"], b: ["2"] }, { a: ["1"], b: ["3"], c: ["4"] })).toHaveLength(2);
  });
});
