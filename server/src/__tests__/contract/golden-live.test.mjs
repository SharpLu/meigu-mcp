/** The real `golden-gate.mjs --live` as the deploy runs it, against a loopback server that names a version. */
import { describe, it, expect } from "vitest";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASE_COUNT } from "../../contract/cases.mjs";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

async function live(answer) {
  let calls = 0;
  const http = createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { "content-type": "application/json", "x-meigu-mcp-version": "v-new" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: answer }] } }));
  });
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const child = spawn(process.execPath, ["scripts/golden-gate.mjs", "--live", `http://127.0.0.1:${http.address().port}`, "--version", "v-new"],
    { cwd: SERVER_DIR, env: { ...process.env, GOLDEN_AGAIN_MS: "1" } });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  const code = await new Promise((r) => child.on("close", r));
  await new Promise((r) => http.close(r));
  return { code, out, calls };
}

describe("golden-gate.mjs --live", { timeout: 60_000 }, () => {
  it("a version that answers wrongly: asked twice, then exit 1 with every case counted once", async () => {
    const r = await live("something else");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("asking again");
    expect(r.out).toContain(`checked ${CASE_COUNT}/${CASE_COUNT} cases`);
    expect(r.out).toContain(`CONTRACT MOVED in ${CASE_COUNT} case(s)`);
    expect(r.calls).toBe(2 * CASE_COUNT);
  });
  it("ko-api's limit on every case: exit 3, nothing compared, not called a contract move", async () => {
    const r = await live("meigu.io API error (429): Rate limit exceeded");
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain(`checked 0/${CASE_COUNT} cases`);
    expect(r.out).not.toContain("CONTRACT MOVED");
  });
});
