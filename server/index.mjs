/**
 * The Sequence Demo API: sign-in, demos, sharing, the public gallery.
 *
 * Binds 127.0.0.1 only; Caddy is the sole entry point. On the droplet Caddy
 * serves the static page itself and sends only these paths here:
 *   /api/*      the API
 *   /d/*        a shared demo: index.html with link-preview tags for it
 *   /gallery    the public gallery, likewise
 *   /signin*    Auth.js's sign-in pages, which are views of the same page
 * With SERVE_STATIC=1 (local development) this process serves out/ as well.
 */
import express from "express";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { authHandler, authConfigured, passkeysConfigured, currentUser, revokeSessions } from "./auth.mjs";
import { demosRouter, roleFor } from "./demos.mjs";
import { runRouter } from "./run.mjs";
import { getDb } from "./db.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATIC_DIR = process.env.STATIC_DIR || join(ROOT, "out");
const PORT = Number(process.env.PORT || 3990);
const HOST = process.env.HOST || "127.0.0.1";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback"); // Caddy on the same box sets X-Forwarded-*

  app.get("/api/health", (req, res) => {
    let db = false; try { getDb().prepare("SELECT 1").get(); db = true; } catch { /* reported below */ }
    res.status(db ? 200 : 503).json({ ok: db, auth: authConfigured(), passkeys: passkeysConfigured() });
  });
  if (authConfigured()) app.use("/api/auth", authHandler());

  app.get("/api/me", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ user: await currentUser(req), auth: authConfigured(), passkeys: passkeysConfigured() });
  });
  app.post("/api/me/signout-everywhere", express.json(), async (req, res) => {
    const origin = req.get("origin"); if (!origin || new URL(origin).host !== req.get("host")) return res.status(403).json({ error: "cross-site request refused" });
    const user = await currentUser(req); if (!user) return res.status(401).json({ error: "sign in first" });
    revokeSessions(user.id); res.json({ ok: true });
  });
  app.get("/api/me/passkeys", async (req, res) => {
    const user = await currentUser(req); if (!user) return res.status(401).json({ error: "sign in first" });
    const rows = getDb().prepare("SELECT credential_id, credential_device_type, credential_backed_up, created_at FROM authenticators WHERE user_id = ? ORDER BY created_at").all(user.id);
    res.json({ passkeys: rows.map(r => ({ id: r.credential_id, synced: Boolean(r.credential_backed_up), addedOn: r.created_at.slice(0, 10) })) });
  });
  app.delete("/api/me/passkeys/:id", async (req, res) => {
    const origin = req.get("origin"); if (!origin || new URL(origin).host !== req.get("host")) return res.status(403).json({ error: "cross-site request refused" });
    const user = await currentUser(req); if (!user) return res.status(401).json({ error: "sign in first" });
    getDb().prepare("DELETE FROM authenticators WHERE user_id = ? AND credential_id = ?").run(user.id, req.params.id);
    res.status(204).end();
  });

  app.use("/api", runRouter); // before demosRouter, whose JSON parser has a different limit
  app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, demosRouter);
  app.use("/api", (req, res) => res.status(404).json({ error: "no such endpoint" }));

  // Pages that are views of the one page, with link previews for shared demos.
  const page = () => (existsSync(join(STATIC_DIR, "index.html")) ? readFileSync(join(STATIC_DIR, "index.html"), "utf8") : null);
  const escAttr = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function sendPage(res, meta) {
    const html = page(); if (!html) return res.status(503).send("The page is not built yet.");
    res.set("Cache-Control", "no-cache");
    if (!meta) return res.type("html").send(html);
    const tags = [
      `<meta property="og:title" content="${escAttr(meta.title)}">`,
      `<meta property="og:description" content="${escAttr(meta.description)}">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="Sequence Demo">`,
      `<meta name="twitter:card" content="summary">`
    ].join("");
    res.type("html").send(html.replace("</head>", tags + "</head>"));
  }
  app.get("/d/:id", async (req, res) => {
    let demo = null; try { demo = getDb().prepare("SELECT id, title, summary, visibility, owner_id FROM demos WHERE id = ?").get(req.params.id); } catch { /* page still loads */ }
    // Only demos anyone may see get a preview; a private demo's title never leaves the server here.
    if (demo && (demo.visibility === "link" || demo.visibility === "public")) {
      return sendPage(res, { title: `${demo.title} · Sequence Demo`, description: demo.summary || "An interactive sequence diagram: click any call to see its payload." });
    }
    sendPage(res, null);
  });
  app.get("/gallery", (req, res) => sendPage(res, { title: "Public demos · Sequence Demo", description: "Interactive sequence diagrams for presales demos, shared by their authors." }));
  app.get(["/signin", "/signin/*rest"], (req, res) => sendPage(res, null));

  if (process.env.SERVE_STATIC) app.use(express.static(STATIC_DIR, { index: "index.html" }));
  return app;
}

export { roleFor };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  getDb(); // fail at boot, loudly, if DATA_DIR is missing
  createApp().listen(PORT, HOST, () => console.log(`sequence-demo api on http://${HOST}:${PORT} (auth ${authConfigured() ? "on" : "off"}, passkeys ${passkeysConfigured() ? "on" : "off"})`));
}
