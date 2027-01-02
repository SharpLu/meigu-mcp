import { describe, it, expect, vi, beforeEach } from "vitest";
import { koFetch, upstreamMessage } from "../ko-fetch.js";

const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const errJson = (status: number, body: unknown) => ({ ok: false, status, json: async () => body });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

function calledUrl(): URL {
  return new URL(fetchMock.mock.calls[0][0] as string);
}
function calledHeaders(): Record<string, string> {
  return (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
}

describe("koFetch demo fallback", () => {
  it("uses ?demo=true and sends NO Authorization when apiKey is empty", async () => {
    fetchMock.mockResolvedValue(okJson({ data: [] }));
    await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "" }, "/api/v1/institutions", {});
    expect(calledUrl().searchParams.get("demo")).toBe("true");
    expect(calledHeaders().Authorization).toBeUndefined();
  });

  it("sends Authorization Bearer and NO demo when apiKey is present", async () => {
    fetchMock.mockResolvedValue(okJson({ data: [] }));
    await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_live_x" }, "/api/v1/institutions", {});
    expect(calledUrl().searchParams.get("demo")).toBeNull();
    expect(calledHeaders().Authorization).toBe("Bearer ko_live_x");
  });

  it("forwards params and skips undefined/empty", async () => {
    fetchMock.mockResolvedValue(okJson({ data: [] }));
    await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_x" }, "/api/v1/stocks", { page: 2, search: undefined, q: "" });
    const u = calledUrl();
    expect(u.searchParams.get("page")).toBe("2");
    expect(u.searchParams.has("search")).toBe(false);
    expect(u.searchParams.has("q")).toBe(false);
  });

  it("unwraps { data } automatically", async () => {
    fetchMock.mockResolvedValue(okJson({ data: [{ a: 1 }], meta: {} }));
    const r = await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_x" }, "/x");
    expect(r).toEqual([{ a: 1 }]);
  });

  it("returns the whole body when there is no data field", async () => {
    fetchMock.mockResolvedValue(okJson({ status: "ok" }));
    const r = await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_x" }, "/x");
    expect(r).toEqual({ status: "ok" });
  });
});

describe("koFetch error pass-through (no raw upstream body leaked)", () => {
  it.each([
    [401, "Authentication required"],
    [403, "Not open"],
    [404, "Not found"],
    [429, "Rate limit exceeded"],
    [500, "Upstream error"],
  ])("maps %i to a clean message", async (status, expected) => {
    fetchMock.mockResolvedValue(errJson(status, { error: { message: "" } }));
    await expect(koFetch({ baseUrl: "https://api.meigu.io", apiKey: "" }, "/x")).rejects.toThrow(
      new RegExp(`${status}.*${expected.replace(/[()]/g, "\\$&")}`)
    );
  });

  it("appends ko-api's structured error.message when provided", async () => {
    fetchMock.mockResolvedValue(errJson(400, { error: { message: "ticker is required" } }));
    await expect(koFetch({ baseUrl: "https://api.meigu.io", apiKey: "" }, "/x")).rejects.toThrow(/ticker is required/);
  });

  // ko-api's plan messages end in a link to a ko.io page meigu.io does not have.
  it.each([
    ["This endpoint requires a paid plan. Upgrade at https://ko.io/pricing/", ""],
    ["Missing or invalid API key. Get one at https://ko.io/console/keys/", "Missing or invalid API key."],
    ["Rate limit exceeded. free plan allows 200 requests/day. Upgrade at https://ko.io/pricing/", "Rate limit exceeded. This API key allows 200 requests/day."],
    ["Get a free API key at https://www.ko.io/console/keys/", ""],
    ["SEC did not publish: https://data.sec.gov/submissions/CIK1.json", "SEC did not publish: https://data.sec.gov/submissions/CIK1.json"],
    ["See https://meigu.io/methodology/ for coverage.", "See https://meigu.io/methodology/ for coverage."],
  ])("drops only the sentence that links to a ko.io page: %s", (raw, kept) => {
    expect(upstreamMessage(raw)).toBe(kept);
  });

  it("a 429 without a key says the allowance is shared and nothing was looked up; with a key it does not", async () => {
    fetchMock.mockResolvedValue(errJson(429, { error: { message: "Rate limit exceeded" } }));
    const ask = (apiKey: string) => koFetch({ baseUrl: "https://api.meigu.io", apiKey }, "/x").catch((e: Error) => e) as Promise<Error>;
    expect((await ask("")).message).toContain("do not report this as missing data");
    expect((await ask("k")).message).not.toContain("shared by everyone");
  });

  it("with a key: a stopped one and a used-up day are said in words, in Chinese and English, with what to do", async () => {
    const ask = () => koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_live_x" }, "/x").catch((e: Error) => e) as Promise<Error>;
    fetchMock.mockResolvedValue(errJson(401, { error: { code: "INVALID_API_KEY", message: "Invalid or revoked API key" } }));
    expect((await ask()).message).toMatch(/这把密钥已经停用.*https:\/\/meigu\.io\/ai\/mcp\/[\s\S]*This key was stopped/);
    fetchMock.mockResolvedValue(errJson(429, { error: { code: "RATE_LIMIT_EXCEEDED", message: "Rate limit exceeded. free plan allows 200 requests/day." } }));
    expect((await ask()).message).toMatch(/今天的次数用完了[\s\S]*00:00 UTC/);
    fetchMock.mockResolvedValue(errJson(429, { error: { code: "RATE_LIMIT_EXCEEDED", message: "Too many requests with this key in a short time. Please try again in 42 seconds." } }));
    expect((await ask()).message).toMatch(/42 秒后再试[\s\S]*in 42 seconds/);
  });

  it("with a key: a 429 never says the key is fine; for one the API does not know, it says what to do about it", async () => {
    const ask = async (message: string) => {
      fetchMock.mockResolvedValue(errJson(429, { error: { code: "RATE_LIMIT_EXCEEDED", message } }));
      return (await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "ko_live_x" }, "/x").catch((e: Error) => e) as Error).message;
    };
    const unknown = await ask("Too many unknown API keys. Please try again later."); // the API's own words (api-auth.ts)
    expect(unknown).toMatch(/现在没法核对这把密钥。刚建的，过一分钟再试.*没复制完整.*https:\/\/meigu\.io\/ai\/mcp\/[\s\S]*cannot be checked right now.*https:\/\/meigu\.io\/en\/ai\/mcp\//);
    expect(unknown).not.toMatch(/太快|Too many requests/);
    const busy = await ask("The service is busy. Please try again in a few minutes.");
    expect(busy).toMatch(/过一会儿再试[\s\S]*a little later/);
    for (const text of [unknown, busy]) expect(text).not.toMatch(/没有问题|不用换|is fine/);
  });

  it("replaces the website's sign-in sentence with what an MCP caller can do", async () => {
    fetchMock.mockResolvedValue(errJson(403, { error: { code: "SIGNIN_REQUIRED", message: "Sign in (free) to see more rows." } }));
    const err = await koFetch({ baseUrl: "https://api.meigu.io", apiKey: "" }, "/x").catch((e: Error) => e) as Error;
    expect(err.message).not.toContain("Sign in (free)");
    expect(err.message).toContain("with a key can send it (Authorization: Bearer <your key>)");
  });
});
