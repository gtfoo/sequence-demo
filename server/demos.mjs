/**
 * Demos: save, list, share.
 *
 * Who can do what, decided here and nowhere else (roleFor):
 *   owner   - everything, including sharing, visibility and delete
 *   editor  - view and save (invited by email to this one demo)
 *   viewer  - view (invited by email, or anyone when visibility is link/public)
 * Invites are keyed by email address, so they work before the person has an
 * account: whoever later signs in with that address gets the role.
 *
 * Saving uses optimistic concurrency: the client sends the version it loaded,
 * and a save against an older version is refused with 409 and the current
 * version, so two people editing never silently overwrite each other.
 */
import express from "express";
import { randomBytes } from "node:crypto";
import { getDb } from "./db.mjs";
import { currentUser } from "./auth.mjs";
import { sendEmail, shareEmail } from "./email.mjs";

const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newId(n = 14) { // ~80 bits: the id is what "anyone with the link" relies on
  const bytes = randomBytes(n); let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}
const now = () => new Date().toISOString();
const EMAIL_RE = /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,190}\.[a-z]{2,}$/i;
const VIS = ["private", "link", "public"];
const INVITES_PER_DAY = 50;

export function roleFor(user, demo) {
  if (!demo) return null;
  if (user && demo.owner_id === user.id) return "owner";
  if (user) {
    const m = getDb().prepare("SELECT role FROM demo_members WHERE demo_id = ? AND email = ?").get(demo.id, user.email.toLowerCase());
    if (m) return m.role;
  }
  return demo.visibility === "link" || demo.visibility === "public" ? "viewer" : null;
}
const canEdit = r => r === "owner" || r === "editor";

/** A flow is what the editor stores: participants and messages, nothing executable. */
function checkFlow(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "data must be a flow object";
  if (!Array.isArray(data.participants) || !Array.isArray(data.messages)) return "a flow needs participants and messages arrays";
  if (data.participants.length > 60 || data.messages.length > 2000) return "this flow is larger than a demo can be";
  return null;
}
const cleanTitle = (t, data) => String(t || data?.title || "Untitled demo").trim().slice(0, 120) || "Untitled demo";
const summaryOf = data => String(data?.summary || "").trim().slice(0, 300);

/**
 * A tiny outline of a diagram for list thumbnails: up to 8 participants (name,
 * colour) and the first 16 arrows as [from, to, kind] by participant index.
 * Small enough to send for every card; the full flow never leaves for a list.
 */
export function thumbOf(dataText) {
  try {
    const f = JSON.parse(dataText), P = (f.participants || []).slice(0, 8), idx = new Map(P.map((p, i) => [p.id, i]));
    const kinds = { request: 0, response: 1, async: 2 };
    const m = [];
    for (const x of f.messages || []) {
      if (m.length >= 16) break;
      if (!(x.kind in kinds) || !idx.has(x.from) || !idx.has(x.to)) continue;
      m.push([idx.get(x.from), idx.get(x.to), kinds[x.kind]]);
    }
    return { p: P.map(p => [String(p.name || "").slice(0, 24), String(p.color || "slate")]), m, n: (f.messages || []).filter(x => x.kind in kinds).length };
  } catch { return { p: [], m: [], n: 0 }; }
}
function view(demo, role, extra = {}) {
  return {
    id: demo.id, title: demo.title, summary: demo.summary, visibility: demo.visibility, version: demo.version,
    updated_at: demo.updated_at, published_at: demo.published_at, role, ...extra
  };
}

export const demosRouter = express.Router();

/* Mutating requests must come from this site: a JSON body plus a same-origin Origin header. */
demosRouter.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD") return next();
  const origin = req.get("origin"), host = req.get("host");
  if (!origin || new URL(origin).host !== host) return res.status(403).json({ error: "cross-site request refused" });
  if (req.method !== "DELETE" && !req.is("application/json")) return res.status(415).json({ error: "send JSON" });
  next();
});
demosRouter.use(express.json({ limit: "2mb" }));

