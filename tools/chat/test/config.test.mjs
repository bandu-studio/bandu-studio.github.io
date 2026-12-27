import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("..", import.meta.url));
const NAME = "bandu-chat-selftest";
const FILE = `${DIR}wrangler.${NAME}.local.jsonc`;
const ID = "12345678-1234-1234-1234-123456789abc";
const GOOD = { name: NAME, "database-id": ID, domain: "chat-test.example.com", origin: "https://test.example.com" };
const run = (o) => spawnSync(process.execPath, ["make-config.mjs", ...Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v]))], { cwd: DIR, encoding: "utf8" });

describe("部署配置另出一份", () => {
  after(() => rmSync(FILE, { force: true }));

  test("好样本：名字、数据库、域名、网页来源都换掉，wrangler 读得懂", () => {
    const before = readFileSync(`${DIR}wrangler.jsonc`, "utf8");
    assert.equal(run(GOOD).status, 0);
    const c = JSON.parse(readFileSync(FILE, "utf8"));
    assert.equal(c.name, NAME);
    assert.deepEqual(c.d1_databases, [{ binding: "DB", database_name: NAME, database_id: ID }]);
    assert.deepEqual(c.routes, [{ pattern: "chat-test.example.com", custom_domain: true }]);
    assert.equal(c.vars.ALLOWED_ORIGIN, "https://test.example.com");
    assert.equal(c.vars.LIMIT_WAKE_PER_DAY, "300");
    assert.equal(c.vars.CHAT_CLOSED, JSON.parse(before.replace(/^\s*\/\/.*$/gm, "")).vars.CHAT_CLOSED, "开关跟着仓库里那份走");
    assert.equal(readFileSync(`${DIR}wrangler.jsonc`, "utf8"), before, "仓库里那份不动");
    const out = execFileSync(`${DIR}node_modules/.bin/wrangler`, ["deploy", "--dry-run", "--outdir", "dist/selftest", "-c", FILE], {
      cwd: DIR, encoding: "utf8", env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    });
    assert.ok(out.includes(NAME) && out.includes("https://test.example.com"), out);
    execFileSync("git", ["check-ignore", "-q", FILE], { cwd: DIR });
  });

  test("坏样本：缺项、占位编号、冒用正式的名字或域名、放行正式网页", () => {
    rmSync(FILE, { force: true });
    for (const bad of [
      { name: undefined }, { "database-id": undefined }, { domain: undefined }, { origin: undefined },
      { "database-id": "00000000-0000-0000-0000-000000000000" }, { "database-id": "abc" },
      { name: "bandu-chat" }, { domain: "chat.chunjuan.art" }, { origin: "https://bandu.studio" },
      { name: "Bad Name" }, { name: "../x" }, { domain: "https://x.example.com/" }, { origin: "https://x.example.com/" }, { whatever: "1" },
    ]) {
      const r = run({ ...GOOD, ...bad });
      assert.equal(r.status, 1, JSON.stringify(bad));
      assert.ok(r.stderr.length > 0);
    }
    assert.ok(!existsSync(FILE));
  });
});
