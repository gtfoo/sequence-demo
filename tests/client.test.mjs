// End-to-end checks of the page's account features against a real API server:
// the real page (as the server sends it) in jsdom, each person with their own
// cookie jar, signing in through the real magic link from the email outbox.
// Usage: node tests/client.test.mjs   (needs out/ built: npm run build)
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "seqdemo-client-"));
const PORT = 3990 + 5 + Math.floor(Math.random() * 4);
const B = `http://127.0.0.1:${PORT}`;
const OUTBOX = join(dir, "outbox.jsonl");
let passed = 0, failed = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); c ? passed++ : failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(20); } return false; }

const server = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
  env: { ...process.env, DATA_DIR: join(dir, "data"), AUTH_SECRET: randomBytes(32).toString("base64"), AUTH_RESEND_KEY: "re_test",
    AUTH_PASSKEYS: "1", EMAIL_OUTBOX: OUTBOX, PORT: String(PORT), STATIC_DIR: join(ROOT, "out"), SERVE_STATIC: "1" },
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
const click = (p, el) => el.dispatchEvent(new p.w.MouseEvent("click", { bubbles: true }));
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
  ok(p.E("acct.user && acct.user.email") === "alex@example.com" && btn(p, /^My demos$/), "signed in: My demos and the account button appear");

  // save the browser's flow as a demo
  click(p, btn(p, /^My demos$/));
  ok(await until(() => /Nothing saved yet/.test(modalText(p))), "My demos starts empty");
  click(p, btn(p, /Save this flow as a demo/));
  ok(await until(() => p.E("acct.demo && acct.demo.role") === "owner"), "Save this flow as a demo creates it");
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
  ok(await until(() => /Shared with you/.test(modalText(q)) && /alex@example\.com · can edit/.test(modalText(q))), "and finds it under Shared with you");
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

  // back to the browser draft, delete, sign out
  p.E("closeModal(true)");
  click(p, btn(p, /^My demos$/));
  await until(() => /Open this browser's draft/.test(modalText(p)));
  click(p, btn(p, /Open this browser's draft/));
  ok(await until(() => p.E("acct.demo") === null && p.w.location.pathname === "/"), "Open this browser's draft leaves the saved demo");
  click(p, btn(p, /^My demos$/));
  await until(() => p.d.querySelector(`[data-a=delete-demo][data-id="${id}"]`));
  const del = p.d.querySelector(`[data-a=delete-demo][data-id="${id}"]`);
  click(p, del); ok(/Click again/.test(del.textContent), "deleting asks for a second click");
  click(p, del);
  ok(await until(async () => (await alex.pf(`${B}/api/demos/${id}`)).status === 404), "the second click deletes it");
  p.E("closeModal(true)");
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
  server.kill(); await sleep(100);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* leave it */ }
  if (failed && log) console.log("--- server log ---\n" + log.slice(-1500));
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
