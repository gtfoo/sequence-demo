/**
 * The relay: send one API request to a vendor on the signed-in user's behalf
 * and hand the response back. Browsers can't call most vendor APIs directly
 * (CORS), so the page sends {vendor, method, url, headers, body} here.
 *
 * What makes this safe to run on a shared box, all enforced here:
 *  - signed-in users only, same-site JSON requests only
 *  - the URL must be https on a host the vendor's own allowlist names; anything
 *    else is refused, so this is never an open proxy
 *  - every resolved address must be public (no loopback, private, link-local
 *    or carrier-grade NAT ranges), as a second line behind the allowlist
 *  - redirects are returned, never followed
 *  - size, time and rate limits per user
 *  - the user's API key arrives in the headers, is used for this one request,
 *    and is never stored or logged; the log line names only vendor, host, status
 */
import express from "express";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { currentUser } from "./auth.mjs";

const VENDOR_HOSTS = {
  stripe: ["api.stripe.com"],
  anthropic: ["api.anthropic.com"],
  openai: ["api.openai.com"],
  elevenlabs: ["api.elevenlabs.io"],
  twilio: ["api.twilio.com", "verify.twilio.com"],
  alpaca: ["paper-api.alpaca.markets", "api.alpaca.markets", "data.alpaca.markets", "broker-api.sandbox.alpaca.markets"]
};
// Tests only: one plain-http local upstream, named by the test, never set in production.
const TEST_HOST = process.env.RUN_TEST_HOST || "";
const TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS || 60000);
const MAX_RESPONSE = Number(process.env.RUN_MAX_BYTES || 5 * 1024 * 1024); // keeps the process far under its 160 MB cap
const PER_MINUTE = Number(process.env.RUN_PER_MINUTE || 30);
const PER_DAY = Number(process.env.RUN_PER_DAY || 500);
const CONCURRENT = 2;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const DROP_REQUEST = new Set(["host", "cookie", "origin", "referer", "content-length", "connection", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "proxy-authorization", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"]);
const KEEP_RESPONSE = /^(content-type|content-length|location|request-id|x-request-id|idempotency-key|stripe-should-retry|openai-processing-ms|x-ratelimit-[\w-]+|retry-after|anthropic-ratelimit-[\w-]+|twilio-request-id|x-character-count|apca-[\w-]+)$/i;

/* ---------------- limits, per user, in memory ---------------- */
const usage = new Map(); // userId -> { minute: [times], day: [times], inflight }
function admit(userId) {
  const now = Date.now(), u = usage.get(userId) || { minute: [], day: [], inflight: 0 };
  u.minute = u.minute.filter(t => now - t < 60e3); u.day = u.day.filter(t => now - t < 864e5);
  usage.set(userId, u);
  if (u.inflight >= CONCURRENT) return "wait for your other request to finish";
  if (u.minute.length >= PER_MINUTE) return `limit of ${PER_MINUTE} requests a minute reached`;
  if (u.day.length >= PER_DAY) return `limit of ${PER_DAY} requests a day reached`;
  u.minute.push(now); u.day.push(now); u.inflight++;
  return null;
}
const release = userId => { const u = usage.get(userId); if (u) u.inflight = Math.max(0, u.inflight - 1); };

/* ---------------- address checks ---------------- */
function privateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v === "::" || v === "::1") return true;
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  return /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff");
}
async function checkTarget(vendor, rawUrl) {
  let url; try { url = new URL(rawUrl); } catch { return { error: "that isn't a valid URL" }; }
  if (url.username || url.password) return { error: "credentials in the URL aren't allowed; use the API keys dialog" };
  const test = TEST_HOST && vendor === "testvendor" && url.host === TEST_HOST && url.protocol === "http:";
  if (!test) {
    const hosts = VENDOR_HOSTS[vendor];
    if (!hosts) return { error: `sending to ${vendor} isn't supported yet` };
    if (url.protocol !== "https:") return { error: "only https URLs can be sent" };
    if (url.port && url.port !== "443") return { error: "only the standard https port can be used" };
    if (!hosts.includes(url.hostname)) return { error: `${url.hostname} isn't one of ${vendor}'s API hosts (${hosts.join(", ")})` };
    let addrs;
    try { addrs = await lookup(url.hostname, { all: true }); } catch { return { error: `couldn't resolve ${url.hostname}` }; }
    if (!addrs.length || addrs.some(a => privateAddress(a.address))) return { error: `${url.hostname} resolves to a private address; refusing` };
  }
  return { url };
}

