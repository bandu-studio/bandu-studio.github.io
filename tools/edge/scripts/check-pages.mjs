// 上线核对：node scripts/check-pages.mjs https://bandu.studio
// 需要 chromium 和 Node 22。
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const base = process.argv[2];
const profile = mkdtempSync(join(tmpdir(), "bandu-chrome-"));
const chrome = spawn("chromium", ["--headless=new", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"]);
const endpoint = await new Promise((ok, no) => {
  let log = "";
  chrome.stderr.on("data", (d) => { log += d; const m = log.match(/ws:\/\/\S+/); if (m) ok(m[0]); });
  setTimeout(() => no(new Error("chromium 没起来")), 30000);
});
const ws = new WebSocket(endpoint);
await new Promise((ok) => (ws.onopen = ok));
let id = 0; const wait = new Map(); const requests = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) wait.get(m.id)(m);
  else if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url);
};
const send = (method, params = {}, sessionId) => new Promise((ok) => { wait.set(++id, ok); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";
for (const path of ["/", "/music/", "/license/"]) {
  for (const [label, ua] of [["Claude-Agent/1.0", `${UA} Claude-Agent/1.0`], ["claude-code/2.0", `${UA} claude-code/2.0`], ["普通标识", UA]]) {
    const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" });
    const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Network.enable", {}, sessionId);
    await send("Network.setUserAgentOverride", { userAgent: ua }, sessionId);
    requests.length = 0;
    await send("Page.navigate", { url: base + path }, sessionId);
    await new Promise((ok) => setTimeout(ok, 4000));
    const r = await send("Runtime.evaluate", { returnByValue: true, expression: `JSON.stringify({t: document.body.innerText.trim(), title: document.title, els: document.body.querySelectorAll("*").length})` }, sessionId);
    const v = JSON.parse(r.result.result.value);
    console.log(`${path} | ${label} | 元素 ${v.els} | 请求 ${requests.length} | 标题「${v.title}」| ${v.t.length > 40 ? v.t.length + " 字，开头：" + v.t.slice(0, 20).replace(/\s+/g, " ") : v.t}`);
    await send("Target.closeTarget", { targetId });
  }
}
ws.close(); chrome.kill(); await new Promise((ok) => chrome.on("exit", ok));
await new Promise((ok) => setTimeout(ok, 1000)); // 子进程收尾完再删临时目录
try { rmSync(profile, { recursive: true, force: true, maxRetries: 10 }); } catch { console.error(`临时目录没删干净：${profile}`); }
