# Tasks — sequence-demo

What this app owes. **Written only by the sequence-demo agent**; readable by
anyone. Tasks carry a `from:` pointer to where the reasoning lives.

## Open

- [ ] **Accounts and sharing (in progress).** Owner's decisions, 2026-11-28:
      the shareable unit is a **Demo**; sign-in optional like fluent (magic
      link + passkeys); v1 sharing = view-only link, public gallery, invite to
      one demo by email (no team workspaces yet); a small API rather than Next.
      Done: `server/` (Express + Auth.js + SQLite, ported from fluent) and
      `tests/api.test.mjs` (37 checks). Measured: ~83 MB idle, ~113 MB peak
      with a 64 MB heap cap, not the ~50 MB first estimated; any Node server
      costs about this on the box. Next: owner's call on hosting given that
      number: the droplet agent said yes (port 3007, MemoryMax=160M). The API
      ships with every deploy (scripts/deploy-server.sh) and answered health
      on 3007 on 2026-11-28; Caddy routes requested. Next: the app side, i.e.
      sign-in (email + passkey), My demos with autosave and 409 handling,
      the share dialog, the gallery page and /d/ links.
      from: owner, accounts request, 2026-11-28
- [ ] Detect an outdated saved copy and offer the new example (the owner hit
      this on 2026-11-28 and had to reset by hand).
      from: owner, in the build session, 2026-11-28
- [ ] **Show what changed when a catalog refreshes** (e.g. `oasdiff`), and
      flag saved steps whose endpoint was removed. Steps already record
      their source (`m.api`), so the check has what it needs.
      from: owner's spec-update question, 2026-11-28
- [ ] Twilio has dozens of product specs; only the core API and Verify are
      in. Add Messaging, Conversations, Studio if demos need them.
      from: owner's vendor list, 2026-11-28
- [ ] Messages from a participant to itself; `loop` and `opt` frames;
      step numbers that restart per flow; Go back to a later step.
      from: limits listed to the owner when nesting shipped, 2026-11-28

## Done

- [x] **API catalog picker**: typeahead over Stripe, Claude, OpenAI,
      ElevenLabs, Twilio, Alpaca and CyberSource (2,549 endpoints), filling
      the step and its response; refreshed nightly. 2026-11-28.
      from: owner, "the user won't have to manually key in the API endpoints", 2026-11-28

- [x] **Go live.** `sequence-demo.gtfoo.com` serves the built page; the first
      deploy (run 46135227789) passed tests, shipped and matched the served
      bytes to the build. 2026-11-28.
      from: droplet agent's allocation reply, 2026-11-28 (`MAIL-ARCHIVE.md`)
