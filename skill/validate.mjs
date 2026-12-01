#!/usr/bin/env node
// Checks a Sequence Demo diagram (or bundle) before you hand it over.
// Usage, from the repo root:  node validate.mjs sequence-demo.json
// No dependencies. Exit code 1 if there are errors.
//
// It checks: the structure Sequence Demo expects, that every `source` points at
// a file and line that exist (relative to the current directory), and that no
// secret slipped in: common key formats, and any value from this repo's .env files.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const file = process.argv[2];
if (!file) { console.error("usage: node validate.mjs <diagram.json>"); process.exit(2); }
let doc;
try { doc = JSON.parse(readFileSync(file, "utf8")); }
catch (e) { console.error(`✖ ${file} isn't valid JSON: ${e.message}`); process.exit(1); }

const errors = [], warnings = [];
const KINDS = ["request", "response", "async", "divider", "end", "goto"], ARROWS = ["request", "response", "async"];
const COLORS = ["slate", "blue", "teal", "violet", "pink", "amber", "green", "red"];
const APIS = ["stripe", "anthropic", "openai", "elevenlabs", "twilio", "alpaca", "cybersource"];
const ID = /^[a-z0-9]{1,40}$/;

/* ---------- secrets ---------- */
const KEY_PATTERNS = [
  [/\bsk_live_[A-Za-z0-9]{10,}/, "a live Stripe secret key"], [/\b(sk|rk)_test_[A-Za-z0-9]{20,}/, "a Stripe test key"],
  [/\bwhsec_[A-Za-z0-9]{20,}/, "a Stripe webhook secret"], [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "an Anthropic API key"],
  [/\bsk-(proj-)?[A-Za-z0-9_-]{32,}/, "an OpenAI-style API key"], [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}/, "a GitHub token"], [/\bgithub_pat_[A-Za-z0-9_]{30,}/, "a GitHub token"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "a Slack token"], [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"], [/\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/, "a Resend key"],
  [/\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqps?):\/\/[^\s"'/:@…]+:[^\s"'@…]+@/, "a connection string with a password"]
];
function envValues() {
  const vals = [];
  let names = [];
  try { names = readdirSync(".").filter(n => /^\.env(\..+)?$/.test(n) && !/example|sample|template/i.test(n)); } catch { /* none */ }
  for (const n of names) {
    try {
      if (!statSync(n).isFile()) continue;
      for (const line of readFileSync(n, "utf8").split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line); if (!m) continue;
        const v = m[2].trim().replace(/^(['"])(.*)\1$/, "$2");
        if (v.length >= 8 && !/^(true|false|development|production|test|localhost|https?:\/\/localhost[^ ]*)$/i.test(v)) vals.push([m[1], v]);
      }
    } catch { /* unreadable */ }
  }
  return vals;
}
const ENV = envValues();

/* ---------- source ---------- */
const lineCount = new Map();
function checkSource(src, where) {
  for (const part of String(src).split(",").map(s => s.trim()).filter(Boolean)) {
    const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) { errors.push(`${where}: source "${part}" should look like path/to/file.ext:42 or :42-60`); continue; }
    const [, path, a, b] = m;
    if (path.startsWith("/") || path.includes("..")) { errors.push(`${where}: source "${part}" should be relative to the repo root`); continue; }
    if (!existsSync(path)) { errors.push(`${where}: source file ${path} doesn't exist (run this from the repo root)`); continue; }
    if (!lineCount.has(path)) { try { lineCount.set(path, readFileSync(path, "utf8").split("\n").length); } catch { lineCount.set(path, 0); } }
    const n = lineCount.get(path), last = Number(b || a);
    if (Number(a) < 1 || last > n || (b && Number(b) < Number(a))) errors.push(`${where}: source ${part} is outside ${path} (${n} lines)`);
  }
}

/* ---------- ref: links must open, and match the lines we checked ---------- */
const git = args => { try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
function checkRef(ref, at) {
  if (git(["rev-parse", "--is-inside-work-tree"]) !== "true") return;
  if (!git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) { warnings.push(at(`: ref ${ref} isn't a commit in this repo`)); return; }
  const remote = git(["branch", "-r", "--contains", ref]);
  if (remote === "") warnings.push(at(`: ref ${String(ref).slice(0, 12)} isn't on any remote branch, so source links won't open until it's pushed (use the remote's commit if the cited files are the same there)`));
  const files = [...lineCount.keys()];
  if (files.length && git(["diff", "--quiet", ref, "--", ...files]) === null)
    warnings.push(at(`: some cited files differ between ref ${String(ref).slice(0, 12)} and your working copy; line numbers were checked against the working copy, so links may point a few lines off`));
}

/* ---------- one diagram ---------- */
function checkDiagram(d, label) {
  const at = s => `${label}${s || ""}`;
  if (!d || typeof d !== "object") { errors.push(`${label}: not an object`); return 0; }
  if (typeof d.title !== "string" || !d.title.trim()) errors.push(at(": needs a title"));
  if (!Array.isArray(d.participants) || d.participants.length < 2) errors.push(at(": needs at least two participants"));
  if (!Array.isArray(d.messages) || !d.messages.length) { errors.push(at(": needs messages")); return 0; }
  if (d.repo && !/^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[^\s]+$/.test(d.repo)) warnings.push(at(`: repo "${d.repo}" isn't a GitHub, GitLab or Bitbucket https URL, so sources won't link`));
  if (d.repo && !d.ref) warnings.push(at(": repo is set without ref; links will follow the default branch and drift as the code changes"));

  const groups = new Set((d.groups || []).map(g => g && g.id));
  const P = new Map();
  for (const p of d.participants || []) {
    if (!p || !ID.test(p.id || "")) { errors.push(at(`: participant id "${p && p.id}" must be lowercase letters and digits`)); continue; }
    if (P.has(p.id)) errors.push(at(`: participant id "${p.id}" is used twice`));
    P.set(p.id, p);
    if (!p.name) errors.push(at(`: participant ${p.id} needs a name`));
    if (p.color && !COLORS.includes(p.color)) warnings.push(at(`: participant ${p.id} color "${p.color}" isn't one of ${COLORS.join(", ")}`));
    if (p.group && !groups.has(p.group)) warnings.push(at(`: participant ${p.id} is in group "${p.group}", which isn't in groups`));
    if (p.api && !APIS.includes(p.api)) warnings.push(at(`: participant ${p.id} api "${p.api}" has no catalog (use one of ${APIS.join(", ")}, or leave it out)`));
  }

  const D = new Map();
  for (const dec of d.decisions || []) {
    if (!dec || !ID.test(dec.id || "")) { errors.push(at(`: decision id "${dec && dec.id}" must be lowercase letters and digits`)); continue; }
    if (D.has(dec.id)) errors.push(at(`: decision id "${dec.id}" is used twice`));
    const opts = Array.isArray(dec.options) ? dec.options : [];
    if (opts.length < 2) errors.push(at(`: decision ${dec.id} needs at least two options`));
    const oids = new Set();
    for (const o of opts) {
      if (!o || !ID.test(o.id || "")) errors.push(at(`: decision ${dec.id} has an option id "${o && o.id}" that isn't lowercase letters and digits`));
      else if (oids.has(o.id)) errors.push(at(`: decision ${dec.id} has option "${o.id}" twice`));
      else oids.add(o.id);
      if (o && o.tone && !["ok", "bad", "neutral"].includes(o.tone)) warnings.push(at(`: decision ${dec.id} option ${o.id} tone should be ok, bad or neutral`));
    }
    D.set(dec.id, { dec, oids });
  }
  for (const { dec } of D.values()) {
    if (dec.parent && !(D.has(dec.parent.d) && D.get(dec.parent.d).oids.has(dec.parent.o))) errors.push(at(`: decision ${dec.id} has a parent that doesn't exist`));
  }
  const altOk = (alt, where) => {
    if (!alt) return;
    if (!D.has(alt.d)) errors.push(at(`${where}: alt points at decision "${alt.d}", which doesn't exist`));
    else if (!D.get(alt.d).oids.has(alt.o)) errors.push(at(`${where}: alt points at option "${alt.o}", which decision ${alt.d} doesn't have`));
  };

  const M = new Map(), answered = new Set(), usedAlts = new Set();
  let steps = 0, flowSteps = 0, flowTitle = "(before the first divider)", firstIsDivider = false;
  const endFlow = () => { if (flowSteps > 40) warnings.push(at(`: flow "${flowTitle}" has ${flowSteps} steps; consider splitting it`)); };
  d.messages.forEach((m, i) => {
    const w = ` step ${i + 1}${m && m.id ? ` (${m.id})` : ""}`;
    if (!m || !ID.test(m.id || "")) { errors.push(at(`${w}: id must be lowercase letters and digits`)); return; }
    if (M.has(m.id)) errors.push(at(`${w}: id "${m.id}" is used twice`));
    if (!KINDS.includes(m.kind)) { errors.push(at(`${w}: kind "${m.kind}" isn't one of ${KINDS.join(", ")}`)); return; }
    M.set(m.id, { m, i });
    if (i === 0 && m.kind === "divider") firstIsDivider = true;
    altOk(m.alt, w);
    if (m.alt) usedAlts.add(`${m.alt.d}|${m.alt.o}`);
    if (m.kind === "divider") { endFlow(); flowSteps = 0; flowTitle = m.title || "(untitled)"; if (!m.title) errors.push(at(`${w}: a divider needs a title`)); return; }
    if (m.kind === "end" || m.kind === "goto") {
      if (!P.has(m.at)) errors.push(at(`${w}: at "${m.at}" isn't a participant`));
      if (m.kind === "goto") { const t = M.get(m.target); if (!t) errors.push(at(`${w}: goto target "${m.target}" isn't an earlier step`)); }
      return;
    }
    steps++; flowSteps++;
    if (!P.has(m.from)) errors.push(at(`${w}: from "${m.from}" isn't a participant`));
    if (!P.has(m.to)) errors.push(at(`${w}: to "${m.to}" isn't a participant`));
    if (m.from === m.to) errors.push(at(`${w}: from and to are the same; an arrow must cross between participants (describe in-process work in a note)`));
    if (!m.title) errors.push(at(`${w}: needs a title`));
    if (!m.section) warnings.push(at(`${w}: no section`));
    if (!m.source) errors.push(at(`${w}: needs a source (file:line)`)); else checkSource(m.source, at(w));
    if (m.kind === "response") {
      const q = M.get(m.pair);
      if (!m.pair) errors.push(at(`${w}: a response needs pair (the request it answers)`));
      else if (!q) errors.push(at(`${w}: pair "${m.pair}" isn't an earlier step`));
      else if (q.m.kind !== "request") errors.push(at(`${w}: pair "${m.pair}" is a ${q.m.kind}, not a request`));
      else { answered.add(m.pair); if (!(q.m.from === m.to && q.m.to === m.from)) warnings.push(at(`${w}: goes ${m.from} → ${m.to}, but its request went ${q.m.from} → ${q.m.to}`)); }
    }
    const f = m.format || "json";
    if (!["json", "form", "fields", "none"].includes(f)) errors.push(at(`${w}: format "${f}" isn't json, form, fields or none`));
    if ((f === "form" || f === "fields") && m.body !== undefined && !(Array.isArray(m.body) && m.body.every(r => Array.isArray(r) && r.length === 2)))
      errors.push(at(`${w}: a ${f} body is a list of [key, value] pairs`));
  });
  endFlow();
  if (!firstIsDivider && d.messages.some(m => m && m.kind === "divider")) warnings.push(at(": put a divider before the first journey too"));
  for (const { m } of M.values()) if (m.kind === "request" && !answered.has(m.id) && !m.webhook) warnings.push(at(` step ${m.id}: request "${m.title}" has no response; use async if nothing comes back`));
  for (const { dec, oids } of D.values()) {
    const used = [...oids].filter(o => usedAlts.has(`${dec.id}|${o}`));
    if (!used.length) warnings.push(at(`: decision ${dec.id} isn't used by any step`));
  }
  if (steps > 80) warnings.push(at(`: ${steps} steps in one diagram; consider a bundle of smaller ones`));
  if (d.ref) checkRef(d.ref, at);

  // secrets anywhere in the diagram
  const text = JSON.stringify(d);
  for (const [re, what] of KEY_PATTERNS) if (re.test(text)) errors.push(at(`: contains what looks like ${what}: ${text.match(re)[0].slice(0, 12)}…`));
  for (const [name, v] of ENV) if (text.includes(v)) errors.push(at(`: contains the value of ${name} from your .env file`));
  return steps;
}

/* ---------- run ---------- */
const isBundle = doc && doc.sequence_demo === "bundle";
const list = isBundle ? (Array.isArray(doc.demos) ? doc.demos : []) : [doc];
if (isBundle && !list.length) errors.push("bundle: demos is empty");
let total = 0;
list.forEach((d, i) => { total += checkDiagram(d, isBundle ? `demo ${i + 1} "${(d && d.title) || "?"}"` : "diagram"); });

for (const w of warnings) console.log("⚠ " + w);
for (const e of errors) console.log("✖ " + e);
const sum = `${list.length} diagram${list.length === 1 ? "" : "s"}, ${total} steps, ${lineCount.size} source files checked${ENV.length ? `, ${ENV.length} .env values checked` : ""}`;
if (errors.length) { console.log(`\n${errors.length} error${errors.length === 1 ? "" : "s"}, ${warnings.length} warning${warnings.length === 1 ? "" : "s"} (${sum})`); process.exit(1); }
console.log(`✔ OK: ${sum}${warnings.length ? `, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : ""}`);
