// Checks of the relay (/api/run) against a fake vendor on this machine, so no
// test ever calls Stripe or anyone else. Usage: node tests/run.test.mjs
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "seqdemo-run-"));
const OUTBOX = join(dir, "outbox.jsonl");
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); });
let passed = 0, failed = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); c ? passed++ : failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// the fake vendor
const AUDIO = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90, 0x00, 0x01, 0x02, 0x03]);
const upstream = http.createServer((req, res) => {
  let body = ""; req.on("data", c => body += c); req.on("end", () => {
    const path = req.url.split("?")[0];
    if (path === "/echo") { res.writeHead(201, { "content-type": "application/json", "request-id": "req_123", "set-cookie": "tracker=1", "x-secret-internal": "no" }); res.end(JSON.stringify({ method: req.method, headers: req.headers, body, query: req.url.split("?")[1] || "" })); }
    else if (path === "/audio") { res.writeHead(200, { "content-type": "audio/mpeg" }); res.end(AUDIO); }
    else if (path === "/redirect") { res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" }); res.end(); }
    else if (path === "/slow") { setTimeout(() => { res.writeHead(200); res.end("late"); }, 1500); }
    else if (path === "/big") { res.writeHead(200, { "content-type": "text/plain" }); res.end("x".repeat(300000)); }
    else if (path === "/error") { res.writeHead(402, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { type: "card_error", code: "card_declined" } })); }
    else { res.writeHead(404); res.end(); }
  });
});
const UP = await freePort(); await new Promise(r => upstream.listen(UP, "127.0.0.1", r));
const UPHOST = `127.0.0.1:${UP}`, UPBASE = `http://${UPHOST}`;

const PORT = await freePort(), B = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
  env: { ...process.env, DATA_DIR: join(dir, "data"), AUTH_SECRET: randomBytes(32).toString("base64"), AUTH_RESEND_KEY: "re_test", EMAIL_OUTBOX: OUTBOX, PORT: String(PORT),
    STATIC_DIR: join(ROOT, "out"), RUN_TEST_HOST: UPHOST, RUN_TIMEOUT_MS: "500", RUN_MAX_BYTES: "100000", RUN_PER_MINUTE: "16" },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);

const jar = new Map();
async function req(path, { method = "GET", json, form, headers = {} } = {}) {
  const h = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers };
  let body;
  if (json !== undefined) { body = JSON.stringify(json); h["content-type"] = "application/json"; }
  if (form) { body = new URLSearchParams(form).toString(); h["content-type"] = "application/x-www-form-urlencoded"; }
  if (method !== "GET" && !("origin" in h)) h.origin = B;
  const r = await fetch(B + path, { method, headers: h, body, redirect: "manual" });
  for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  return r;
}
const run = async (payload, opts = {}) => { const r = await req("/api/run", { method: "POST", json: payload, ...opts }); let data = null; try { data = await r.json(); } catch { /* none */ } return { status: r.status, data }; };

