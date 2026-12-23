// 名单和服务器规则：生成结果对得上，再到隔离的网络命名空间里端到端测。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { render, renderTraefik } from "../scripts/build-server.mjs";
import { collapse, makeMatcher } from "../src/cidr.js";
import { AGENTS, ASNS, MESSAGE, PHASED_OUT } from "../src/rules.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const list = JSON.parse(readFileSync(join(root, "src/blocklist.json"), "utf8"));

/** get-test-tools.sh 解包出来的程序要带上它的库目录。 */
function testEnv() {
  const env = { ...process.env };
  const libs = join(root, ".tools/root/usr/lib");
  if (existsSync(libs)) env.LD_LIBRARY_PATH = [...readdirSync(libs).map((d) => join(libs, d)), env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  return env;
}

test("内置名单：合并结果和各来源一致", () => {
  assert.deepEqual(list.merged, collapse(Object.values(list.sources).flatMap((s) => s.prefixes)));
  assert.equal(list.mergedCount, list.merged.length);
  assert.deepEqual(list.asns, ASNS);
  assert.equal(list.sources.registry.prefixes.length, 23);
  const hit = makeMatcher(list.merged);
  for (const ip of [...PHASED_OUT, "209.249.57.0", "209.249.57.255"]) assert.equal(hit(ip), false, ip);
  for (const [name, s] of Object.entries(list.sources)) assert.ok(s.url && s.date, `${name} 要写来源和日期`);
});

test("server/ 下的规则和名单同步", () => {
  for (const [path, text] of Object.entries(render())) assert.equal(readFileSync(join(root, path), "utf8"), text, `${path} 过期，跑 npm run build-server`);
});

test("仓库里的服务器规则不写真实机器", () => {
  for (const text of Object.values(render())) assert.doesNotMatch(text, /\/home\/|\/workspace|bandu\.studio:\d|set_real_ip_from \d/);
});

// 网站的 robots.txt 和页面脚本列七个。Worker 和服务器规则少两个，原因见 src/rules.js
const SITE_AGENTS = ["ClaudeBot", "Claude-User", "Claude-SearchBot", "Claude-Agent", "Claude-Web", "Claude-Code", "anthropic-ai"];

test("浏览器标识和那句话，各处一致", () => {
  assert.deepEqual(AGENTS, SITE_AGENTS.filter((a) => a !== "Claude-User" && a !== "Claude-Code"));
  const read = (p) => readFileSync(join(root, "../..", p), "utf8");
  const py = read("tools/site_nav.py");
  assert.deepEqual([...py.match(/BLOCKED_AGENTS = \(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]), SITE_AGENTS);
  assert.ok(py.includes(`BLOCKED_MESSAGE = "${MESSAGE}"`));
  assert.deepEqual([...read("robots.txt").matchAll(/^User-agent: (.+)$/gm)].map((m) => m[1]).filter((a) => a !== "*"), SITE_AGENTS);
});

/** 先看环境变量，再看 PATH，最后看 scripts/get-test-tools.sh 解包的目录。 */
function find(env, name) {
  const local = join(root, ".tools/root/usr/sbin", name);
  const dirs = [...(process.env.PATH ?? "").split(delimiter), "/usr/sbin", "/sbin"];
  return process.env[env] ?? dirs.map((d) => join(d, name)).find((p) => existsSync(p)) ?? (existsSync(local) ? local : null);
}

test("traefik 和 nginx 两份的浏览器标识、网段一致", () => {
  const out = render();
  const nginx = out["server/nginx/bandu-block-http.conf"];
  const traefik = out["server/traefik/bandu-block.yml"];
  assert.equal(traefik.match(/\(\?i\)\(([^)]*)\)/)[1], nginx.match(/"~\*\(([^)]*)\)" 1;/)[1]);
  const inNginx = [...nginx.matchAll(/^    (\S+\/\d+) 1;$/gm)].map((m) => m[1]);
  const inTraefik = traefik.match(/ClientIP\(([^)]*)\)/)[1].split(", ").map((p) => p.slice(1, -1));
  assert.deepEqual(inTraefik, inNginx);
});

test("traefik 生成参数：默认拦全部域名，不写 certResolver", () => {
  const base = renderTraefik()["bandu-block.yml"];
  assert.match(base, /^\{\{- \$domains := list \}\}$/m);
  assert.doesNotMatch(base, /certResolver/);
  assert.match(renderTraefik({ domains: ["example.com", "www.example.com"] })["bandu-block.yml"], /\$domains := list "example\.com" "www\.example\.com" /);
  for (const bad of [{ domains: ["a b"] }, { domains: ['x"}}'] }, { http: [], https: [] }, { port: 0 }, { priority: 1.5 }]) {
    assert.throws(() => renderTraefik(bad), /参数不对/, JSON.stringify(bad));
  }
});

test("网络命名空间里端到端", (t) => {
  const bins = { NFT_BIN: find("NFT_BIN", "nft"), NGINX_BIN: find("NGINX_BIN", "nginx"), CADDY_BIN: find("CADDY_BIN", "caddy") };
  const missing = Object.entries(bins).filter(([, p]) => !p).map(([k]) => k);
  const userns = spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "true"]).status === 0;
  if (missing.length || !userns) return t.skip(`没测：${missing.length ? `缺 ${missing.join("、")}` : "这台机器建不了网络命名空间"}`);

  const env = { ...testEnv(), ...bins };
  const r = spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "python3", "test/server/netns_test.py"], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 50_000,
  });
  t.diagnostic(r.stdout.trim());
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});

test("网络命名空间里端到端：traefik", (t) => {
  const local = join(root, ".tools/traefik/traefik");
  const traefik = process.env.TRAEFIK_BIN ?? (existsSync(local) ? local : null);
  const openssl = spawnSync("openssl", ["version"]).status === 0;
  const userns = spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "true"]).status === 0;
  const missing = [!traefik && "TRAEFIK_BIN", !openssl && "openssl"].filter(Boolean);
  if (missing.length || !userns) return t.skip(`没测：${missing.length ? `缺 ${missing.join("、")}` : "这台机器建不了网络命名空间"}`);
  // 版本不对就算失败，免得拿别的版本的结果当数
  assert.match(spawnSync(traefik, ["version"], { encoding: "utf8" }).stdout, /Version:\s+2\.10\.7\n/);

  const nginx = find("NGINX_BIN", "nginx");
  const env = { ...testEnv(), TRAEFIK_BIN: traefik, NODE_BIN: process.execPath };
  if (nginx) env.NGINX_BIN = nginx;
  const r = spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "python3", "test/server/netns_traefik_test.py"], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 50_000,
  });
  t.diagnostic(r.stdout.trim());
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});