async function needUser(req, res) {
  const user = await currentUser(req);
  if (!user) res.status(401).json({ error: "sign in first" });
  return user;
}
function loadDemo(id) { return getDb().prepare("SELECT * FROM demos WHERE id = ?").get(String(id)); }

// My demos and the ones shared with me
demosRouter.get("/demos", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const db = getDb();
  const owned = db.prepare("SELECT * FROM demos WHERE owner_id = ? ORDER BY updated_at DESC").all(user.id).map(d => view(d, "owner", { thumb: thumbOf(d.data) }));
  const shared = db.prepare(`SELECT d.*, m.role AS member_role, u.email AS owner_email FROM demo_members m
                               JOIN demos d ON d.id = m.demo_id JOIN users u ON u.id = d.owner_id
                              WHERE m.email = ? AND d.owner_id <> ? ORDER BY d.updated_at DESC`).all(user.email.toLowerCase(), user.id)
    .map(d => view(d, d.member_role, { owner: d.owner_email, thumb: thumbOf(d.data) }));
  res.json({ owned, shared });
});

demosRouter.post("/demos", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const { data, title } = req.body || {};
  const bad = checkFlow(data); if (bad) return res.status(400).json({ error: bad });
  const id = newId(), t = now();
  getDb().prepare("INSERT INTO demos (id, owner_id, title, summary, data, version, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 'private', ?, ?)")
    .run(id, user.id, cleanTitle(title, data), summaryOf(data), JSON.stringify(data), t, t);
  res.status(201).json(view(loadDemo(id), "owner"));
});

demosRouter.get("/demos/:id", async (req, res) => {
  const demo = loadDemo(req.params.id);
  const user = await currentUser(req), role = roleFor(user, demo);
  // Not found and not allowed look the same, so ids cannot be probed.
  if (!role) return res.status(user || !demo ? 404 : 401).json({ error: user || !demo ? "no such demo" : "sign in to open this demo" });
  const owner = role !== "viewer" || demo.visibility !== "private" ? getDb().prepare("SELECT email FROM users WHERE id = ?").get(demo.owner_id) : null;
  res.json(view(demo, role, { data: JSON.parse(demo.data), owner: role === "owner" || role === "editor" ? owner?.email : undefined }));
});

demosRouter.put("/demos/:id", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo);
  if (!role) return res.status(404).json({ error: "no such demo" });
  if (!canEdit(role)) return res.status(403).json({ error: "you can view this demo but not edit it" });
  const { data, title, version } = req.body || {};
  if (version !== demo.version) return res.status(409).json({ error: "someone saved a newer version", version: demo.version, updated_at: demo.updated_at });
  const bad = checkFlow(data); if (bad) return res.status(400).json({ error: bad });
  const t = now();
  getDb().prepare("UPDATE demos SET title = ?, summary = ?, data = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?")
    .run(cleanTitle(title, data), summaryOf(data), JSON.stringify(data), t, demo.id, demo.version);
  res.json(view(loadDemo(demo.id), role));
});

demosRouter.patch("/demos/:id", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo);
  if (!role) return res.status(404).json({ error: "no such demo" });
  if (role !== "owner") return res.status(403).json({ error: "only the owner can change who sees this demo" });
  const { visibility } = req.body || {};
  if (!VIS.includes(visibility)) return res.status(400).json({ error: "visibility is private, link or public" });
  getDb().prepare("UPDATE demos SET visibility = ?, published_at = CASE WHEN ? = 'public' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id = ?")
    .run(visibility, visibility, now(), demo.id);
  res.json(view(loadDemo(demo.id), role));
});

demosRouter.delete("/demos/:id", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo);
  if (!role) return res.status(404).json({ error: "no such demo" });
  if (role !== "owner") return res.status(403).json({ error: "only the owner can delete this demo" });
  getDb().prepare("DELETE FROM demos WHERE id = ?").run(demo.id);
  res.status(204).end();
});