try {
  for (let i = 0; i < 50 && !/api on/.test(log); i++) await sleep(100);
  ok((await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/echo` })).status === 401, "signed out: refused");

  const { csrfToken } = await (await req("/api/auth/csrf")).json();
  await req("/api/auth/signin/resend", { method: "POST", form: { email: "runner@example.com", csrfToken, callbackUrl: B + "/" } });
  const mail = JSON.parse(readFileSync(OUTBOX, "utf8").trim().split("\n").pop());
  await req(mail.text.match(/https?:\/\/\S+/)[0].replace(/^https?:\/\/[^/]+/, ""));
  ok((await (await req("/api/me")).json()).user?.email === "runner@example.com", "signed in");

  // what may be sent where
  ok((await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/echo` }, { headers: { origin: "https://evil.example" } })).status === 403, "a request from another site is refused");
  ok(/isn't supported/.test((await run({ vendor: "acme", method: "GET", url: "https://api.acme.com/x" })).data.error), "an unknown vendor is refused");
  ok(/isn't one of stripe's API hosts/.test((await run({ vendor: "stripe", method: "GET", url: "https://evil.example/v1/charges" })).data.error), "a host outside the vendor's allowlist is refused (not an open proxy)");
  ok(/only https/.test((await run({ vendor: "stripe", method: "GET", url: "http://api.stripe.com/v1/charges" })).data.error), "plain http to a real vendor is refused");
  ok(/standard https port/.test((await run({ vendor: "stripe", method: "GET", url: "https://api.stripe.com:8443/v1" })).data.error), "a non-standard port is refused");
  ok(/credentials in the URL/.test((await run({ vendor: "stripe", method: "GET", url: "https://user:pw@api.stripe.com/v1" })).data.error), "credentials in the URL are refused");
  ok((await run({ vendor: "testvendor", method: "GET", url: "http://127.0.0.1:1/echo" })).status === 400, "the test upstream is reachable only at the exact host the test named");
  ok((await run({ vendor: "testvendor", method: "TRACE", url: `${UPBASE}/echo` })).status === 400, "only GET, POST, PUT, PATCH, DELETE");
  ok((await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/echo`, headers: { "X-Bad": "a\r\nInjected: 1" } })).status === 400, "header injection is refused");

  // the round trip
  const e = await run({ vendor: "testvendor", method: "POST", url: `${UPBASE}/echo?expand=x`, body: "amount=2000&currency=usd",
    headers: { Authorization: "Bearer sk_test_SECRET123", "Content-Type": "application/x-www-form-urlencoded", "X-Demo": "1", Cookie: "session=stolen", Host: "evil.example", "X-Forwarded-For": "1.2.3.4" } });
  const seen = JSON.parse(e.data.body);
  ok(e.status === 200 && e.data.status === 201 && e.data.bodyType === "text" && typeof e.data.ms === "number", "a request goes through and the vendor's status comes back");
  ok(seen.method === "POST" && seen.body === "amount=2000&currency=usd" && seen.query === "expand=x" && seen.headers.authorization === "Bearer sk_test_SECRET123" && seen.headers["x-demo"] === "1", "method, query, body and the user's headers reach the vendor");
  ok(!seen.headers.cookie && seen.headers.host === UPHOST && !seen.headers["x-forwarded-for"] && /SequenceDemo/.test(seen.headers["user-agent"]), "cookies, Host and forwarding headers are never passed on");
  ok(e.data.headers["request-id"] === "req_123" && !e.data.headers["set-cookie"] && !e.data.headers["x-secret-internal"], "only useful response headers come back; never Set-Cookie");
  await sleep(150); // the log line is written as the request finishes
  ok(!log.includes("sk_test_SECRET123") && !log.includes("amount=2000") && /run testvendor POST 127\.0\.0\.1 -> 201/.test(log), "the log names vendor, host and status only, never the key, path or body");
  const err = await run({ vendor: "testvendor", method: "POST", url: `${UPBASE}/error`, body: "" });
  ok(err.status === 200 && err.data.status === 402 && JSON.parse(err.data.body).error.code === "card_declined", "a vendor's error comes back as their response, not ours");
  const a = await run({ vendor: "testvendor", method: "POST", url: `${UPBASE}/audio`, body: "{}" });
  ok(a.data.bodyType === "binary" && a.data.contentType === "audio/mpeg" && Buffer.from(a.data.body, "base64").equals(AUDIO), "binary audio comes back intact as base64");
  const rd = await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/redirect` });
  ok(rd.data.status === 302 && rd.data.headers.location === "http://169.254.169.254/latest/meta-data", "a redirect is returned, never followed (so it can't reach internal addresses)");
  ok((await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/slow` })).status === 504, "a slow vendor times out with 504");
  ok(/larger than 98 KB/.test((await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/big` })).data.error), "an oversized response is cut off");
  await sleep(150);
  ok(/GET 127\.0\.0\.1 -> 502/.test(log), "and logged as 502, not as a timeout");

  // rate limit
  let limited = null;
  for (let i = 0; i < 20 && !limited; i++) { const r = await run({ vendor: "testvendor", method: "GET", url: `${UPBASE}/echo` }); if (r.status === 429) limited = r; }
  ok(limited && /a minute/.test(limited.data.error), "per-user rate limit applies");
} catch (e) {
  failed++; console.log("FAIL threw: " + (e.stack || e));
} finally {
  server.kill(); upstream.close(); await sleep(100);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* leave it */ }
  if (failed) console.log("--- server log ---\n" + log.slice(-1500));
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