/* ---------------- the route ---------------- */
export const runRouter = express.Router();
runRouter.post("/run", (req, res, next) => {
  const origin = req.get("origin");
  try { if (!origin || new URL(origin).host !== req.get("host")) return res.status(403).json({ error: "cross-site request refused" }); }
  catch { return res.status(403).json({ error: "cross-site request refused" }); }
  if (!req.is("application/json")) return res.status(415).json({ error: "send JSON" });
  next();
}, express.json({ limit: "1mb" }), async (req, res) => {
  res.set("Cache-Control", "no-store");
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: "sign in to send requests" });
  const { vendor, method: m0, url: rawUrl, headers: h0 = {}, body = null } = req.body || {};
  const method = String(m0 || "").toUpperCase();
  if (!METHODS.has(method)) return res.status(400).json({ error: "method must be GET, POST, PUT, PATCH or DELETE" });
  if (body != null && typeof body !== "string") return res.status(400).json({ error: "body must be a string" });
  if (body && (method === "GET" || method === "DELETE") && body.length) return res.status(400).json({ error: `${method} requests have no body here` });
  const target = await checkTarget(String(vendor || ""), String(rawUrl || ""));
  if (target.error) return res.status(400).json({ error: target.error });

  const headers = {};
  for (const [k, v] of Object.entries(h0 && typeof h0 === "object" ? h0 : {})) {
    const name = String(k).trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name) || DROP_REQUEST.has(name.toLowerCase())) continue;
    const val = String(v);
    if (/[\r\n]/.test(val) || val.length > 8192) return res.status(400).json({ error: `header ${name} has an invalid value` });
    headers[name] = val;
  }
  headers["User-Agent"] = headers["User-Agent"] || "SequenceDemo/1.0 (+https://sequence-demo.gtfoo.com)";

  const refused = admit(user.id);
  if (refused) return res.status(429).json({ error: refused });
  const started = Date.now(), ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let status = 0;
  try {
    const up = await fetch(target.url, { method, headers, body: body || undefined, redirect: "manual", signal: ctrl.signal });
    status = up.status;
    const chunks = []; let size = 0, tooBig = false;
    if (up.body) {
      for await (const chunk of up.body) {
        size += chunk.length;
        if (size > MAX_RESPONSE) { tooBig = true; break; } // leaving the loop cancels the download
        chunks.push(chunk);
      }
    }
    if (tooBig) {
      status = 502;
      const limit = MAX_RESPONSE >= 1048576 ? `${Math.round(MAX_RESPONSE / 1048576)} MB` : `${Math.round(MAX_RESPONSE / 1024)} KB`;
      return res.status(502).json({ error: `the response is larger than ${limit}; try a smaller request` });
    }
    const buf = Buffer.concat(chunks), type = up.headers.get("content-type") || "";
    const textual = !type || /json|^text\/|xml|javascript|x-www-form-urlencoded|event-stream/i.test(type);
    const outHeaders = {};
    up.headers.forEach((v, k) => { if (KEEP_RESPONSE.test(k)) outHeaders[k] = v; });
    res.json({
      status: up.status, statusText: up.statusText, ms: Date.now() - started, bytes: buf.length,
      headers: outHeaders, bodyType: textual ? "text" : "binary", contentType: type,
      body: textual ? buf.toString("utf8") : buf.toString("base64")
    });
  } catch (err) {
    const timedOut = ctrl.signal.aborted;
    status = timedOut ? 504 : 502;
    if (!res.headersSent) res.status(status).json({ error: timedOut ? `no answer from ${target.url.hostname} within ${Math.round(TIMEOUT_MS / 1000)} s` : `couldn't reach ${target.url.hostname}` });
  } finally {
    clearTimeout(timer); release(user.id);
    console.log(`run ${vendor} ${method} ${target.url.hostname} -> ${status} ${Date.now() - started}ms`); // never the path, headers or body
  }
});
