// End-to-end checks of the page's account features against a real API server:
// the real page (as the server sends it) in jsdom, each person with their own
// cookie jar, signing in through the real magic link from the email outbox.
// Usage: node tests/client.test.mjs   (needs out/ built: npm run build)
import { spawn } from "node:child_process";
import net from "node:net";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "seqdemo-client-"));
// A port the OS says is free right now. A random pick from a few fixed ports
// collided with the previous suite's server still releasing its port.
const PORT = await new Promise((res, rej) => { const srv = net.createServer(); srv.once("error", rej); srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => res(port)); }); });
const B = `http://127.0.0.1:${PORT}`;
// a fake vendor for Send, so no test ever calls a real API
let lastUp = null; const upLog = [];
const AUDIO = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90]);
const upstream = http.createServer((req, res) => { let body = ""; req.on("data", c => body += c); req.on("end", () => {
  lastUp = { method: req.method, url: req.url, headers: req.headers, body }; upLog.push(lastUp);
  if (req.url.startsWith("/audio")) { res.writeHead(200, { "content-type": "audio/mpeg" }); res.end(AUDIO); return; }
  if (req.url === "/v1/things" && req.method === "POST") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ id: "thing_live_1", secret: "thing_live_1_secret_x", status: "new" })); return; }
  if (/^\/v1\/things\/[^/]+(\/confirm)?$/.test(req.url)) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ id: req.url.split("/")[3], status: req.url.endsWith("/confirm") ? "confirmed" : "new" })); return; }
  if (req.url === "/v1/intents" && req.method === "POST") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ id: "pi_live_7", object: "payment_intent", amount: 1500, currency: "usd", status: "requires_payment_method", client_secret: "pi_live_7_secret_w" })); return; }
  if (req.url === "/v1/fail") { res.writeHead(402, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { code: "card_declined" } })); return; }
  res.writeHead(201, { "content-type": "application/json", "request-id": "req_live_1" }); res.end(JSON.stringify({ id: "ch_live_123", object: "charge", received: body }));
}); });
const UP = await new Promise((res, rej) => { const srv = net.createServer(); srv.once("error", rej); srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => res(port)); }); });
await new Promise(r => upstream.listen(UP, "127.0.0.1", r));
const UPBASE = `http://127.0.0.1:${UP}`;
const OUTBOX = join(dir, "outbox.jsonl");
let passed = 0, failed = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); c ? passed++ : failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(20); } return false; }

const server = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
  env: { ...process.env, DATA_DIR: join(dir, "data"), AUTH_SECRET: randomBytes(32).toString("base64"), AUTH_RESEND_KEY: "re_test",
    AUTH_PASSKEYS: "1", EMAIL_OUTBOX: OUTBOX, PORT: String(PORT), STATIC_DIR: join(ROOT, "out"), SERVE_STATIC: "1", RUN_TEST_HOST: `127.0.0.1:${UP}` },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);

/** One person: a cookie jar, a fetch that uses it, and pages opened with it. */
function person() {
  const jar = new Map();
  async function pf(url, opts = {}) {
    const headers = new Headers(opts.headers || {});
    headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const method = (opts.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") headers.set("origin", B); // what a browser sends on same-origin writes
    const res = await fetch(url, { method, headers, body: opts.body, redirect: "manual" });
    for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); const v = kv.slice(i + 1); if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === "") jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), v); }
    return res;
  }
  async function open(path) {
    const html = await (await pf(B + path)).text();
    const dom = new JSDOM(html, {
      url: B + path, runScripts: "dangerously", pretendToBeVisual: true,
      beforeParse(w) {
        w.matchMedia = () => ({ matches: false, addEventListener() {} });
        w.ResizeObserver = class { observe() {} };
        w.Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700 }; };
        w.Element.prototype.setPointerCapture = function () {};
        w.fetch = (u, o) => pf(new URL(String(u), w.location.href).href, o);
        w.addEventListener("error", e => console.log("PAGE ERROR " + e.message));
      }
    });
    const w = dom.window;
    await until(() => w.eval("acct.ready"), 5000);
    return { w, d: w.document, E: s => w.eval(s), close: () => w.close() };
  }
  async function signInByLink(email) {
    const mail = readFileSync(OUTBOX, "utf8").trim().split("\n").map(l => JSON.parse(l)).reverse().find(m => m.to === email && /sign-in link/.test(m.subject));
    const link = mail.text.match(/https?:\/\/\S+/)[0];
    const r = await pf(link);
    return r.headers.get("location") || "";
  }
  return { pf, open, signInByLink, jar };
}
const click = (p, el) => { if (!el) throw new Error("click: the element isn't on the page (yet?)"); el.dispatchEvent(new p.w.MouseEvent("click", { bubbles: true })); };
const btn = (p, re) => [...p.d.querySelectorAll("button")].find(b => re.test(b.textContent.trim()));
const modalText = p => p.d.getElementById("sheet").textContent.replace(/\s+/g, " ");

