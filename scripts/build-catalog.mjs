#!/usr/bin/env node
// Builds the endpoint catalog the editor's typeahead searches.
//
//   node scripts/build-catalog.mjs                     fetch every vendor, write catalog/
//   node scripts/build-catalog.mjs --only stripe,openai
//   node scripts/build-catalog.mjs --cache DIR         reuse downloads in DIR (writes them there too)
//
// Writes catalog/<vendor>.json and catalog/index.json. Every operation has a
// method, path, summary, its top-level parameters, an example request and an
// example response, so picking one fills a step without typing. Three readers:
//   - stripe:      OpenAPI plus Stripe's own example objects (fixtures3.json)
//   - claude-docs: Anthropic publishes no downloadable spec; each endpoint page
//                  of the API reference is Markdown with the method, path,
//                  parameters, an example request and an example response
//   - openapi:     any OpenAPI 3.x or Swagger 2.0 file, examples generated from
//                  the schemas where the spec has none
// The output carries no timestamp, so a run with no upstream change is no diff.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import YAML from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "catalog");
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const CACHE = arg("--cache");
const ONLY = arg("--only") ? new Set(arg("--only").split(",")) : null;
const UA = { "User-Agent": "sequence-demo-catalog (+https://github.com/gtfoo/sequence-demo)" };

const VENDORS = [
  { id: "stripe", name: "Stripe", reader: "stripe", homepage: "https://docs.stripe.com/api", source: "https://github.com/stripe/openapi", license: "MIT (Stripe, Inc.)",
    files: { spec: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json", fixtures: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/fixtures3.json" } },
  { id: "anthropic", name: "Claude (Anthropic)", reader: "claude-docs", homepage: "https://platform.claude.com/docs/en/api/overview", source: "https://platform.claude.com/llms.txt",
    license: "From Anthropic's public API reference; no downloadable spec is published", files: { index: "https://platform.claude.com/llms.txt" },
    key: "sk-ant-api03-…" },
  { id: "openai", name: "OpenAI (ChatGPT API)", reader: "openapi", homepage: "https://platform.openai.com/docs/api-reference", source: "https://github.com/openai/openai-openapi", license: "MIT (OpenAI)",
    files: { api: "https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml" },
    headers: { "Authorization": "Bearer sk-proj-…" }, post_headers: { "Content-Type": "application/json" } },
  { id: "elevenlabs", name: "ElevenLabs", reader: "openapi", homepage: "https://elevenlabs.io/docs/api-reference", source: "https://api.elevenlabs.io/openapi.json", license: "Published by ElevenLabs; no licence stated",
    files: { api: "https://api.elevenlabs.io/openapi.json" },
    headers: { "xi-api-key": "sk_3f9a…" }, post_headers: { "Content-Type": "application/json" } },
  { id: "twilio", name: "Twilio", reader: "openapi", homepage: "https://www.twilio.com/docs/usage/api", source: "https://github.com/twilio/twilio-oai", license: "MIT (Twilio)",
    files: { "Core API": "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_api_v2010.json",
             "Verify": "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_verify_v2.json" },
    headers: { "Authorization": "Basic QUMwMTIzNDU2Nzg5YWJjZGVm…" }, post_headers: { "Content-Type": "application/x-www-form-urlencoded" } },
  { id: "alpaca", name: "Alpaca", reader: "openapi", homepage: "https://docs.alpaca.markets/", source: "https://docs.alpaca.markets/us/v1.1/openapi/", license: "Published by Alpaca; no licence stated",
    files: { "Trading": "https://docs.alpaca.markets/us/v1.1/openapi/trading-api.json",
             "Broker": "https://docs.alpaca.markets/us/v1.1/openapi/broker-api.json",
             "Market Data": "https://docs.alpaca.markets/us/v1.1/openapi/market-data-api.json" },
    headers: { "APCA-API-KEY-ID": "PKTEST1A2B3C4D…", "APCA-API-SECRET-KEY": "…" }, post_headers: { "Content-Type": "application/json" } },
  { id: "cybersource", name: "CyberSource", reader: "openapi", homepage: "https://developer.cybersource.com/api-reference-assets/index.html", source: "https://github.com/CyberSource/cybersource-rest-client-node", license: "Published by CyberSource in its SDK; licence not asserted",
    files: { api: "https://raw.githubusercontent.com/CyberSource/cybersource-rest-client-node/master/generator/cybersource-rest-spec.json" },
    headers: { "v-c-merchant-id": "demo_merchant", "Date": "Fri, 28 Nov 2026 09:30:00 GMT", "Host": "apitest.cybersource.com", "Digest": "SHA-256=…",
      "Signature": "keyid=\"…\", algorithm=\"HmacSHA256\", headers=\"host date (request-target) digest v-c-merchant-id\", signature=\"…\"" },
    post_headers: { "Content-Type": "application/json" } }
];

