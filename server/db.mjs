/**
 * The one database: accounts (Auth.js), demos, and who a demo is shared with.
 *
 * DATA_DIR is required and has no fallback. A default inside the release would
 * create an empty database there, boot, report healthy and serve nothing, with
 * no error anywhere - the exact failure ~/Git/NEW-APP.md §2 describes. So a
 * missing DATA_DIR throws on the first database use instead.
 *
 * Migrations are numbered steps keyed on PRAGMA user_version, applied in order
 * inside one transaction each. Never edit a step that has shipped: add one.
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

let db = null;

export function getDb() {
  if (db) return db;
  const dir = process.env.DATA_DIR;
  if (!dir) throw new Error("DATA_DIR is not set - refusing to create a database inside the release");
  mkdirSync(dir, { recursive: true });
  db = new Database(join(dir, "sequence-demo.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 3000");
  migrate(db);
  return db;
}

/** For tests: close and forget the handle so the next getDb() reopens. */
export function closeDb() { if (db) { db.close(); db = null; } }

const STEPS = [
  // 1: accounts, as Auth.js needs them (same shape as 1-percent-more-fluent)
  `CREATE TABLE users (
     id             TEXT PRIMARY KEY,
     email          TEXT UNIQUE,
     name           TEXT,
     image          TEXT,
     email_verified TEXT,
     token_version  INTEGER NOT NULL DEFAULT 0,
     created_at     TEXT NOT NULL
   );
   CREATE TABLE accounts (
     user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     provider            TEXT NOT NULL,
     provider_account_id TEXT NOT NULL,
     type                TEXT NOT NULL,
     PRIMARY KEY (provider, provider_account_id)
   );
   CREATE TABLE verification_tokens (
     identifier TEXT NOT NULL,
     token      TEXT NOT NULL,
     expires    TEXT NOT NULL,
     PRIMARY KEY (identifier, token)
   );
   CREATE TABLE authenticators (
     credential_id          TEXT PRIMARY KEY,
     user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     provider_account_id    TEXT NOT NULL,
     credential_public_key  TEXT NOT NULL,
     counter                INTEGER NOT NULL,
     credential_device_type TEXT NOT NULL,
     credential_backed_up   INTEGER NOT NULL,
     transports             TEXT,
     created_at             TEXT NOT NULL
   );
   CREATE INDEX authenticators_by_user ON authenticators(user_id);`,

  // 2: demos and sharing
  //  visibility: private (owner and invited people), link (anyone with the URL can
  //  view), public (also listed in the gallery). The id is the unguessable part of
  //  the URL, so "anyone with the link" needs no separate token.
  `CREATE TABLE demos (
     id           TEXT PRIMARY KEY,
     owner_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     title        TEXT NOT NULL,
     summary      TEXT NOT NULL DEFAULT '',
     data         TEXT NOT NULL,
     version      INTEGER NOT NULL DEFAULT 1,
     visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'link', 'public')),
     created_at   TEXT NOT NULL,
     updated_at   TEXT NOT NULL,
     published_at TEXT
   );
   CREATE INDEX demos_by_owner ON demos(owner_id, updated_at);
   CREATE INDEX demos_public ON demos(visibility, published_at);
   CREATE TABLE demo_members (
     demo_id    TEXT NOT NULL REFERENCES demos(id) ON DELETE CASCADE,
     email      TEXT NOT NULL,
     role       TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
     invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (demo_id, email)
   );
   CREATE INDEX demo_members_by_email ON demo_members(email);
   CREATE TABLE send_log (
     user_id TEXT NOT NULL,
     kind    TEXT NOT NULL,
     at      TEXT NOT NULL
   );
   CREATE INDEX send_log_by_user ON send_log(user_id, kind, at);`
];

function migrate(d) {
  const current = d.pragma("user_version", { simple: true });
  for (let i = current; i < STEPS.length; i++) {
    d.transaction(() => { d.exec(STEPS[i]); d.pragma(`user_version = ${i + 1}`); })();
  }
}
