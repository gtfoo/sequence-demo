/**
 * The two emails: a sign-in link, and "someone shared a demo with you".
 *
 * Tables and inline styles because email clients are not browsers (Outlook
 * renders through Word; Gmail strips <style> in places). The URL is repeated in
 * full as text, because a styled link that a client mangles must not leave the
 * reader stuck. Shape and constraints follow 1-percent-more-fluent's email.
 */

/** How long a sign-in link lives. Beside the words that promise it, so they cannot disagree. */
export const LINK_MINUTES = 15;

const C = { bg: "#f4f6f8", surface: "#ffffff", border: "#e1e5ea", fg: "#141820", muted: "#5d6573", accent: "#141820" };
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function layout({ preheader, eyebrow, heading, body, button, url, footer }) {
  const safeUrl = esc(url);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(heading)}</title></head>
<body style="margin:0; padding:0; background-color:${C.bg}; color:${C.fg};">
<div style="display:none; max-height:0; overflow:hidden; opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${C.bg}; padding:32px 16px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px; background-color:${C.surface}; border:1px solid ${C.border}; border-radius:12px;">
<tr><td style="padding:32px 32px 8px 32px; font-family:${FONT};">
<p style="margin:0 0 4px 0; font-size:13px; letter-spacing:0.08em; text-transform:uppercase; color:${C.muted};">${esc(eyebrow)}</p>
<h1 style="margin:0; font-size:22px; line-height:1.3; font-weight:600; color:${C.fg};">${esc(heading)}</h1></td></tr>
<tr><td style="padding:12px 32px 0 32px; font-family:${FONT};"><p style="margin:0; font-size:16px; line-height:1.6; color:${C.muted};">${body}</p></td></tr>
<tr><td style="padding:24px 32px 8px 32px;" align="left"><a href="${safeUrl}" style="display:inline-block; background-color:${C.accent}; color:#ffffff; font-family:${FONT}; font-size:16px; font-weight:600; line-height:1; text-decoration:none; padding:14px 28px; border-radius:8px;">${esc(button)}</a></td></tr>
<tr><td style="padding:16px 32px 32px 32px; font-family:${FONT};"><p style="margin:0 0 8px 0; font-size:13px; line-height:1.5; color:${C.muted};">If the button does not work, copy this address into your browser:</p>
<p style="margin:0; font-size:13px; line-height:1.5; word-break:break-all;"><a href="${safeUrl}" style="color:${C.fg};">${safeUrl}</a></p>
<p style="margin:16px 0 0 0; font-size:13px; line-height:1.5; color:${C.muted};">${esc(footer)}</p></td></tr>
</table></td></tr></table></body></html>`;
}

export function signInEmail({ url, host, expiresInMinutes = LINK_MINUTES }) {
  const subject = `Your sign-in link for ${host}`;
  const html = layout({
    preheader: `One tap to sign in. The link works for ${expiresInMinutes} minutes.`,
    eyebrow: "Sequence Demo", heading: "Sign in",
    body: "Tap the button to sign in and open your demos.",
    button: "Sign in", url,
    footer: `The link works once, for ${expiresInMinutes} minutes. If you did not ask to sign in, ignore this email; nobody can sign in without it.`
  });
  const text = `Sign in to Sequence Demo\n\nOpen this link to sign in (it works once, for ${expiresInMinutes} minutes):\n${url}\n\nIf you did not ask to sign in, ignore this email.`;
  return { subject, html, text };
}

export function shareEmail({ url, title, from, role }) {
  const what = role === "editor" ? "view and edit" : "view";
  const subject = `${from} shared "${title}" with you`;
  const html = layout({
    preheader: `You can ${what} it in Sequence Demo.`,
    eyebrow: "Sequence Demo", heading: title,
    body: `${esc(from)} shared this demo with you. You can ${what} it after signing in with this email address.`,
    button: "Open the demo", url,
    footer: "You received this because someone entered your address when sharing a demo. You can ignore it."
  });
  const text = `${from} shared "${title}" with you on Sequence Demo. You can ${what} it after signing in with this email address:\n${url}`;
  return { subject, html, text };
}

/** Send through Resend. Throws on failure, so a caller can say the email did not go. */
export async function sendEmail({ to, subject, html, text }) {
  const key = process.env.AUTH_RESEND_KEY;
  if (!key) throw new Error("email is not configured (AUTH_RESEND_KEY)");
  const from = process.env.AUTH_EMAIL_FROM || "login@gtfoo.com";
  if (process.env.EMAIL_OUTBOX) { // tests and local dev: write instead of sending
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.EMAIL_OUTBOX, JSON.stringify({ to, from, subject, text }) + "\n");
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: `Sequence Demo <${from}>`, to, subject, html, text })
  });
  if (!res.ok) throw new Error(`Resend: ${(await res.text()).slice(0, 300)}`);
}