/* ---------------- fetching, with an optional cache ---------------- */
async function fetchText(url) {
  const file = CACHE ? join(CACHE, createHash("sha1").update(url).digest("hex").slice(0, 16)) : null;
  if (file && existsSync(file)) return readFile(file, "utf8");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: UA });
    if (res.ok) {
      const t = await res.text();
      if (file) { await mkdir(CACHE, { recursive: true }); await writeFile(file, t); }
      return t;
    }
    if (attempt >= 3 || ![429, 500, 502, 503, 504].includes(res.status)) throw new Error(`${url}: HTTP ${res.status}`);
    await sleep(1500 * attempt);
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const parseSpec = (text, url) => /\.ya?ml($|\?)/.test(url) ? YAML.parse(text, { maxAliasCount: -1 }) : JSON.parse(text);

/* ---------------- shared helpers ---------------- */
const METHODS = ["get", "post", "put", "patch", "delete"];
const STATUS = { 200: "OK", 201: "Created", 202: "Accepted", 204: "No Content" };
const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function plain(text, max = 160) {
  let t = String(text || "").replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/gi, e => ENT[e] || " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]{1,2}([^`*_]+)[`*_]{1,2}/g, "$1").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(" "));
  return cut.slice(0, end > max * 0.6 ? end : max).replace(/[.,;:]$/, "") + "…";
}
const firstSentence = t => { const p = plain(t, 400); const m = /^(.{12,120}?[.!?])(\s|$)/.exec(p); return m ? m[1].replace(/\.$/, "") : plain(t, 90); };
const humanize = id => String(id || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().replace(/^./, c => c.toUpperCase());
const refName = ref => decodeURIComponent(ref.split("/").pop());
const singular = s => s.endsWith("ies") ? s.slice(0, -3) + "y" : s.endsWith("ses") ? s.slice(0, -2) : s.endsWith("s") ? s.slice(0, -1) : s;
const isScalar = v => v === null || ["string", "number", "boolean"].includes(typeof v);
const groupOf = path => (path.split("/").filter(s => s && !/^v\d|^\d{4}-\d\d-\d\d$|^\{/.test(s))[0] || "").replace(/[_-]/g, " ").replace(/\.json$/, "");

/* Keep examples small enough to read in a sidebar: arrays to two items, depth trimmed until under budget. */
function shrink(v, budget = 5000) {
  const cut = (x, d, max) => Array.isArray(x) ? (d >= max ? [] : x.slice(0, 2).map(y => cut(y, d + 1, max)))
    : x && typeof x === "object" ? (d >= max ? {} : Object.fromEntries(Object.entries(x).map(([k, y]) => [k, cut(y, d + 1, max)])))
    : typeof x === "string" && x.length > 300 ? x.slice(0, 297) + "…" : x;
  for (let max = 8; max >= 1; max--) { const r = cut(v, 0, max); if (JSON.stringify(r).length <= budget) return r; }
  return cut(v, 0, 1);
}

/* ---------------- generic OpenAPI 3 / Swagger 2 reader ---------------- */
function resolver(spec) {
  const get = ref => ref.startsWith("#/") ? ref.slice(2).split("/").reduce((o, k) => o == null ? o : o[decodeURIComponent(k).replace(/~1/g, "/").replace(/~0/g, "~")], spec) : null;
  const deref = (s, n = 0) => s && s.$ref && n < 30 ? deref(get(s.$ref), n + 1) : (s || {});
  return { get, deref };
}
const SAMPLE_BY_NAME = [
  [/e-?mail/i, "jenny.rosen@example.com"], [/phone|^to$|^from$/i, "+15558675310"], [/currency/i, "USD"], [/country/i, "US"],
  [/^symbol$/i, "AAPL"], [/first.?name/i, "Jenny"], [/last.?name/i, "Rosen"], [/^name$/i, "Demo"], [/url|uri|webhook/i, "https://example.com/hook"],
  [/^text$|^input$|^prompt$/i, "Hello, world"], [/voice.?id/i, "21m00Tcm4TlvDq8ikWAM"], [/model/i, "demo-model"]
];
function gen(schema, R, name = "", depth = 0, seen = new Set()) {
  let s = schema || {};
  if (s.$ref) { if (seen.has(s.$ref) || depth > 7) return undefined; seen = new Set(seen).add(s.$ref); s = R.deref(s); }
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s["x-example"] !== undefined) return s["x-example"];
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined && s.default !== null && typeof s.default !== "object") return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum.find(v => v !== null) ?? s.enum[0];
  if (s.allOf) {
    const parts = s.allOf.map(p => gen(p, R, name, depth, seen)).filter(v => v !== undefined);
    if (parts.every(p => p && typeof p === "object" && !Array.isArray(p))) return Object.assign({}, ...parts);
    return parts[0];
  }
  const alt = s.oneOf || s.anyOf;
  if (alt) { const pick = alt.find(x => { const d = R.deref(x); return d.type !== "null" && !(Array.isArray(d.type) && d.type.length === 1 && d.type[0] === "null"); }) || alt[0]; return gen(pick, R, name, depth, seen); }
  let t = Array.isArray(s.type) ? s.type.find(x => x !== "null") : s.type;
  if (!t) t = s.properties ? "object" : s.items ? "array" : (s.additionalProperties ? "object" : "string");
  if (t === "object") {
    if (depth >= 5) return {};
    const props = s.properties || {}, req = new Set(s.required || []), keys = Object.keys(props);
    const order = [...keys.filter(k => req.has(k)), ...keys.filter(k => !req.has(k))].slice(0, depth === 0 ? 16 : 10);
    const o = {};
    for (const k of order) { const v = gen(props[k], R, k, depth + 1, seen); if (v !== undefined) o[k] = v; }
    if (!keys.length && s.additionalProperties && typeof s.additionalProperties === "object") { const v = gen(s.additionalProperties, R, "key", depth + 1, seen); if (v !== undefined) o.key = v; }
    return o;
  }
  if (t === "array") { if (depth >= 6) return []; const v = gen(s.items || {}, R, singular(name), depth + 1, seen); return v === undefined ? [] : [v]; }
  if (t === "integer" || t === "number") return typeof s.minimum === "number" && s.minimum > 0 ? s.minimum : /amount|price|total/i.test(name) ? 1000 : 1;
  if (t === "boolean") return true;
  if (t === "null") return null;
  const f = s.format || "";
  if (f === "date-time") return "2026-11-28T09:30:00Z";
  if (f === "date") return "2026-11-28";
  if (f === "uuid") return "3f6c2b4e-8a1d-4c7e-9b2a-5d0e1f7a9c34";
  if (f === "email") return "jenny.rosen@example.com";
  if (f === "uri" || f === "url") return "https://example.com";
  if (f === "binary") return "@file";
  if (f === "byte") return "aGVsbG8=";
  if (s.pattern) { const m = /^\^?([A-Z]{2})\[0-9a-fA-F\]\{32\}\$?$/.exec(s.pattern); if (m) return m[1] + "x".repeat(32); }
  for (const [re, v] of SAMPLE_BY_NAME) if (re.test(name)) return v;
  if (/(^|_)id$|Id$|Sid$/.test(name)) return `${name.replace(/Sid$|Id$|_id$/, "").toLowerCase() || "id"}_123`;
  return name ? name.replace(/[_-]+/g, " ").trim() : "string";
}
const flatten = (obj, prefix = "", out = []) => {
  if (obj && typeof obj === "object" && !Array.isArray(obj)) { for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}[${k}]` : k, out); }
  else if (Array.isArray(obj)) obj.slice(0, 2).forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  else out.push([prefix, obj == null ? "" : String(obj)]);
  return out;
};
const pickType = types => ["application/json", "application/x-www-form-urlencoded", "multipart/form-data"].find(t => types.includes(t)) || types.find(t => /json/.test(t)) || types[0];

function readOpenAPI(spec, label, examples) {
  const R = resolver(spec), v2 = !!spec.swagger, ops = [];
  for (const [path, rawItem] of Object.entries(spec.paths || {})) {
    const item = R.deref(rawItem);
    for (const method of METHODS) {
      const op = item[method]; if (!op || op.deprecated) continue;
      const seenP = new Set(), params = [];
      for (const p0 of [...(item.parameters || []), ...(op.parameters || [])]) {
        const p = R.deref(p0); const key = p.in + ":" + p.name; if (!p.name || seenP.has(key)) continue; seenP.add(key); params.push(p);
      }
      // example path: fill each {param} from the spec, else a readable placeholder
      let example_path = path;
      for (const m of path.matchAll(/\{([^}]+)\}/g)) {
        const p = params.find(x => x.in === "path" && x.name === m[1]) || {};
        const v = p.example ?? gen(p.schema || (v2 ? p : {}), R, m[1]);
        example_path = example_path.replace(m[0], encodeURIComponent(String(v ?? `${m[1]}_123`)).replace(/%2F/g, "/"));
      }
      // request
      let request = null, content_type = null;
      if (v2) {
        const body = params.find(p => p.in === "body"), form = params.filter(p => p.in === "formData");
        if (body) { request = gen(body.schema, R, body.name); content_type = "application/json"; }
        else if (form.length) { request = form.map(p => [p.name, String(gen(p, R, p.name) ?? "")]); content_type = pickType(op.consumes || spec.consumes || ["application/x-www-form-urlencoded"]); }
      } else if (op.requestBody) {
        const rb = R.deref(op.requestBody), types = Object.keys(rb.content || {});
        if (types.length) {
          content_type = pickType(types);
          const c = rb.content[content_type] || {};
          const ex = c.example ?? (c.examples ? R.deref(Object.values(c.examples)[0]).value : undefined) ?? gen(c.schema, R, "");
          request = /json/.test(content_type) ? ex : flatten(ex);
        }
      }
      if (request && !Array.isArray(request)) request = shrink(request, 3000);
      if (Array.isArray(request)) request = request.slice(0, 14);
      // response: the first 2xx
      const code = Object.keys(op.responses || {}).filter(c => /^2\d\d$/.test(c)).sort()[0];
      let returns = null, response, response_type = null;
      if (code) {
        const r = R.deref(op.responses[code]);
        let schema = null, ex;
        if (v2) { schema = r.schema; ex = r.examples?.["application/json"]; response_type = schema ? "application/json" : null; }
        else {
          const types = Object.keys(r.content || {});
          if (types.length) {
            response_type = types.includes("application/json") ? "application/json" : types.find(t => /json/.test(t)) || types[0];
            const c = r.content[response_type] || {};
            schema = c.schema; ex = c.example ?? (c.examples ? R.deref(Object.values(c.examples)[0]).value : undefined);
          }
        }
        if (response_type && !/json/.test(response_type)) { response = null; }
        else if (ex !== undefined) response = shrink(ex);
        else if (schema && schema.$ref) {
          const name = refName(schema.$ref);
          if (!(name in examples)) examples[name] = shrink(gen(schema, R, "") ?? {});
          returns = { shape: "object", resource: name };
        } else if (schema) response = shrink(gen(schema, R, "") ?? {});
      }
      const summary = plain(op.summary || "", 90) || firstSentence(op.description) || humanize(op.operationId) || `${method.toUpperCase()} ${path}`;
      ops.push({
        id: `${label ? label.replace(/\W+/g, "") + ":" : ""}${op.operationId || method + path}`,
        method: method.toUpperCase(), path, example_path,
        summary, desc: plain(op.description, 200), group: plain((op.tags && op.tags[0]) || groupOf(path), 40), api: label || undefined,
        params: params.filter(p => p.in !== "header" && p.in !== "body").map(p => ({ name: p.name, in: p.in === "formData" ? "body" : p.in, required: !!p.required, type: R.deref(p.schema || p).type || "", desc: plain(p.description, 120) })),
        request, content_type,
        status: code ? `${code} ${STATUS[code] || ""}`.trim() : null,
        returns, response, response_type
      });
    }
  }
  return ops;
}

async function buildOpenAPI(v) {
  const examples = {}, ops = [], versions = [];
  for (const [label, url] of Object.entries(v.files)) {
    const spec = parseSpec(await fetchText(url), url);
    versions.push(spec.info?.version);
    ops.push(...readOpenAPI(spec, Object.keys(v.files).length > 1 ? label : "", examples));
  }
  return { version: versions.filter(Boolean).join(" · "), headers: v.headers || {}, post_headers: v.post_headers || {}, operations: ops, examples };
}

/* ---------------- Stripe: OpenAPI plus Stripe's own example objects ---------------- */
async function buildStripe(v) {
  const spec = JSON.parse(await fetchText(v.files.spec)), fixtures = JSON.parse(await fetchText(v.files.fixtures)).resources || {};
  const schemas = spec.components.schemas;
  const deref = s => { let n = 0; while (s && s.$ref && n++ < 10) s = schemas[refName(s.$ref)]; return s || {}; };
  const resourceOf = ref => schemas[refName(ref)]?.["x-resourceId"] || refName(ref);
  function returns(op) {
    const sch = op.responses?.["200"]?.content?.["application/json"]?.schema;
    if (!sch) return null;
    if (sch.$ref) return { shape: "object", resource: resourceOf(sch.$ref) };
    const p = sch.properties || {}, item = p.data?.items;
    if (item) { const ref = item.$ref || item.anyOf?.[0]?.$ref; return { shape: p.object?.enum?.[0] === "search_result" ? "search" : "list", resource: ref ? resourceOf(ref) : null }; }
    if (sch.anyOf?.[0]?.$ref) return { shape: "object", resource: resourceOf(sch.anyOf[0].$ref) };
    return null;
  }
  function exampleFor(name, schema, fixture) {
    const s = deref(schema);
    if (fixture && isScalar(fixture[name]) && fixture[name] !== null) return String(fixture[name]);
    if (s.enum && s.enum.length) return String(s.enum[0]);
    if (/email/.test(name)) return "jenny.rosen@example.com";
    if (name === "currency") return "usd";
    if (name === "country") return "US";
    if (/amount/.test(name)) return "2000";
    if (name === "customer") return fixtures.customer?.id || "cus_123";
    if (name === "payment_method") return fixtures.payment_method?.id || "pm_card_visa";
    if (name === "description") return "Demo";
    if (s.type === "boolean") return "true";
    if (s.type === "integer" || s.type === "number") return "1";
    if (s.anyOf) { const first = s.anyOf.map(deref).find(x => x.type && x.type !== "object" && x.type !== "array"); if (first) return exampleFor(name, first, null); }
    return s.type === "string" ? name.replace(/_/g, " ") : null;
  }
  const ops = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method]; if (!op) continue;
      const ret = returns(op), fixture = ret && fixtures[ret.resource] ? fixtures[ret.resource] : null;
      const segs = path.split("/"); let example_path = path;
      segs.forEach((seg, i) => {
        const m = /^\{(.+)\}$/.exec(seg); if (!m) return;
        const guess = [singular(segs[i - 1] || ""), m[1], singular(m[1])].find(k => fixtures[k]?.id);
        example_path = example_path.replace(seg, guess ? fixtures[guess].id : `${m[1]}_123`);
      });
      const params = [];
      for (const p of op.parameters || []) if (p.name !== "expand") params.push({ name: p.name, in: p.in, required: !!p.required, type: deref(p.schema).type || "", desc: plain(p.description, 120) });
      const body = op.requestBody?.content?.["application/x-www-form-urlencoded"]?.schema, bodyProps = body?.properties || {}, required = new Set(body?.required || []);
      for (const [name, s] of Object.entries(bodyProps)) { if (name === "expand") continue; const d = deref(s); params.push({ name, in: "body", required: required.has(name), type: d.type || (d.anyOf ? "mixed" : ""), desc: plain(s.description || d.description, 120) }); }
      const example = [], add = (k, val) => { if (val != null && !example.some(([x]) => x === k)) example.push([k, val]); };
      for (const name of required) {
        const s = deref(bodyProps[name]);
        if (s.type === "object" && s.properties) { for (const sub of s.required || []) add(`${name}[${sub}]`, exampleFor(sub, s.properties[sub], fixture?.[name])); }
        else add(name, exampleFor(name, bodyProps[name], fixture));
      }
      if (method === "post") {
        for (const [name, s] of Object.entries(bodyProps)) {
          if (example.length >= 8) break;
          if (name === "expand" || name === "metadata" || required.has(name)) continue;
          const d = deref(s);
          if (fixture && isScalar(fixture[name]) && fixture[name] !== null && d.type !== "object" && d.type !== "array") add(name, exampleFor(name, s, fixture));
        }
        if (bodyProps.metadata && example.length < 9) add("metadata[order_id]", "6735");
      }
      ops.push({ id: op.operationId || `${method}_${path}`, method: method.toUpperCase(), path, example_path,
        summary: plain(op.summary || "", 90), desc: plain(op.description, 200), group: (path.split("/")[2] || "").replace(/_/g, " "), params,
        request: method === "get" || method === "delete" ? null : example, content_type: method === "post" ? "application/x-www-form-urlencoded" : null,
        status: "200 OK", returns: ret });
    }
  }
  const used = new Set(ops.map(o => o.returns?.resource).filter(Boolean)), examples = {};
  for (const r of used) if (fixtures[r]) examples[r] = shrink(fixtures[r], 9000);
  return { version: spec.info.version, headers: { "Authorization": "Bearer sk_test_51NxR2…", "Stripe-Version": spec.info.version },
    post_headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": "a1b2c3d4-demo" }, operations: ops, examples };
}

/* ---------------- Claude: the API reference, one Markdown page per endpoint ---------------- */
function parseClaudePage(md, url, key) {
  const head = /\*\*(GET|POST|PUT|PATCH|DELETE)\*\*\s+`([^`]+)`/.exec(md);
  if (!head) return null;
  const title = (/^title:\s*(.+)$/m.exec(md) || [])[1] || "";
  const after = md.slice(head.index + head[0].length);
  const desc = plain((after.split(/\n## /)[0] || "").trim(), 200);
  const section = name => { const m = new RegExp(`\\n## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(md); return m ? m[1] : ""; };
  const params = [];
  for (const [label, where] of [["Path parameters", "path"], ["Query parameters", "query"], ["Body parameters", "body"]]) {
    const body = section(label);
    for (const m of body.matchAll(/^- `([^:`]+):\s*([^`]*)`\s*\n+((?:  .*\n?)*)/gm)) {
      const type = m[2].trim();
      params.push({ name: m[1].replace(/"/g, ""), in: where, required: !/^optional\b/.test(type), type: type.replace(/^optional\s+/, "").slice(0, 40), desc: plain(m[3], 120) });
    }
  }
  const ex = section("Example");
  const curl = (/```bash\n([\s\S]*?)```/.exec(ex) || [])[1] || "";
  const curlUrl = (/curl\s+(?:-X\s+\w+\s+)?["']?(https:\/\/api\.anthropic\.com[^\s"'\\]+)/.exec(curl) || [])[1] || "";
  const headers = {};
  for (const m of curl.matchAll(/-H\s+(['"])([^:]+):\s*(.*?)\1/g)) headers[m[2].trim()] = m[3].replace(/\$\{?ANTHROPIC_API_KEY\}?/g, key).replace(/\$\{?ANTHROPIC_ADMIN_KEY\}?/g, "sk-ant-admin01-…");
  let request = null;
  const dm = /(?:-d|--data(?:-raw)?)\s+'([\s\S]*?)'\s*(?:\\\s*)?$/m.exec(curl);
  if (dm) { try { request = JSON.parse(dm[1].replace(/'\\''/g, "'")); } catch { request = null; } }
  let form = null;
  if (!request && /\s-F\s/.test(curl)) form = [...curl.matchAll(/-F\s+(['"])([^=]+)=(.*?)\1/g)].map(m => [m[2], m[3]]);
  const respM = /### Response \((\d{3})\)\s*\n+```json\n([\s\S]*?)```/.exec(ex);
  let response = null; if (respM) { try { response = shrink(JSON.parse(respM[2]), 6000); } catch { response = null; } }
  const path = head[2], example_path = curlUrl ? new URL(curlUrl).pathname + new URL(curlUrl).search : path;
  return {
    id: url.replace(/^.*\/docs\/en\/api\//, "").replace(/\.md$/, ""), method: head[1], path, example_path,
    summary: plain(title, 90), desc, group: plain(groupOf(path), 40), beta: /\/api\/beta\//.test(url) || undefined,
    params, request: form || (request ? shrink(request, 3000) : null),
    content_type: form ? "multipart/form-data" : request ? "application/json" : null,
    headers: Object.keys(headers).length ? headers : undefined,
    status: respM ? `${respM[1]} ${STATUS[respM[1]] || ""}`.trim() : "200 OK", response
  };
}
async function buildClaudeDocs(v) {
  const index = await fetchText(v.files.index);
  const links = [...index.matchAll(/\[([^\]]+)\]\((https:\/\/platform\.claude\.com\/docs\/en\/api\/[^)]+\.md)\)/g)].map(m => ({ title: m[1], url: m[2] }));
  const titles = new Set(links.map(l => l.title));
  const wanted = links.filter(l => !(/\(Beta\)$/.test(l.title) && titles.has(l.title.replace(/\s*\(Beta\)$/, ""))));
  const ops = [], seen = new Set();
  let next = 0;
  async function worker() {
    while (next < wanted.length) {
      const l = wanted[next++];
      let md; try { md = await fetchText(l.url); } catch (e) { console.warn(`  skip ${l.url}: ${e.message}`); continue; }
      if (!CACHE) await sleep(150);
      const op = parseClaudePage(md, l.url, v.key);
      if (op && !seen.has(op.method + " " + op.path)) { seen.add(op.method + " " + op.path); ops.push(op); }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (ops.length < 20) throw new Error(`claude-docs: only ${ops.length} endpoint pages parsed - the page format may have changed`);
  ops.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const version = Object.values(ops.find(o => o.headers?.["anthropic-version"])?.headers || {}).length ? ops.find(o => o.headers?.["anthropic-version"]).headers["anthropic-version"] : "";
  return { version, headers: { "x-api-key": v.key, "anthropic-version": version || "2023-06-01" }, post_headers: { "Content-Type": "application/json" }, operations: ops, examples: {} };
}

/* ---------------- main ---------------- */
const READERS = { "stripe": buildStripe, "claude-docs": buildClaudeDocs, "openapi": buildOpenAPI };
await mkdir(OUT, { recursive: true });
let index = { vendors: [] };
try { index = JSON.parse(await readFile(join(OUT, "index.json"), "utf8")); } catch { /* first run */ }
const failures = [];
for (const v of VENDORS) {
  if (ONLY && !ONLY.has(v.id)) continue;
  try {
    const built = await READERS[v.reader](v);
    if (!built.operations.length) throw new Error("no operations parsed - refusing to write an empty catalog");
    built.operations.sort((a, b) => (a.api || "").localeCompare(b.api || "") || a.path.localeCompare(b.path) || METHODS.indexOf(a.method.toLowerCase()) - METHODS.indexOf(b.method.toLowerCase()));
    const ids = new Set(); for (const o of built.operations) { let id = o.id, n = 2; while (ids.has(id)) id = `${o.id}#${n++}`; o.id = id; ids.add(id); }
    const withResponse = built.operations.filter(o => o.response != null || (o.returns && built.examples[o.returns.resource] !== undefined) || (o.response_type && !/json/.test(o.response_type))).length;
    const doc = { vendor: v.id, name: v.name, homepage: v.homepage, source: v.source, license: v.license, ...built };
    // Ids shaped like real credentials (Twilio's AC/SK + 32 hex, even all-"a" placeholders)
    // trip secret scanners and read as real keys in a demo. Write them with x's instead.
    const text = JSON.stringify(doc).replace(/\b([A-Z]{2})[0-9a-fA-F]{32}\b/g, (_, p) => p + "x".repeat(32));
    await writeFile(join(OUT, `${v.id}.json`), text + "\n");
    index.vendors = index.vendors.filter(x => x.id !== v.id);
    index.vendors.push({ id: v.id, name: v.name, version: built.version, operations: built.operations.length, source: v.source, license: v.license, file: `catalog/${v.id}.json` });
    console.log(`${v.id}: ${built.operations.length} operations, ${withResponse} with an example response, ${(text.length / 1024).toFixed(0)} KB`);
  } catch (e) {
    failures.push(v.id);
    console.error(`!! ${v.id}: ${e.message} - keeping the previous catalog/${v.id}.json`);
  }
}
index.vendors.sort((a, b) => VENDORS.findIndex(v => v.id === a.id) - VENDORS.findIndex(v => v.id === b.id));
await writeFile(join(OUT, "index.json"), JSON.stringify(index, null, 2) + "\n");
if (failures.length) { console.error(`failed: ${failures.join(", ")}`); process.exitCode = 1; }
