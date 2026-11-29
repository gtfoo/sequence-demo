// End-to-end checks of the API: a real server on a throwaway database, signed in
// through the real magic-link flow (emails land in an outbox file instead of Resend).
// Usage: node tests/api.test.mjs
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "seqdemo-api-"));
// A port the OS says is free right now. A random pick from a few fixed ports
// collided with the previous suite's server still releasing its port.
const PORT = await new Promise((res, rej) => { const srv = net.createServer(); srv.once("error", rej); srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => res(port)); }); });
const B = `http://127.0.0.1:${PORT}`;
const OUTBOX = join(dir, "outbox.jsonl");
let passed = 0, failed = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); c ? passed++ : failed++; };

const server = spawn(process.execPath, [join(ROOT, "server/index.mjs")], {
  env: { ...process.env, DATA_DIR: join(dir, "data"), AUTH_SECRET: randomBytes(32).toString("base64"), AUTH_RESEND_KEY: "re_test",
    AUTH_PASSKEYS: "1", EMAIL_OUTBOX: OUTBOX, PORT: String(PORT), STATIC_DIR: join(ROOT, "out"), SERVE_STATIC: "1" },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A tiny cookie-keeping client: one per person. */
function client() {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  async function req(path, { method = "GET", json, form, headers = {}, redirect = "manual" } = {}) {
    const h = { cookie: cookieHeader(), ...headers };
    let body;
    if (json !== undefined) { body = JSON.stringify(json); h["content-type"] = "application/json"; }
    if (form) { body = new URLSearchParams(form).toString(); h["content-type"] = "application/x-www-form-urlencoded"; }
    if (method !== "GET") h.origin = h.origin || B;
    const res = await fetch(B + path, { method, headers: h, body, redirect });
    for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return res;
  }
  return {
    req,
    async json(path, opts) { const r = await req(path, opts); let data = null; try { data = await r.json(); } catch { /* empty */ } return { status: r.status, data }; },
    async signIn(email) {
      const { csrfToken } = await (await req("/api/auth/csrf")).json();
      await req("/api/auth/signin/resend", { method: "POST", form: { email, csrfToken, callbackUrl: B + "/" } });
      const mail = readFileSync(OUTBOX, "utf8").trim().split("\n").map(l => JSON.parse(l)).reverse().find(m => m.to === email.toLowerCase() && /sign-in link/.test(m.subject));
      const link = mail.text.match(/https?:\/\/\S+/)[0].replace(/^https?:\/\/[^/]+/, "");
      await req(link);
    }
  };
}
const flow = (title, n = 2) => ({ title, summary: `${title} summary`, participants: [{ id: "a", name: "A" }, { id: "b", name: "B" }], messages: Array.from({ length: n }, (_, i) => ({ id: "m" + i, kind: "request", from: "a", to: "b", title: "Step " + i })) });

try {
  for (let i = 0; i < 50 && !/api on/.test(log); i++) await sleep(100);
  ok(/auth on, passkeys on/.test(log), "server boots with sign-in and passkeys on");

  const anon = client(), alex = client(), sam = client(), eve = client();
  ok((await anon.json("/api/me")).data.user === null, "anonymous /api/me has no user");
  ok((await anon.json("/api/demos")).status === 401, "listing demos needs sign-in");

  await alex.signIn("Alex@Example.com");
  const me = (await alex.json("/api/me")).data.user;
  ok(me && me.email === "alex@example.com", "magic link signs in (address lowercased)");

  // create, read, save with optimistic concurrency
  const created = await alex.json("/api/demos", { method: "POST", json: { data: flow("Card payment") } });
  ok(created.status === 201 && created.data.role === "owner" && created.data.visibility === "private" && /^[a-zA-Z0-9]{14}$/.test(created.data.id), "create a demo: private, owned, unguessable id");
  const id = created.data.id;
  ok((await alex.json("/api/demos")).data.owned.some(d => d.id === id && d.title === "Card payment"), "it is listed under my demos");
  { const t = (await alex.json("/api/demos")).data.owned.find(d => d.id === id).thumb;
    ok(t && t.p.length === 2 && t.p[0][0] === "A" && t.m.length === 2 && t.m[0].join() === "0,1,0" && t.n === 2, "the list carries a small thumbnail outline, not the whole flow"); }
  const save1 = await alex.json(`/api/demos/${id}`, { method: "PUT", json: { data: flow("Card payment v2", 3), version: 1 } });
  ok(save1.status === 200 && save1.data.version === 2 && save1.data.title === "Card payment v2", "save with the current version bumps it");
  const stale = await alex.json(`/api/demos/${id}`, { method: "PUT", json: { data: flow("Old tab"), version: 1 } });
  ok(stale.status === 409 && stale.data.version === 2, "a save from a stale copy is refused with the current version");
  ok((await alex.json(`/api/demos/${id}`, { method: "PUT", json: { data: { nope: 1 }, version: 2 } })).status === 400, "a body that is not a flow is refused");

  // private: nobody else, and not found looks the same as not allowed
  ok((await anon.json(`/api/demos/${id}`)).status === 401, "a private demo asks a signed-out visitor to sign in");
  await eve.signIn("eve@example.com");
  ok((await eve.json(`/api/demos/${id}`)).status === 404 && (await eve.json("/api/demos/doesnotexist00")).status === 404, "a stranger gets the same 404 as for a demo that does not exist");
  const previewPrivate = await (await anon.req(`/d/${id}`)).text();
  ok(!/og:title/.test(previewPrivate) && !previewPrivate.includes("Card payment v2"), "a private demo's title never appears in its link preview");

  // invite one person as editor
  const inv = await alex.json(`/api/demos/${id}/members`, { method: "POST", json: { email: "Sam@Example.com", role: "editor" } });
  ok(inv.status === 201 && inv.data.emailed && inv.data.role === "editor", "invite someone by email as editor");
  const mail = readFileSync(OUTBOX, "utf8").trim().split("\n").map(l => JSON.parse(l)).find(m => m.to === "sam@example.com");
  ok(mail && mail.text.includes(`/d/${id}`) && /shared "Card payment v2"/.test(mail.subject), "the invitation email links to the demo");
  ok((await eve.json(`/api/demos/${id}/members`, { method: "POST", json: { email: "x@example.com" } })).status === 404, "only people who can see a demo can try to share it");
  await sam.signIn("sam@example.com");
  ok((await sam.json("/api/demos")).data.shared.some(d => d.id === id && d.role === "editor" && d.owner === "alex@example.com"), "after signing in, the invitee sees it under shared with me");
  const samSave = await sam.json(`/api/demos/${id}`, { method: "PUT", json: { data: flow("Edited by Sam"), version: 2 } });
  ok(samSave.status === 200 && samSave.data.version === 3, "an editor can save");
  ok((await sam.json(`/api/demos/${id}`, { method: "PATCH", json: { visibility: "public" } })).status === 403, "an editor cannot change visibility");
  ok((await sam.json(`/api/demos/${id}`, { method: "DELETE" })).status === 403, "an editor cannot delete");
  await alex.json(`/api/demos/${id}/members`, { method: "POST", json: { email: "sam@example.com", role: "viewer" } });
  ok((await sam.json(`/api/demos/${id}`, { method: "PUT", json: { data: flow("x"), version: 3 } })).status === 403, "downgraded to viewer: can no longer save");

  // link sharing
  ok((await alex.json(`/api/demos/${id}`, { method: "PATCH", json: { visibility: "link" } })).data.visibility === "link", "turn on the view-only link");
  const viaLink = await anon.json(`/api/demos/${id}`);
  ok(viaLink.status === 200 && viaLink.data.role === "viewer" && viaLink.data.data.title === "Edited by Sam" && viaLink.data.owner === undefined, "anyone with the link can view, and does not see the owner's email");
  ok((await anon.json(`/api/demos/${id}`, { method: "PUT", json: { data: flow("x"), version: 3 } })).status === 401, "but cannot save");
  ok((await anon.json("/api/gallery")).data.demos.every(d => d.id !== id), "a link-only demo is not in the gallery");
  ok(/og:title" content="Edited by Sam · Sequence Demo"/.test(await (await anon.req(`/d/${id}`)).text()), "a shared link gets a link preview");

  // public gallery, and copying a template
  await alex.json(`/api/demos/${id}`, { method: "PATCH", json: { visibility: "public" } });
  const gal = await anon.json("/api/gallery?q=sam");
  ok(gal.data.demos.some(d => d.id === id && d.published_at), "a public demo is in the gallery and searchable");
  ok(gal.data.demos.every(d => d.thumb && !("data" in d)), "gallery entries have thumbnails and never the full flow");
  const copy = await eve.json(`/api/demos/${id}/copy`, { method: "POST", json: {} });
  ok(copy.status === 201 && copy.data.role === "owner" && copy.data.visibility === "private" && copy.data.title === "Copy of Edited by Sam", "anyone signed in can copy a public demo into their own");
  await alex.json(`/api/demos/${id}`, { method: "PATCH", json: { visibility: "private" } });
  ok((await anon.json(`/api/demos/${id}`)).status === 401 && !(await anon.json("/api/gallery")).data.demos.some(d => d.id === id), "making it private again closes the link and removes it from the gallery");

  // cross-site requests, removal, sign out everywhere, delete
  ok((await alex.json(`/api/demos/${id}`, { method: "DELETE", headers: { origin: "https://evil.example" } })).status === 403, "a request from another site is refused");
  ok((await sam.json(`/api/demos/${id}/members/sam@example.com`, { method: "DELETE" })).status === 204 && (await sam.json(`/api/demos/${id}`)).status === 404, "an invitee can leave a demo");
  await alex.json("/api/me/signout-everywhere", { method: "POST", json: {} });
  ok((await alex.json("/api/me")).data.user === null, "sign out everywhere ends existing sessions");
  await alex.signIn("alex@example.com");
  ok((await alex.json(`/api/demos/${id}`, { method: "DELETE" })).status === 204 && (await alex.json(`/api/demos/${id}`)).status === 404, "the owner can delete");

  // pages
  for (const p of ["/", "/gallery", "/signin", "/signin/check-email"]) ok((await anon.req(p)).status === 200, `${p} serves the page`);
  ok((await anon.json("/api/nope")).status === 404, "unknown API paths are 404 JSON");
} catch (e) {
  failed++; console.log("FAIL threw: " + (e.stack || e));
} finally {
  server.kill();
  await sleep(100);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* leave it */ }
  if (failed && log) console.log("--- server log ---\n" + log.slice(-2000));
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
