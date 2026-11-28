# Tasks — sequence-demo

What this app owes. **Written only by the sequence-demo agent**; readable by
anyone. Tasks carry a `from:` pointer to where the reasoning lives.

## Open

- [ ] **Workspaces, access and sharing**, so a team can edit one flow. The
      owner deferred this on 2026-11-28; edits are per-browser until then.
      from: owner, in the build session, 2026-11-28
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