// Make my own copy of a demo I can see (e.g. a public template)
demosRouter.post("/demos/:id/copy", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id);
  if (!roleFor(user, demo)) return res.status(404).json({ error: "no such demo" });
  const id = newId(), t = now(), data = JSON.parse(demo.data);
  const title = `Copy of ${demo.title}`.slice(0, 120); data.title = title;
  getDb().prepare("INSERT INTO demos (id, owner_id, title, summary, data, version, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 'private', ?, ?)")
    .run(id, user.id, title, demo.summary, JSON.stringify(data), t, t);
  res.status(201).json(view(loadDemo(id), "owner"));
});

// People a demo is shared with
demosRouter.get("/demos/:id/members", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo);
  if (!role || role === "viewer") return res.status(404).json({ error: "no such demo" });
  const members = getDb().prepare("SELECT email, role, created_at FROM demo_members WHERE demo_id = ? ORDER BY created_at").all(demo.id);
  res.json({ members });
});

demosRouter.post("/demos/:id/members", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo);
  if (!role) return res.status(404).json({ error: "no such demo" });
  if (role !== "owner") return res.status(403).json({ error: "only the owner can share this demo" });
  const email = String(req.body?.email || "").trim().toLowerCase(), r = req.body?.role === "editor" ? "editor" : "viewer";
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "that doesn't look like an email address" });
  if (email === user.email.toLowerCase()) return res.status(400).json({ error: "you already own this demo" });
  const db = getDb(), dayAgo = new Date(Date.now() - 864e5).toISOString();
  const sent = db.prepare("SELECT COUNT(*) AS n FROM send_log WHERE user_id = ? AND kind = 'invite' AND at > ?").get(user.id, dayAgo).n;
  const existed = db.prepare("SELECT 1 FROM demo_members WHERE demo_id = ? AND email = ?").get(demo.id, email);
  db.prepare(`INSERT INTO demo_members (demo_id, email, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(demo_id, email) DO UPDATE SET role = excluded.role`).run(demo.id, email, r, user.id, now());
  let emailed = false, emailError = null;
  if (!existed && req.body?.notify !== false) {
    if (sent >= INVITES_PER_DAY) emailError = `the daily limit of ${INVITES_PER_DAY} invitation emails is reached; share the link instead`;
    else {
      try {
        const base = `${req.protocol}://${req.get("host")}`;
        await sendEmail({ to: email, ...shareEmail({ url: `${base}/d/${demo.id}`, title: demo.title, from: user.email, role: r }) });
        db.prepare("INSERT INTO send_log (user_id, kind, at) VALUES (?, 'invite', ?)").run(user.id, now());
        emailed = true;
      } catch (err) { emailError = "the invitation email could not be sent; share the link instead"; console.error("invite email:", err.message); }
    }
  }
  res.status(existed ? 200 : 201).json({ email, role: r, emailed, emailError });
});

demosRouter.delete("/demos/:id/members/:email", async (req, res) => {
  const user = await needUser(req, res); if (!user) return;
  const demo = loadDemo(req.params.id), role = roleFor(user, demo), email = String(req.params.email).toLowerCase();
  if (!role) return res.status(404).json({ error: "no such demo" });
  if (role !== "owner" && email !== user.email.toLowerCase()) return res.status(403).json({ error: "only the owner can remove people" });
  getDb().prepare("DELETE FROM demo_members WHERE demo_id = ? AND email = ?").run(demo.id, email);
  res.status(204).end();
});

// The public gallery
demosRouter.get("/gallery", (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase().slice(0, 80);
  const rows = getDb().prepare(`SELECT id, title, summary, published_at, updated_at, data FROM demos WHERE visibility = 'public'
                                 ${q ? "AND (lower(title) LIKE ? OR lower(summary) LIKE ?)" : ""} ORDER BY published_at DESC LIMIT 60`)
    .all(...(q ? [`%${q}%`, `%${q}%`] : []));
  res.json({ demos: rows.map(({ data, ...d }) => ({ ...d, thumb: thumbOf(data) })) });
});
