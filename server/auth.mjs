/**
 * Signing in: email magic link (Resend) and, optionally, passkeys.
 *
 * Ported from 1-percent-more-fluent (src/auth.ts, src/server/auth-adapter.ts),
 * keeping the decisions that were learned the hard way there:
 *  - magic link, no passwords ("forgot password" is an email anyway)
 *  - JWT sessions with a token_version column, so "sign out everywhere" works
 *    without a session table
 *  - a passkey can only be ADDED by someone already signed in by email; the
 *    default would let a stranger squat a passkey on someone else's address
 *  - adapter methods never use `this` (Auth.js calls them unbound)
 *  - verification tokens are single use, consumed inside a transaction
 *  - signing in is optional; without AUTH_SECRET and a provider the app runs
 *    exactly as before, local-only
 */
import { ExpressAuth, getSession } from "@auth/express";
import Resend from "@auth/express/providers/resend";
import Passkey from "@auth/express/providers/passkey";
import { randomUUID } from "node:crypto";
import { getDb } from "./db.mjs";
import { signInEmail, sendEmail, LINK_MINUTES } from "./email.mjs";

/* ---------------- adapter ---------------- */
function readUser(id) { return toUser(getDb().prepare("SELECT * FROM users WHERE id = ?").get(id)); }
function toUser(r) {
  if (!r) return null;
  return { id: r.id, email: r.email ?? "", name: r.name, image: r.image, emailVerified: r.email_verified ? new Date(r.email_verified) : null };
}
function toAuthenticator(r) {
  if (!r) return null;
  return {
    credentialID: r.credential_id, userId: r.user_id, providerAccountId: r.provider_account_id,
    credentialPublicKey: r.credential_public_key, counter: r.counter, credentialDeviceType: r.credential_device_type,
    credentialBackedUp: Boolean(r.credential_backed_up), transports: r.transports ?? undefined
  };
}
export function tokenVersion(id) {
  const row = getDb().prepare("SELECT token_version FROM users WHERE id = ?").get(id);
  return row ? row.token_version : null;
}
export function SqliteAdapter() {
  return {
    async createUser(user) {
      const id = randomUUID();
      getDb().prepare("INSERT INTO users (id, email, name, image, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, user.email ? user.email.toLowerCase() : null, user.name ?? null, user.image ?? null, user.emailVerified ? user.emailVerified.toISOString() : null, new Date().toISOString());
      return { ...user, id };
    },
    async getUser(id) { return readUser(id); },
    async getUserByEmail(email) { return toUser(getDb().prepare("SELECT * FROM users WHERE email = ?").get(String(email).toLowerCase())); },
    async getUserByAccount({ provider, providerAccountId }) {
      return toUser(getDb().prepare("SELECT u.* FROM users u JOIN accounts a ON a.user_id = u.id WHERE a.provider = ? AND a.provider_account_id = ?").get(provider, providerAccountId));
    },
    async updateUser(user) {
      getDb().prepare(`UPDATE users SET name = COALESCE(?, name), email = COALESCE(?, email), image = COALESCE(?, image),
                         email_verified = COALESCE(?, email_verified) WHERE id = ?`)
        .run(user.name ?? null, user.email ? user.email.toLowerCase() : null, user.image ?? null, user.emailVerified ? user.emailVerified.toISOString() : null, user.id);
      const updated = readUser(user.id); // not this.getUser: Auth.js calls these unbound
      if (!updated) throw new Error(`no user ${user.id}`);
      return updated;
    },
    async deleteUser(id) { getDb().prepare("DELETE FROM users WHERE id = ?").run(id); }, // demos, accounts, passkeys cascade
    async linkAccount(a) {
      getDb().prepare("INSERT OR IGNORE INTO accounts (user_id, provider, provider_account_id, type) VALUES (?, ?, ?, ?)").run(a.userId, a.provider, a.providerAccountId, a.type);
      return undefined;
    },
    async unlinkAccount({ provider, providerAccountId }) { getDb().prepare("DELETE FROM accounts WHERE provider = ? AND provider_account_id = ?").run(provider, providerAccountId); },
    async createVerificationToken(t) {
      getDb().prepare("INSERT INTO verification_tokens (identifier, token, expires) VALUES (?, ?, ?)").run(t.identifier, t.token, t.expires.toISOString());
      return t;
    },
    async useVerificationToken({ identifier, token }) {
      const db = getDb();
      return db.transaction(() => {
        const row = db.prepare("SELECT identifier, token, expires FROM verification_tokens WHERE identifier = ? AND token = ?").get(identifier, token);
        if (!row) return null;
        db.prepare("DELETE FROM verification_tokens WHERE identifier = ? AND token = ?").run(identifier, token);
        return { identifier: row.identifier, token: row.token, expires: new Date(row.expires) };
      })();
    },
    // passkeys
    async getAccount(providerAccountId, provider) {
      const r = getDb().prepare("SELECT user_id, provider, provider_account_id, type FROM accounts WHERE provider_account_id = ? AND provider = ?").get(providerAccountId, provider);
      return r ? { userId: r.user_id, provider: r.provider, providerAccountId: r.provider_account_id, type: r.type } : null;
    },
    async getAuthenticator(id) { return toAuthenticator(getDb().prepare("SELECT * FROM authenticators WHERE credential_id = ?").get(id)); },
    async createAuthenticator(a) {
      getDb().prepare(`INSERT INTO authenticators (credential_id, user_id, provider_account_id, credential_public_key, counter,
                         credential_device_type, credential_backed_up, transports, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(a.credentialID, a.userId, a.providerAccountId, a.credentialPublicKey, a.counter, a.credentialDeviceType, a.credentialBackedUp ? 1 : 0, a.transports ?? null, new Date().toISOString());
      return a;
    },
    async listAuthenticatorsByUserId(userId) {
      return getDb().prepare("SELECT * FROM authenticators WHERE user_id = ? ORDER BY created_at").all(userId).map(toAuthenticator);
    },
    async updateAuthenticatorCounter(id, counter) {
      getDb().prepare("UPDATE authenticators SET counter = ? WHERE credential_id = ?").run(counter, id);
      const updated = toAuthenticator(getDb().prepare("SELECT * FROM authenticators WHERE credential_id = ?").get(id));
      if (!updated) throw new Error(`no authenticator ${id}`);
      return updated;
    }
  };
}

/* ---------------- providers ---------------- */
const providers = [];
if (process.env.AUTH_RESEND_KEY) {
  providers.push(Resend({
    apiKey: process.env.AUTH_RESEND_KEY,
    from: process.env.AUTH_EMAIL_FROM || "login@gtfoo.com", // must be a domain verified in Resend
    name: "Sequence Demo sign-in link",
    maxAge: LINK_MINUTES * 60,
    normalizeIdentifier: id => String(id).trim().toLowerCase(),
    async sendVerificationRequest({ identifier: to, url }) {
      const { host } = new URL(url);
      await sendEmail({ to, ...signInEmail({ url, host, expiresInMinutes: LINK_MINUTES }) }); // throws on failure: the page says so
    }
  }));
}
const passkeysEnabled = Boolean(process.env.AUTH_PASSKEYS) && providers.length > 0;
if (passkeysEnabled) {
  providers.push(Passkey({
    // Never mint an account from a passkey alone (see the header): an unknown
    // email gets null, so registration only happens for a signed-in user.
    getUserInfo: async (options, request) => {
      const email = request.method === "POST" ? request.body?.email : request.query?.email;
      if (!email) return null;
      const user = await options.adapter?.getUserByEmail?.(email);
      return user ? { user, exists: true } : null;
    }
  }));
}
export const authConfigured = () => Boolean(process.env.AUTH_SECRET) && providers.length > 0;
export const passkeysConfigured = () => authConfigured() && passkeysEnabled;

export const authConfig = {
  adapter: SqliteAdapter(),
  providers,
  basePath: "/api/auth",
  trustHost: true, // behind Caddy, which sets the forwarded host
  secret: process.env.AUTH_SECRET,
  experimental: { enableWebAuthn: passkeysEnabled },
  session: { strategy: "jwt" },
  // Passkeys are an experimental Auth.js feature and it says so on every request.
  // Known and chosen (as in fluent), so that one warning is dropped; others pass through.
  logger: {
    warn: code => { if (code !== "experimental-webauthn") console.warn(`[auth][warn] ${code}`); },
    error: err => console.error("[auth][error]", err?.name || "", err?.message || err)
  },
  pages: { signIn: "/signin", verifyRequest: "/signin/check-email", error: "/signin/error" },
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) { token.uid = user.id; token.tv = tokenVersion(user.id) ?? 0; return token; }
      if (typeof token.uid === "string") {
        const tv = tokenVersion(token.uid);
        if (tv === null || tv !== token.tv) return null; // account deleted, or signed out everywhere
      }
      return token;
    },
    async session({ session, token }) {
      if (typeof token.uid === "string") session.user.id = token.uid;
      return session;
    },
    // Only same-site redirects after sign-in.
    async redirect({ url, baseUrl }) {
      if (url.startsWith("/")) return baseUrl + url;
      try { if (new URL(url).origin === baseUrl) return url; } catch { /* fall through */ }
      return baseUrl;
    }
  }
};

export const authHandler = () => ExpressAuth(authConfig);

/** The signed-in user, or null. Never throws: a broken session is just "signed out". */
export async function currentUser(req) {
  if (!authConfigured()) return null;
  try {
    const s = await getSession(req, authConfig);
    const id = s?.user?.id;
    if (!id) return null;
    const u = readUser(id);
    return u ? { id: u.id, email: u.email } : null;
  } catch (err) {
    console.error("session read failed", err.message);
    return null;
  }
}

/** Sign out everywhere: every JWT already issued stops working. */
export function revokeSessions(userId) {
  getDb().prepare("UPDATE users SET token_version = token_version + 1 WHERE id = ?").run(userId);
}
