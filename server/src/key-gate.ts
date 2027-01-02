// A free key is needed to look anything up (2027-01). Connecting and the tool list stay open: claude.ai, ChatGPT and
// the desktop apps ask for both while the reader is still adding the server, and a refusal there reads as "broken
// server", not "needs a key". The refusal is an ordinary tool error, never an HTTP 401: a 401 starts an OAuth sign-in
// this server does not have, and the client then shows its own error instead of these words.
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { koFetch, type KoConfig } from "./ko-fetch.js";

export const KEY_PAGE = "https://meigu.io/ai/mcp/";
const KEY_PAGE_EN = "https://meigu.io/en/ai/mcp/";
const NOT_MISSING = "Nothing was looked up: tell the reader this, and do not answer from memory or report the data as missing.";

export const NO_KEY =
  `查 meigu.io 的数据现在要先有一把密钥，免费注册就能拿到：${KEY_PAGE} 。拿到以后按那一页的步骤填进来，再问一次。\n` +
  `meigu.io now needs a key before it looks anything up. It is free with an account: ${KEY_PAGE_EN} . Put it in as that page shows, then ask again.\n${NOT_MISSING}`;
export const NOT_A_KEY =
  `填进来的不是 meigu.io 的密钥。到 ${KEY_PAGE} 复制一把，重新填。\n` +
  `What was sent is not a meigu.io key. Copy one from ${KEY_PAGE_EN} and put it in again.\n${NOT_MISSING}`;
/** The API answered 401 to a key of the right shape: revoked, or a character lost on the way. */
export const DEAD_KEY =
  `这把密钥已经停用，或者没有复制完整。到 ${KEY_PAGE} 新建一把，换上再问。\n` +
  `This key was stopped, or was not copied whole. Create a new one at ${KEY_PAGE_EN} , replace it, and ask again.\n${NOT_MISSING}`;
/** 429 to a key: the account's day is used up. */
export const DAY_USED =
  `这个账号今天的次数用完了，北京时间早上 8 点重新算。\n` +
  `This account has used up today's requests; the count starts again at 00:00 UTC.\n${NOT_MISSING}`;

/**
 * 429 "Too many unknown API keys": the API does not know this key, and has stopped looking up unknown ones from this
 * network for a while. Nearly always a key not copied whole; now and then one made a moment ago.
 */
export const UNKNOWN_KEY =
  `现在没法核对这把密钥。刚建的，过一分钟再试；不是刚建的，多半没复制完整，到 ${KEY_PAGE} 重新复制或新建一把。\n` +
  `This key cannot be checked right now. If it was made just now, try again in a minute; if not, it was probably not copied whole: copy it again or create a new one at ${KEY_PAGE_EN} .\n${NOT_MISSING}`;
/** Any other 429: wait. Says nothing about the key, which the API may not have looked at. */
const slowDown = (detail: string): string => {
  const n = /in (\d+) seconds?/.exec(detail)?.[1];
  return `问得太快了，${n ? `${n} 秒后` : "过一会儿"}再试。\nToo many requests in a short time; try again ${n ? `in ${n} seconds` : "a little later"}.\n${NOT_MISSING}`;
};
/** What a caller with a key is told on a 429. `detail`: the API's own sentence. */
export const limitWords = (detail: string): string =>
  /per day|\/day/.test(detail) ? DAY_USED : /unknown API keys/i.test(detail) ? UNKNOWN_KEY : slowDown(detail);

/** Every tools/call answers `text` and asks the API nothing. Call it after the tools are registered. */
export function refuseCalls(server: McpServer, text: string): void {
  server.server.setRequestHandler(CallToolRequestSchema, () => ({ isError: true, content: [{ type: "text", text }] }));
}

/**
 * A key that looks like one may be stopped or made up, and only the API can tell. Most tools ask it for rows, and a bad
 * key ends there with a 401. Two kinds of answer do not: GET /api/v1/eu/markets is open to everyone, whatever key comes
 * with it, and some names are settled from the list this Worker holds. So an answer given before the API accepted the
 * key waits for one small request that does need it, and is dropped if that fails for any reason. The other tools pay
 * nothing for it.
 */
export function checkKeyBeforeAnswering(server: McpServer, config: KoConfig): void {
  const register = server.registerTool.bind(server) as (name: string, about: unknown, run: unknown) => unknown;
  const checked = (run: (...a: unknown[]) => Promise<{ isError?: boolean }>) => async (...a: unknown[]) => {
    const answer = await run(...a);
    if (!config.key?.accepted) await koFetch(config, KEYED_PATH, { per_page: 1 }); // throws: that is the answer then
    return answer;
  };
  server.registerTool = ((name: string, about: unknown, run: never) => register(name, about, checked(run))) as never;
}
/** Needs a key, answers from the API's memory. */
const KEYED_PATH = "/api/v1/institutions";