try {
  await until(() => /api on/.test(log), 5000);
  const alex = person(), stranger = person(), sam = person();

  // signed out
  let p = await alex.open("/");
  ok(p.E("acct.api && acct.auth && acct.passkeys") && btn(p, /^Sign in$/) && btn(p, /^Gallery$/), "with the API present, the top bar offers Sign in and the gallery");
  ok(p.E("acct.demo") === null && p.E("VIS.length") > 10, "signed out, the browser's own flow still loads and edits as before");

  // sign in by email link
  click(p, btn(p, /^Sign in$/));
  ok(!p.d.getElementById("modal").hidden && p.w.location.pathname === "/signin" && btn(p, /Sign in with a passkey/), "Sign in opens the dialog at /signin, with a passkey option");
  p.d.getElementById("signin-email").value = "Alex@Example.com";
  p.d.querySelector("[data-form=signin]").dispatchEvent(new p.w.Event("submit", { bubbles: true, cancelable: true }));
  ok(await until(() => /Check your email/.test(modalText(p))), "submitting shows Check your email");
  ok(p.w.location.pathname === "/signin/check-email" && /alex@example\.com|Alex@Example\.com/.test(modalText(p)), "and names the address");
  const landed = await alex.signInByLink("alex@example.com");
  ok(landed === B + "/", "the emailed link signs in and returns to where they were");
  p.close(); p = await alex.open("/");
  ok(p.E("acct.user && acct.user.email") === "alex@example.com" && p.d.querySelector("[data-a=account]"), "signed in: the account button appears");

  // home
  const homeText = () => p.d.getElementById("home").textContent.replace(/\s+/g, " ");
  ok(await until(() => p.E("home.on") && !p.d.getElementById("home").hidden), "signed in, / is the home page");
  ok(p.d.getElementById("app").classList.contains("at-home") && p.w.getComputedStyle(p.d.querySelector(".main")).display === "none", "the editor is hidden behind it");
  ok(/Recent/.test(homeText()) && /Your demos/.test(homeText()) && /Shared with you/.test(homeText()) && /Public gallery/.test(homeText()), "with Recent, Your demos, Shared with you and Public gallery");
  ok(p.d.querySelector('[data-card="__draft"] .thumb svg rect') && /Example flow in this browser/.test(homeText()), "this browser's flow shows as a card with a thumbnail");
  click(p, p.d.querySelector('[data-a=home-sec][data-sec=mine]'));
  ok(/No saved demos yet/.test(homeText()), "Your demos starts empty");
  click(p, p.d.querySelector('[data-a=home-sec][data-sec=recent]'));

  // save the browser's flow as a demo, from its card
  click(p, p.d.querySelector('[data-a=card-menu][data-id="__draft"]'));
  ok(btn(p, /^Save to my demos$/), "the draft card's menu offers Save to my demos");
  click(p, btn(p, /^Save to my demos$/));
  ok(await until(() => p.E("acct.demo && acct.demo.role") === "owner") && !p.E("home.on"), "Save to my demos creates it and opens it in the editor");
  const id = p.E("acct.demo.id");
  ok(p.w.location.pathname === `/d/${id}` && p.E("SAVED_TEXT()") === "Saved to your demos" && btn(p, /Share/), "the URL becomes /d/<id>, it says Saved, and Share appears");
  ok(p.w.localStorage.getItem("sequence-demo:flow:v1") === null, "the browser's own draft is left alone");

  // autosave
  p.E("acct.debounceMs = 20");
  click(p, p.d.getElementById("modeEdit"));
  p.E("FLOW.title = 'Acme card payments'; commit(); render()");
  ok(p.E("SAVED_TEXT()") === "Saving…", "an edit shows Saving…");
  ok(await until(() => p.E("acct.demo.version") === 2 && !p.E("acct.dirty")), "and saves to the account by itself");
  const onServer = await (await alex.pf(`${B}/api/demos/${id}`)).json();
  ok(onServer.title === "Acme card payments" && onServer.data.title === "Acme card payments", "the server has the edit");

  // a conflicting save from elsewhere
  await alex.pf(`${B}/api/demos/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ data: { ...onServer.data, title: "Saved from my laptop" }, title: "Saved from my laptop", version: 2 }) });
  p.E("FLOW.title = 'Saved from the tablet'; commit(); render()");
  ok(await until(() => /Someone saved a newer version/.test(modalText(p))), "a save behind someone else's is stopped with a choice, not overwritten");
  ok(p.E("SAVED_TEXT()") === "Not saved: someone saved a newer version", "and the status says so");
  click(p, btn(p, /Load their version/));
  ok(await until(() => p.E("FLOW.title") === "Saved from my laptop" && p.E("acct.demo.version") === 3), "Load their version brings in the newer one");

  // Send: run a step against the (fake) vendor
  p.E(`RUN_VENDORS.testvendor = { name: "Test API", fields: [["key", "API key", "k_…", true]], hint: "test", base: () => "${UPBASE}", auth: e => ({ Authorization: "Bearer " + e.key }), idem: true }`);
  p.E(`(() => { FLOW.participants.push({ id: "tv", name: "Test API", color: "green", api: "testvendor", checklist: [] });
    FLOW.messages.push({ id: "tvq", section: "Live", kind: "request", from: "backend", to: "tv", title: "Create charge", method: "POST", path: "/v1/charges", format: "form", body: [["amount", "2000"], ["currency", "usd"]], headers: { Authorization: "Bearer sk_test_51…", "X-Demo": "1" } },
      { id: "tvr", section: "Live", kind: "response", from: "tv", to: "backend", title: "Charge", status: "200 OK", pair: "tvq", format: "json", body: { example: true } },
      { id: "tva", section: "Live", kind: "request", from: "backend", to: "tv", title: "Speak", method: "GET", path: "/audio", format: "none" },
      { id: "tvh", section: "Live", kind: "request", from: "backend", to: "tv", title: "Needs an id", method: "GET", path: "/v1/charges/{charge}", format: "none" });
    commit(); state.mode = "view"; state.sel = "tvq"; render(); })()`);
  ok(/Send for real/.test(p.d.getElementById("side").textContent) && btn(p, /^Send to Test API$/) && btn(p, /^Add Test API key$/), "a step sent to an API with a catalog gets a Send panel");
  click(p, btn(p, /^Send to Test API$/));
  ok(await until(() => /API keys/.test(modalText(p)) && p.d.getElementById("key-testvendor-key")) && /Add your Test API api key first/.test(p.d.getElementById("toastMsg").textContent), "Send without a key asks for one in the API keys dialog");
  { const k = p.d.getElementById("key-testvendor-key"); k.value = "k_SECRET_42"; k.dispatchEvent(new p.w.Event("input", { bubbles: true })); }
  ok(JSON.parse(p.w.localStorage.getItem("sequence-demo:keys:v1")).testvendor.key === "k_SECRET_42", "the key is kept in this browser");
  p.E("closeModal(true); renderSide()");
  ok(/Using your Test API api key ••••T_42/.test(p.d.getElementById("side").textContent.replace(/\s+/g, " ")) || /••••_42/.test(p.d.getElementById("side").textContent), "the panel shows which key it will use, masked");
  click(p, btn(p, /^Send to Test API$/));
  ok(await until(() => p.E("runLive.get('tvq') && runLive.get('tvq').res && runLive.get('tvq').res.status") === 201), "Send goes through the relay and the real status comes back");
  ok(lastUp && lastUp.method === "POST" && lastUp.url === "/v1/charges" && lastUp.headers.authorization === "Bearer k_SECRET_42" && lastUp.headers["x-demo"] === "1" && lastUp.body === "amount=2000&currency=usd", "the vendor gets the step's method, path, form body and headers, with your key in place of the placeholder");
  ok(/^[0-9a-f-]{36}$/.test(lastUp.headers["idempotency-key"] || "") && lastUp.headers["content-type"] === "application/x-www-form-urlencoded", "with a fresh Idempotency-Key and the right content type");
  { const side = p.d.getElementById("side").textContent.replace(/\s+/g, " ");
    ok(/201 Created/.test(side) && /ch_live_123/.test(side) && /POST http:\/\/127\.0\.0\.1:\d+\/v1\/charges/.test(side) && btn(p, /^Send again$/), "the live response shows status, timing, URL and body"); }
  ok(/LIVE 201/.test(p.d.querySelector('#bodyG [data-msg="tvr"] .t-ep').textContent), "the paired response arrow is tagged LIVE 201 on the diagram");
  click(p, p.d.querySelector('#bodyG [data-msg="tvr"] .hit'));
  ok(/Live response/.test(p.d.getElementById("side").textContent) && /ch_live_123/.test(p.d.getElementById("side").textContent), "the response step shows the live response too");
  click(p, p.d.querySelector('#bodyG [data-msg="tva"] .hit'));
  click(p, btn(p, /^Send to Test API$/));
  ok(await until(() => p.d.querySelector("#side audio") && p.d.querySelector("#side audio").getAttribute("src").startsWith("data:audio/mpeg;base64,")), "an audio response gets a player");
  click(p, p.d.querySelector('#bodyG [data-msg="tvh"] .hit'));
  const before = lastUp;
  click(p, btn(p, /^Send to Test API$/));
  ok(/Fill in \{charge\} in the path first/.test(p.d.getElementById("toastMsg").textContent) && lastUp === before, "a path with a {placeholder} isn't sent");
  ok(await until(async () => !p.E("acct.dirty") && !(await (await alex.pf(`${B}/api/demos/${p.E("acct.demo.id")}`)).text()).includes("k_SECRET_42")), "keys never go into the saved demo");
  { // a live Stripe key needs a second click (the second click is not made here: no real request)
    const keys = JSON.parse(p.w.localStorage.getItem("sequence-demo:keys:v1")); keys.stripe = { key: "sk_live_notreal" }; p.w.localStorage.setItem("sequence-demo:keys:v1", JSON.stringify(keys));
    click(p, p.d.querySelector('#bodyG [data-msg="m2"] .hit'));
    ok(/This is a live key/.test(p.d.getElementById("side").textContent), "a live Stripe key is called out");
    click(p, btn(p, /^Send to Stripe$/));
    ok(btn(p, /^Click again: LIVE key$/) && !p.E("runLive.has('m2')"), "and the first click only arms it");
    delete keys.stripe; p.w.localStorage.setItem("sequence-demo:keys:v1", JSON.stringify(keys));
  }
  // what was sent, with the key masked
  click(p, p.d.querySelector('#bodyG [data-msg="tvq"] .hit'));
  { const sent = p.d.querySelector("#side details.sent"); const t = sent ? sent.textContent.replace(/\s+/g, " ") : "";
    ok(sent && /Bearer ••••T_42/.test(t) && !t.includes("k_SECRET_42") && t.includes(lastUp ? "" : "") && /amount=2000/.test(t) && /Idempotency-Key\s?[0-9a-f-]{36}/.test(t), "Request sent shows the real headers and body, with the key masked"); }

  // values passed between steps, and running the flow
  p.E(`(() => {
    FLOW.messages.push({ id: "dvt", kind: "divider", title: "Test flow" },
      { id: "tvc", section: "Chain", kind: "request", from: "backend", to: "tv", title: "Create thing", method: "POST", path: "/v1/things", format: "form", body: [["name", "x"]] },
      { id: "tvcr", section: "Chain", kind: "response", from: "tv", to: "backend", title: "Thing", status: "200 OK", pair: "tvc", format: "json", body: { id: "thing_ex_9", secret: "thing_ex_9_secret_y" } },
      { id: "tvx", section: "Chain", kind: "request", from: "frontend", to: "backend", title: "Internal call", method: "POST", path: "/api/x", format: "json", body: {} },
      { id: "tvd", section: "Chain", kind: "request", from: "backend", to: "tv", title: "Confirm thing", method: "POST", path: "/v1/things/thing_ex_9/confirm", format: "form", body: [["secret", "thing_ex_9_secret_y"]] },
      { id: "tve", section: "Chain", kind: "request", from: "backend", to: "tv", title: "Get thing", method: "GET", path: "/v1/things/{{tvc.id}}", format: "none" },
      { id: "tvf", section: "Chain", kind: "request", from: "backend", to: "tv", title: "Fails", method: "POST", path: "/v1/fail", format: "json", body: {} },
      { id: "tvg", section: "Chain", kind: "request", from: "backend", to: "tv", title: "After the failure", method: "GET", path: "/v1/things/later", format: "none" });
    commit(); state.sel = "tve"; render(); })()`);
  click(p, btn(p, /^Send to Test API$/));
  ok(/\{\{tvc\.id\}\} has no value yet: send that step first/.test(p.d.getElementById("toastMsg").textContent) && !p.E("runLive.has('tve')"), "a {{reference}} to a step not yet sent says so and isn't sent");
  ok(!p.E("runnable(byId.tvx)") && p.E("runnable(byId.tvc)"), "a step between your own systems can't be sent; one to the API can");
  // Stop
  p.E("flowRun.pause = 400; state.sel = 'tvc'; render()");
  click(p, btn(p, /^Run the flow live$/));
  ok(await until(() => p.E("flowRun.on") && !p.d.getElementById("runbar").hidden && /Running live/.test(p.d.getElementById("runbar").textContent)), "Run the flow live shows a Running live bar");
  await until(() => p.E("flowRun.done") >= 1);
  click(p, p.d.querySelector("#runbar [data-a=flow-stop]"));
  ok(await until(() => !p.E("flowRun.on")) && /Stopped after 1 of 5 steps/.test(p.d.getElementById("toastMsg").textContent) && p.d.getElementById("runbar").hidden, "Stop ends the run after the current step");
  // the full run
  const startLog = upLog.length;
  p.E("flowRun.pause = 0; state.sel = 'tvc'; render()");
  click(p, btn(p, /^Run the flow live$/));
  ok(await until(() => !p.E("flowRun.on") && /Stopped at step/.test(p.d.getElementById("toastMsg").textContent), 8000), "the run goes to the end or the first error");
  const urls = upLog.slice(startLog).map(r => `${r.method} ${r.url}`);
  ok(urls.join(" | ") === "POST /v1/things | POST /v1/things/thing_live_1/confirm | GET /v1/things/thing_live_1 | POST /v1/fail", `steps run in order, skipping the internal call (${urls.join(" | ")})`);
  const confirmReq = upLog.slice(startLog).find(r => r.url.endsWith("/confirm"));
  ok(confirmReq && confirmReq.body === "secret=thing_live_1_secret_x", "the example id and secret in later steps are replaced with the live ones automatically");
  ok(/Stopped at step \d+: 402/.test(p.d.getElementById("toastMsg").textContent) && !p.E("runLive.has('tvg')"), "it stops at the failing step and doesn't run the rest");
  ok(p.E("state.sel") === "tvf" && /402/.test(p.d.getElementById("side").textContent), "the failing step is selected with its error response shown");
  click(p, p.d.querySelector('#bodyG [data-msg="tvd"] .hit'));
  ok(/Filled in from earlier live responses: (id|secret) from step \d+/.test(p.d.getElementById("side").textContent.replace(/\s+/g, " ")), "a filled-in step says where its values came from");
  click(p, p.d.querySelector('#bodyG [data-msg="tvc"] .hit'));
  ok(/\{\{tvc\.id\}\}/.test(p.d.getElementById("side").textContent) && /thing_live_1/.test(p.d.getElementById("side").textContent), "a live response lists its values as {{references}} for later steps");

  // the customer screen: Stripe.js steps run in this browser (a fake Stripe.js here, so no test calls Stripe)
  p.E("state.mode = 'view'; state.sel = 'e1'; render()");
  ok(/Add your Stripe publishable key/.test(p.d.getElementById("side").textContent) && btn(p, /^Add publishable key$/), "without a publishable key, the Payment Element step offers to add one");
  click(p, btn(p, /^Add publishable key$/));
  ok(await until(() => p.d.getElementById("key-stripe-pk")), "the API keys dialog has a Stripe publishable key field");
  { const k = p.d.getElementById("key-stripe-pk"); k.value = "pk_test_PUBLIC_77"; k.dispatchEvent(new p.w.Event("input", { bubbles: true })); }
  p.E("closeModal(true)");
  p.E(`(() => { window.__cs = { calls: [], result: null };
    window.Stripe = pk => { __cs.calls.push(["Stripe", pk]); return {
      elements: o => { __cs.calls.push(["elements", o.clientSecret]); return { create: t => ({
        on: (n, f) => { if (n === "ready") setTimeout(f, 5); },
        mount: sel => { __cs.calls.push(["mount", t, sel]); document.querySelector(sel).innerHTML = '<iframe title="Secure payment input frame"></iframe>'; },
        destroy: () => __cs.calls.push(["destroy"]) }) }; },
      confirmPayment: async o => { __cs.calls.push(["confirm", o.redirect, !!o.elements]); return __cs.result; } }; };
    runLive.set("m2", { res: { status: 200, statusText: "OK", ms: 1, bytes: 9, headers: {}, bodyType: "text", contentType: "application/json",
      body: JSON.stringify({ id: "pi_live_9", object: "payment_intent", amount: 4999, currency: "usd", status: "requires_payment_method", client_secret: "pi_live_9_secret_abc" }) }, at: Date.now(), req: {}, filled: { auto: [], refs: [] } });
    state.choice = {}; render(); })()`);
  ok(p.E("browserStep(byId.e1)") && p.E("browserStep(byId.c1)") && !p.E("browserStep(byId.m2)"), "with the key, the frontend's Stripe.js steps run in the browser and the backend's still go through the API");
  const relayBefore = upLog.length;
  click(p, btn(p, /^Open the customer screen$/));
  ok(await until(() => p.E("runLive.get('e1') && runLive.get('e1').res && runLive.get('e1').res.status") === 200), "Open the customer screen mounts the Payment Element");
  ok(p.E("JSON.stringify(__cs.calls.slice(0, 3))") === JSON.stringify([["Stripe", "pk_test_PUBLIC_77"], ["elements", "pi_live_9_secret_abc"], ["mount", "payment", "#cs-element"]]), "with your publishable key and the client_secret from the live Create PaymentIntent");
  ok(!p.d.getElementById("cscreen").hidden && p.d.querySelector("#cs-element iframe") && /Total \$49\.99/.test(p.d.getElementById("cs-total").textContent) && p.d.getElementById("cs-pay").disabled, "the customer screen shows the card form and the live amount, with Pay waiting for the confirm step");
  ok(/Ran in this browser with Stripe\.js/.test(p.d.getElementById("side").textContent) && !/pi_live_9_secret_abc/.test(p.d.getElementById("side").textContent), "the step's result says it ran in the browser, and masks the client secret");
  click(p, p.d.querySelector('#bodyG [data-msg="c1"] .hit'));
  click(p, btn(p, /^Pay on the customer screen$/));
  ok(await until(() => !p.d.getElementById("cs-pay").disabled && /Pay \$49\.99/.test(p.d.getElementById("cs-pay").textContent)), "Confirm payment waits for the customer to press Pay");
  p.E(`__cs.result = { error: { type: "validation_error", message: "Your card number is incomplete." } }`);
  click(p, p.d.getElementById("cs-pay"));
  ok(await until(() => /incomplete/.test(p.d.getElementById("cs-msg").textContent)) && p.E("runBusy") === "c1" && !p.E("runLive.has('c1')"), "an incomplete card form shows Stripe's message and keeps waiting");
  p.E(`__cs.result = { error: { type: "card_error", code: "payment_intent_authentication_failure", message: "We are unable to authenticate your payment method." } }`);
  click(p, p.d.getElementById("cs-pay"));
  ok(await until(() => p.E("runLive.get('c1') && runLive.get('c1').res && runLive.get('c1').res.status") === 402), "a failed 3D Secure challenge comes back as the step's live result");
  ok(p.E("state.choice['3ds']") === "failed" && /follows this result/.test(p.d.getElementById("side").textContent), "and the diagram switches to the 3DS failed branch");
  ok(upLog.length === relayBefore && p.E("__cs.calls.some(c => c[0] === 'confirm' && c[1] === 'if_required' && c[2])"), "confirmPayment() ran with the Payment Element, and nothing went through the relay");
  p.E(`__cs.result = { paymentIntent: { id: "pi_live_9", object: "payment_intent", status: "succeeded", amount: 4999, currency: "usd" } }`);
  click(p, btn(p, /^Pay again on the customer screen$/));
  await until(() => !p.d.getElementById("cs-pay").disabled);
  click(p, p.d.getElementById("cs-pay"));
  ok(await until(() => p.E("state.choice['3ds']") === "authenticated" && p.E("state.choice.auth") === "approved"), "a successful payment switches to Authenticated, then Approved");
  ok(/Payment succeeded/.test(p.d.getElementById("cs-msg").textContent), "and the customer screen says so");
  click(p, p.d.querySelector("#cscreen [data-a=cs-close]"));
  ok(p.d.getElementById("cscreen").hidden, "the customer screen closes");
  // Run the flow through the customer screen, following the branch the live result picks
  p.E(`(() => {
    FLOW.decisions.push({ id: "tvdec", question: "Paid?", options: [{ id: "tvyes", label: "Paid", guard: "paid", tone: "ok", desc: "", live: "status=succeeded" }, { id: "tvnoo", label: "Declined", guard: "declined", tone: "bad", desc: "", live: "error.code=card_declined" }] });
    FLOW.messages.push({ id: "tvdiv", kind: "divider", title: "Checkout test" },
      { id: "tvi", section: "Pay", kind: "request", from: "backend", to: "tv", title: "Create intent", method: "POST", path: "/v1/intents", format: "form", body: [["amount", "1500"]] },
      { id: "tvir", section: "Pay", kind: "response", from: "tv", to: "backend", title: "Intent", status: "200 OK", pair: "tvi", format: "json", body: { id: "pi_ex_1", client_secret: "pi_ex_1_secret_q" } },
      { id: "tvm", section: "Pay", kind: "request", from: "frontend", to: "stripe", title: "Show card form", method: "GET", path: "https://js.stripe.com/v3/x", sdk: "stripe.elements", format: "none" },
      { id: "tvp", section: "Pay", kind: "request", from: "frontend", to: "stripe", title: "Pay", method: "POST", path: "/v1/payment_intents/pi_ex_1/confirm", sdk: "stripe.confirm", format: "none" },
      { id: "tvok", section: "Done", alt: { d: "tvdec", o: "tvyes" }, kind: "request", from: "backend", to: "tv", title: "Fulfil", method: "GET", path: "/v1/things/fulfil", format: "none" },
      { id: "tvno", section: "Done", alt: { d: "tvdec", o: "tvnoo" }, kind: "request", from: "backend", to: "tv", title: "Note the decline", method: "GET", path: "/v1/things/declined", format: "none" });
    __cs.calls = []; __cs.result = { error: { type: "card_error", code: "card_declined", decline_code: "insufficient_funds", message: "Your card has insufficient funds." } };
    flowRun.pause = 0; state.choice.tvdec = "tvyes"; commit(); state.sel = "tvi"; render(); })()`);
  const runStart = upLog.length;
  click(p, btn(p, /^Run the flow live$/));
  ok(await until(() => p.E("flowRun.waiting") && /Waiting for the customer/.test(p.d.getElementById("runbar").textContent)), "the run pauses at the confirm step and says it's waiting for the customer");
  ok(p.E("JSON.stringify(__cs.calls.find(c => c[0] === 'elements'))") === JSON.stringify(["elements", "pi_live_7_secret_w"]), "the card form uses the client_secret this run just created");
  click(p, p.d.getElementById("cs-pay"));
  ok(await until(() => !p.E("flowRun.on"), 8000) && /Ran 4 steps live/.test(p.d.getElementById("toastMsg").textContent), "after Pay the run carries on to the end");
  { const urls = upLog.slice(runStart).map(r => `${r.method} ${r.url}`).join(" | ");
    ok(urls === "POST /v1/intents | GET /v1/things/declined", `a decline doesn't stop the run: it follows the Declined branch (${urls})`); }
  ok(p.E("state.choice.tvdec") === "tvnoo" && p.E("runLive.get('tvp').res.status") === 402, "the diagram shows the branch that really happened");
  p.E("csClose(); FLOW.decisions = FLOW.decisions.filter(d => d.id !== 'tvdec')");
  p.E("state.sel = null; state.mode = 'edit'; FLOW.messages = FLOW.messages.filter(m => !/^tv|^dvt$/.test(m.id)); FLOW.participants = FLOW.participants.filter(x => x.id !== 'tv'); commit(); render()");
  await until(() => !p.E("acct.dirty") && !p.E("acct.saving"));

  // share: link, invite
  click(p, btn(p, /Share/));
  ok(await until(() => /Who can open it/.test(modalText(p))), "Share opens the share dialog");
  ok(p.d.getElementById("share-link").value === `${B}/d/${id}`, "with the demo's link");
  { const r = p.d.querySelector('input[name=vis][value=link]'); r.checked = true; r.dispatchEvent(new p.w.Event("change", { bubbles: true })); }
  ok(await until(() => p.E("acct.demo.visibility") === "link"), "choosing Anyone with the link changes it on the server");
  await until(() => p.d.querySelector("[data-form=invite]"));
  { const f = p.d.querySelector("[data-form=invite]"); f.querySelector("[name=email]").value = "sam@example.com"; f.querySelector("[name=role]").value = "editor"; f.dispatchEvent(new p.w.Event("submit", { bubbles: true, cancelable: true })); }
  ok(await until(() => /sam@example\.com/.test(modalText(p)) && /Invited sam@example\.com/.test(p.d.getElementById("toastMsg").textContent)), "inviting by email adds them and says it emailed them");
  ok(readFileSync(OUTBOX, "utf8").includes('"to":"sam@example.com"'), "the invitation email went out");

  // a stranger with the link: view only
  let s = await stranger.open(`/d/${id}`);
  ok(await until(() => s.E("acct.demo && acct.demo.role") === "viewer"), "anyone with the link opens it as a viewer");
  ok(s.E("FLOW.title") === "Saved from my laptop" && s.d.getElementById("modeEdit").disabled && /View only/.test(s.d.getElementById("acctSlot").textContent), "they see the demo, View only, and Edit is disabled");
  s.E("state.sel = 'm2'; render()");
  ok(/Sign in to send this request to Stripe/.test(s.d.getElementById("side").textContent), "signed out, the Send panel asks to sign in");
  s.E("state.sel = null; render()");
  s.E("setMode('edit')");
  ok(s.E("state.mode") === "view", "and cannot switch to Edit");
  ok(/og:title" content="Saved from my laptop · Sequence Demo"/.test(await (await stranger.pf(`${B}/d/${id}`)).text()), "the link has a preview title");

  // the invited editor
  let q = await sam.open("/signin");
  q.d.getElementById("signin-email").value = "sam@example.com";
  q.d.querySelector("[data-form=signin]").dispatchEvent(new q.w.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => /Check your email/.test(modalText(q)));
  await sam.signInByLink("sam@example.com"); q.close();
  q = await sam.open(`/d/${id}`);
  ok(await until(() => q.E("acct.demo && acct.demo.role") === "editor") && !q.d.getElementById("modeEdit").disabled, "the invitee, signed in, opens it as an editor");
  click(q, btn(q, /^My demos$/));
  await until(() => q.E("home.on") && q.d.querySelector('[data-a=home-sec][data-sec=shared]')); // Home draws after its list loads
  click(q, q.d.querySelector('[data-a=home-sec][data-sec=shared]'));
  ok(await until(() => /alex@example\.com · can edit/.test(q.d.getElementById("home").textContent)) && q.d.querySelector(`[data-card="${id}"] .thumb svg`), "and finds it under Shared with you on their home page, with a thumbnail");
  q.close();

  // public gallery and copying
  click(p, p.d.querySelector('input[name=vis][value=public]'));
  { const r = p.d.querySelector('input[name=vis][value=public]'); r.checked = true; r.dispatchEvent(new p.w.Event("change", { bubbles: true })); }
  await until(() => p.E("acct.demo.visibility") === "public");
  s.close(); s = await stranger.open("/gallery");
  ok(await until(() => /Public demos/.test(modalText(s)) && /Saved from my laptop/.test(modalText(s))), "/gallery lists the public demo");
  click(s, s.d.querySelector(`.gcard[data-id="${id}"]`));
  ok(await until(() => s.E("acct.demo && acct.demo.id") === id && s.w.location.pathname === `/d/${id}`), "clicking a card opens it");
  q = await sam.open(`/d/${id}`); await until(() => q.E("acct.demo"));
  { // copy a demo (as someone who can view it)
    const eve = person(); let e = await eve.open("/signin");
    e.d.getElementById("signin-email").value = "eve@example.com";
    e.d.querySelector("[data-form=signin]").dispatchEvent(new e.w.Event("submit", { bubbles: true, cancelable: true }));
    await until(() => /Check your email/.test(modalText(e))); await eve.signInByLink("eve@example.com"); e.close();
    e = await eve.open(`/d/${id}`); await until(() => e.E("acct.demo && acct.demo.role") === "viewer");
    click(e, btn(e, /Copy to my demos/));
    ok(await until(() => e.E("acct.demo && acct.demo.role") === "owner" && e.E("acct.demo.id") !== id && /^Copy of/.test(e.E("acct.demo.title"))), "Copy to my demos makes an editable copy of a public demo");
    e.close();
  }
  q.close();

  // private again: the link asks strangers to sign in
  { const r = p.d.querySelector('input[name=vis][value=private]'); r.checked = true; r.dispatchEvent(new p.w.Event("change", { bubbles: true })); }
  await until(() => p.E("acct.demo.visibility") === "private");
  s.close(); s = await stranger.open(`/d/${id}`);
  ok(await until(() => /Sign in to open this demo/.test(modalText(s))) && s.E("acct.demo") === null, "a private demo's link asks a stranger to sign in, and shows nothing");
  ok(!/og:title/.test(await (await stranger.pf(`${B}/d/${id}`)).text()), "and its preview says nothing about it");
  s.close();

  // home again: search, sort, open, duplicate, draft, delete
  p.E("closeModal(true)");
  click(p, p.d.querySelector("[data-a=home]"));
  ok(await until(() => p.E("home.on") && p.w.location.pathname === "/" && p.d.querySelector(`[data-card="${id}"]`)), "the brand name returns to home, where the demo has a card");
  ok(/Private/.test(p.d.querySelector(`[data-card="${id}"]`).textContent) && p.d.querySelectorAll(`[data-card="${id}"] .thumb svg line.th-a`).length > 5, "the card shows how it's shared and a thumbnail of its arrows");
  { const qi = p.d.getElementById("home-q"); qi.value = "zzz-nothing"; qi.dispatchEvent(new p.w.Event("input", { bubbles: true })); }
  ok(/No demos match/.test(homeText()) && !p.d.querySelector(`[data-card="${id}"]`), "search filters the cards");
  { const qi = p.d.getElementById("home-q"); qi.value = "laptop"; qi.dispatchEvent(new p.w.Event("input", { bubbles: true })); }
  ok(p.d.querySelector(`[data-card="${id}"]`) && !p.d.querySelector('[data-card="__draft"]'), "and finds it by title");
  { const qi = p.d.getElementById("home-q"); qi.value = ""; qi.dispatchEvent(new p.w.Event("input", { bubbles: true })); }
  click(p, p.d.querySelector(`[data-a=card-menu][data-id="${id}"]`));
  click(p, btn(p, /^Duplicate$/));
  ok(await until(() => /Copy of Saved from my laptop/.test(homeText())), "Duplicate adds a copy to your demos");
  { const s2 = p.d.getElementById("home-sort"); s2.value = "name"; s2.dispatchEvent(new p.w.Event("change", { bubbles: true })); }
  { const titles = [...p.d.querySelectorAll('.card:not(.draft) .card-meta b')].map(b => b.textContent); ok(titles.join("|") === [...titles].sort((a, b) => a.localeCompare(b)).join("|") && titles.length >= 2, "Sort by name orders the cards"); }
  click(p, p.d.querySelector(`[data-card="${id}"] .card-open`));
  ok(await until(() => p.E("acct.demo && acct.demo.id") === id && !p.E("home.on") && p.w.location.pathname === `/d/${id}`), "clicking a card opens the demo");
  p.w.history.back(); p.w.dispatchEvent(new p.w.PopStateEvent("popstate"));
  ok(await until(() => p.E("home.on") && p.d.querySelector('[data-card="__draft"] .card-open')), "Back returns to home");
  click(p, p.d.querySelector('[data-card="__draft"] .card-open'));
  ok(await until(() => !p.E("home.on") && p.E("acct.demo") === null && p.w.location.search === "?draft"), "the draft card opens the browser's own flow at /?draft");
  p.close(); p = await alex.open("/?draft");
  ok(p.E("acct.user") && !p.E("home.on") && p.E("acct.demo") === null, "/?draft stays in the editor after a reload");
  click(p, p.d.querySelector("[data-a=home]"));
  await until(() => p.E("home.on") && p.d.querySelector('[data-a=home-sec][data-sec=mine]'));
  click(p, p.d.querySelector('[data-a=home-sec][data-sec=mine]'));
  click(p, p.d.querySelector(`[data-a=card-menu][data-id="${id}"]`));
  await until(() => p.d.querySelector(`[data-a=delete-demo][data-id="${id}"]`));
  const del = p.d.querySelector(`[data-a=delete-demo][data-id="${id}"]`);
  click(p, del); ok(/Click again/.test(del.textContent), "deleting asks for a second click");
  click(p, del);
  ok(await until(async () => (await alex.pf(`${B}/api/demos/${id}`)).status === 404), "the second click deletes it");
  p.E("closeModal(true)");
  // templates, and voice agents on the customer screen (fake WebRTC and a fake ElevenLabs SDK: no test calls a vendor)
  click(p, btn(p, /\+ New demo/));
  ok(await until(() => /Start from/.test(modalText(p)) && p.d.querySelectorAll("[data-a=new-from]").length === p.E("TEMPLATES.length") && p.E("TEMPLATES.length") === 8), "New demo offers a blank demo or a template for each API");
  click(p, p.d.querySelector('[data-a=new-from][data-t=openai]'));
  ok(await until(() => p.E("acct.demo && acct.demo.title") === "Voice agent with OpenAI Realtime" && !p.E("home.on")), "a template becomes a new demo in your account");
  ok(p.E("sdkOf(byId.q3)") === "openai.realtime" && p.E("browserStep(byId.q3)") && p.E("runnable(byId.q2)"), "its server step goes through the API and its call runs in the browser");
  p.E(`(() => { window.__rt = { sdp: null, auth: null, closed: false, dc: null };
    const realFetch = window.fetch;
    window.fetch = (u, o) => { if (String(u) === "https://api.openai.com/v1/realtime/calls") { __rt.sdp = o.body; __rt.auth = o.headers.Authorization; return Promise.resolve({ ok: true, status: 201, text: async () => "v=0 answer" }); } return realFetch(u, o); };
    navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ kind: "audio", stop() { __rt.micStopped = true; } }] }) };
    window.RTCPeerConnection = class { constructor() { this.connectionState = "new"; } addTrack() {} createDataChannel(n) { __rt.dc = { name: n }; return __rt.dc; }
      async createOffer() { return { type: "offer", sdp: "v=0 offer" }; } async setLocalDescription() {} async setRemoteDescription(a) { __rt.answer = a.sdp; } close() { __rt.closed = true; } };
    runLive.set("q2", { res: { status: 200, statusText: "OK", ms: 1, bytes: 9, headers: {}, bodyType: "text", contentType: "application/json",
      body: JSON.stringify({ value: "ek_live_test_1", expires_at: 1, session: { type: "realtime", model: "gpt-realtime" } }) }, at: Date.now(), req: {}, filled: { auto: [], refs: [] } });
    state.sel = "q3"; render(); })()`);
  click(p, btn(p, /^Start the call$/));
  ok(await until(() => p.E("__rt.answer") === "v=0 answer" && /Connected/.test(p.d.getElementById("cs-v-status").textContent)), "Start the call opens a WebRTC call from the browser");
  ok(p.E("__rt.auth") === "Bearer ek_live_test_1" && p.E("__rt.sdp") === "v=0 offer" && p.E("__rt.dc.name") === "oai-events", "with the short-lived key from the server step, the SDP offer and the events channel");
  p.E(`(() => { const send = ev => __rt.dc.onmessage({ data: JSON.stringify(ev) });
    send({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hi, my internet keeps dropping." });
    send({ type: "response.output_audio_transcript.done", transcript: "Let's restart your router." }); })()`);
  ok(/You Hi, my internet keeps dropping\..*Agent Let's restart your router\./.test(p.d.getElementById("cs-lines").textContent.replace(/\s+/g, " ")), "the customer screen shows the live transcript");
  click(p, p.d.getElementById("cs-hangup"));
  ok(await until(() => p.E("runLive.get('q3') && runLive.get('q3').res && runLive.get('q3').res.status") === 200), "Hang up ends the call and records it as the step's result");
  { const body = JSON.parse(p.E("runLive.get('q3').res.body"));
    ok(body.status === "ended" && body.transcript.length === 2 && body.transcript[1].role === "agent" && body.model === "gpt-realtime" && p.E("__rt.closed") && p.E("__rt.micStopped"), "with the transcript, and the connection and microphone closed"); }
  click(p, p.d.querySelector("[data-a=home]"));
  await until(() => p.E("home.on") && btn(p, /\+ New demo/)); // Home draws after its list loads
  click(p, btn(p, /\+ New demo/));
  await until(() => p.d.querySelector('[data-a=new-from][data-t=elevenlabs]'));
  click(p, p.d.querySelector('[data-a=new-from][data-t=elevenlabs]'));
  ok(await until(() => p.E("acct.demo && acct.demo.title") === "Voice agent with ElevenLabs"), "the ElevenLabs template opens too");
  p.E(`(() => { window.__el = { opts: null, ended: false };
    window.ElevenLabsClient = { Conversation: { startSession: async o => { __el.opts = o; setTimeout(() => { o.onConnect(); o.onMessage({ source: "ai", role: "agent", message: "Hi! How can I help?" }); }, 5);
      return { endSession: async () => { __el.ended = true; }, getId: () => "conv_test_1" }; } } };
    runLive.set("q2", { res: { status: 200, statusText: "OK", ms: 1, bytes: 9, headers: {}, bodyType: "text", contentType: "application/json",
      body: JSON.stringify({ signed_url: "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=a1&conversation_signature=s1" }) }, at: Date.now(), req: {}, filled: { auto: [], refs: [] } });
    const k = loadKeys(); k.elevenlabs = { key: "sk_fake_el" }; saveKeys(k);
    state.sel = "q3"; render(); })()`);
  ok(p.E("buildRun(byId.q2).error") && /Fill in \{agent_id\}/.test(p.E("buildRun(byId.q2).error") || ""), "the signed-URL step asks for your agent's id before it can be sent");
  ok(btn(p, /^Start the call$/) && !p.E("runLive.has('q3')"), "live results from the other demo don't carry over");
  click(p, btn(p, /^Start the call$/));
  ok(await until(() => /Hi! How can I help\?/.test(p.d.getElementById("cs-lines").textContent)), "Start the call runs the ElevenLabs SDK and shows the agent's words");
  ok(p.E("__el.opts.signedUrl") === "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=a1&conversation_signature=s1" && p.E("__el.opts.libsampleratePath") === "/vendor/libsamplerate.worklet.js", "with the signed URL from the server step, and the resampler served from this site, not a CDN");
  click(p, p.d.getElementById("cs-hangup"));
  ok(await until(() => p.E("runLive.get('q3') && runLive.get('q3').res && JSON.parse(runLive.get('q3').res.body).conversation_id") === "conv_test_1" && p.E("__el.ended")), "Hang up ends the conversation and records its id");
  p.E("csClose()");
  ok((await fetch(`${B}/vendor/elevenlabs-client.iife.js`, { method: "HEAD" })).status === 200 && (await fetch(`${B}/vendor/libsamplerate.worklet.js`, { method: "HEAD" })).status === 200, "the ElevenLabs SDK and resampler are served from this site");
  // importing files, signed in: each diagram becomes its own demo
  {
    const mk = title => ({ version: 1, title, participants: [{ id: "a", name: "A" }, { id: "b", name: "B" }], messages: [{ id: "m1", kind: "request", from: "a", to: "b", title: "Call", source: "x.ts:1" }] });
    p.w.__bundle = JSON.stringify({ sequence_demo: "bundle", version: 1, demos: [mk("Mapped: accounts"), mk("Mapped: payments")] });
    p.w.__one = JSON.stringify(mk("Mapped: one"));
    click(p, p.d.querySelector("[data-a=home]"));
    await until(() => p.E("home.on") && btn(p, /\+ New demo/));
    click(p, btn(p, /\+ New demo/));
    ok(await until(() => p.d.querySelector("#sheet [data-a=import-file]")), "New demo offers Import a file");
    p.E("importFile(new File([window.__bundle], 'bundle.json', { type: 'application/json' }))");
    ok(await until(() => p.E("home.on") && /Imported 2 demos: "Mapped: accounts", "Mapped: payments"/.test(p.d.getElementById("toastMsg").textContent), 6000), "importing a bundle makes one demo per diagram and shows them on Home");
    { const r = await (await alex.pf(`${B}/api/demos`)).json(), titles = r.owned.map(d => d.title);
      ok(titles.includes("Mapped: accounts") && titles.includes("Mapped: payments"), "both are saved in the account"); }
    p.E("importFile(new File([window.__one], 'one.json', { type: 'application/json' }))");
    ok(await until(() => p.E("acct.demo && acct.demo.title") === "Mapped: one" && !p.E("home.on") && p.E("FLOW.messages[0].source") === "x.ts:1", 6000), "importing one diagram saves it as a new demo and opens it, sources included");
  }
  click(p, p.d.querySelector("[data-a=account]"));
  await until(() => btn(p, /^Sign out$/));
  ok(btn(p, /Add a passkey/) && /Passkeys/.test(modalText(p)), "the account dialog offers passkeys");
  const opts = await p.E(`(async () => (await apiCall("/api/auth/webauthn-options/passkey?action=register")).data)()`);
  ok(opts && opts.action === "register" && opts.options && opts.options.user && opts.options.user.name === "alex@example.com", "a signed-in user can start adding a passkey");
  click(p, btn(p, /^Sign out$/));
  ok(await until(() => p.E("acct.user") === null && btn(p, /^Sign in$/)), "Sign out returns to signed-out");
  const anonOpts = await p.E(`(async () => (await apiCall("/api/auth/webauthn-options/passkey?action=register")).status)()`);
  ok(anonOpts !== 200, "signed out, nobody can register a passkey");
  p.close();
} catch (e) {
  failed++; console.log("FAIL threw: " + (e.stack || e));
} finally {
  server.kill(); upstream.close(); await sleep(100);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* leave it */ }
  if (failed && log) console.log("--- server log ---\n" + log.slice(-1500));
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
