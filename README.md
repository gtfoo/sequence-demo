# Sequence Demo

Interactive sequence diagrams for presales demos.

- **View:** click any call to see its payload, headers and a talking point.
  Click a participant to see what it receives, sends and gets as webhooks, with
  everything else faded. Switch decision branches right on the diagram, and
  step through with the arrow keys.
- **Edit:** drag between lifelines to add a call (its response is added for
  you), drag to reorder, double-click any text to rename. Right-click anything
  for its actions, or blank space to add a step, End, Go back or new flow there. The sidebar holds the
  details: endpoints, headers, bodies, branches, participants and flows.
- **API catalogs:** pick an endpoint instead of typing it. Choose Stripe,
  Claude, OpenAI, ElevenLabs, Twilio, Alpaca or CyberSource, type a few
  letters, and the matching endpoints appear as you type. Picking one fills
  the method, path, headers, an example request and the response. The
  catalogs are rebuilt nightly from each vendor's published spec
  (`npm run catalog`).
- **Home:** signed in, the start page lists your demos as cards with
  thumbnails (recent, yours, shared with you, public), with search and sort.
- **Send for real:** signed in, press Send on a step from Stripe, Claude, OpenAI,
  ElevenLabs, Twilio or Alpaca to call the real API with your own test key and
  see the live response (JSON, or an audio player). Keys stay in your browser.
  **Run the flow live** sends every such step in order, passing real ids from
  each response into the next (or use `{{step.field}}` references).
- **Customer screen:** add a Stripe publishable key and the frontend's steps run
  for real in your browser: Stripe's Payment Element appears on a checkout
  panel, you pay with a test card, Stripe.js runs the real 3D Secure challenge,
  and the diagram switches to the branch that actually happened (authenticated
  or failed, approved, soft or hard decline). Voice agents work the same way:
  the **OpenAI Realtime** and **ElevenLabs** templates (New demo → Start from)
  get a short-lived credential on the server, then open a real call from your
  browser, with a live transcript on the customer screen.
- **Templates for every API:** New demo → Start from offers a working flow for
  each catalog: Stripe card payment, OpenAI and ElevenLabs voice agents, a
  Claude support assistant that calls a tool, Twilio SMS and phone
  verification, Alpaca paper trading, and CyberSource Unified Checkout (diagram only
  for now).
- **Map your own app:** give your coding agent the skill at
  https://sequence-demo.gtfoo.com/skill/SKILL.md and ask it to map your repo.
  It writes a diagram (one flow per user journey, every arrow linked to the
  line of code that does it), checks it with `validate.mjs`, and you drop the
  file onto the page (or New demo → Import a file). A bundle becomes one demo
  per diagram. `skill/examples/sequence-demo.json` is
  this repo, mapped that way.
- **Accounts and sharing (optional):** sign in with an emailed link or a
  passkey to save demos to your account. Share a demo by link (view only),
  publish it to the public gallery, or invite someone by email to view or edit
  it. Without signing in, everything still works and saves in your browser.
- **Notation:** UML conventions. Solid line and filled head for a synchronous
  request, dashed line and open head for a response, open head for async,
  activation bars, `alt` frames that can nest, End markers and Go back loops.

The example is a Stripe card payment with 3D Secure, an issuer decision
(approved, soft decline with retry, hard decline) and a refund. Payloads are
illustrative.

## Run it

It is one HTML file with no build dependencies:

```bash
npm run build        # writes out/index.html
npm test             # builds, then 272 end-to-end checks (page, API, page + API)
```

Open `out/index.html` in a browser. Edits are saved in that browser only;
use **Copy JSON**, **Import a file** and **Paste JSON** in Flow settings to move a flow.

Deployed at https://sequence-demo.gtfoo.com as a static site.
