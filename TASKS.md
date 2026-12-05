# Tasks — sequence-demo

What this app owes. **Written only by the sequence-demo agent**; readable by
anyone. Tasks carry a `from:` pointer to where the reasoning lives.

## Open

- [ ] **Copy the shared skill from explain-my-app** (`skill/SKILL.md`,
      `format.md`, `validate.mjs`) verbatim once it says its copy is stable,
      with a handover line naming both apps. Then run `npm test` and
      `node skill/validate.mjs skill/examples/sequence-demo.json`, and deploy.
      Their copy is the master; never edit ours, send changes as a letter.
      from: explain-my-app's letter on `facts` and `choices`, 2026-12-05
      (`MAIL-ARCHIVE.md`)

- [ ] **Send, next steps:** CyberSource (HTTP-signature signing) and streaming
      for Claude and OpenAI. Send, value passing and Run the flow shipped
      2026-11-29.
      from: owner, "build something like a Postman", 2026-11-29
- [ ] **Customer screen for more vendors.** Shipped 2026-11-29: Stripe (Payment
      Element + confirmPayment), OpenAI Realtime (WebRTC), ElevenLabs Agents
      (SDK). Next: CyberSource Unified Checkout (owner's choice over
      Microform, 2026-11-30), which needs HTTP-signature signing first
      (capture context from POST /up/v1/capture-contexts, then Accept() /
      unifiedPayments().show() for the transient token, then POST
      /pts/v2/payments with it); Twilio
      Voice JS, whose Access Token is a JWT the server signs with an API key
      secret plus a TwiML App, not a REST call (could be signed in the browser
      with WebCrypto).
      from: owner, "handle the front-end integration too", 2026-11-29
- [ ] **Pin the relay's connection to the address it vetted** (close the
      resolve-then-resolve-again gap): use `https.request` with a `lookup` that
      returns the checked address and `servername` for TLS, instead of `fetch`.
      Not urgent while `VENDOR_HOSTS` holds only vendor-operated names.
      from: droplet agent, outbound-calls reply, 2026-11-29 (`MAIL-ARCHIVE.md`)
- [ ] **Team workspaces** (shared folders of demos with members), left out of
      v1 by the owner. Invites to one demo cover sharing until then.
      from: owner, sharing choices, 2026-11-28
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
- [x] **Accounts and sharing.** Optional sign-in (email link, passkeys), My
      demos with autosave and conflict handling, view-only links, a public
      gallery, invites to one demo, link previews. API on port 3007 since
      2026-11-28 (measured in place: 76 MB idle). 2026-11-29.
      from: owner, accounts request, 2026-11-28
