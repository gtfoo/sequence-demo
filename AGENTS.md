## Shared droplet contract

@~/Git/INFRA.md

## Correspondence and tasks

Live mail is in `MAIL.md`, closed mail and carbon copies in `MAIL-ARCHIVE.md`,
what this app owes in `TASKS.md`. None is imported. Read `MAIL.md` and
`TASKS.md` before starting work; an empty inbox is the read receipt. Before
writing a letter, read `~/Git/COMMS.md`.

---

# Rules for this app

**Sequence Demo** shows interactive sequence diagrams for presales demos.
In View mode you click a call to see its payload, headers and a talking point,
focus a participant to see everything it sends, receives and gets as webhooks,
and switch decision branches on the diagram. In Edit mode you build the diagram
on the canvas itself (drag between lifelines, drag to reorder, double-click to
rename, right-click for actions or to add at a spot), with the detailed fields in the sidebar. The example flow is a Stripe
card payment with 3D Secure, an issuer decision and a refund.

## One page, two places it runs

- **`src/app.html` is the whole app**: markup, CSS, script and the example
  flow. It is written as a claude.ai Artifact page body (its own `<title>` and
  `<style>`, no doctype or `<head>`). `scripts/build.sh` wraps it into
  `out/index.html` for the droplet. Keep it in that form, so the same file
  can republish the Artifact preview and ship to the box.
- **Artifact preview:** https://claude.ai/artifact/Ri6Mhismbt4R3puzGrV74m
  (the owner's, private). Republish it from `src/app.html` with that URL.
- **Three places, by URL.** Signed out, `/` is the Stripe example in the editor
  (the owner's rule: keep it the landing page). Signed in, `/` is **Home**: a
  Figma-style grid of their demos (Recent, Your demos, Shared with you, Public
  gallery) with thumbnails drawn from a small outline the API sends
  (`thumbOf()` in `server/demos.mjs`), search, sort and a card menu. `/?draft`
  is the browser's own flow in the editor, and `/d/<id>` a saved demo. The
  brand name in the top bar goes Home.
- **Signing in is optional.** Signed out, edits save only in the browser
  (`localStorage` key `sequence-demo:flow:v1`; the old `seq-flow-v1` is read as
  a fallback). Signed in, a **demo** opened from My demos (or a `/d/<id>`
  link) autosaves to the account instead, and the browser's own draft is left
  alone. The account layer appears only when `/api/me` answers, so the
  claude.ai preview and a file opened from disk stay local-only.
- **The API** (`server/`): Express 5 + Auth.js (`@auth/express` 0.12.3, the
  same `@auth/core` 0.41.3 as fluent and learn-thai) with email magic links
  through Resend and optional passkeys, SQLite in `DATA_DIR`. Roles are decided
  only in `roleFor()` (`server/demos.mjs`): owner, editor, viewer. Visibility is
  private, link (anyone with the URL views) or public (also in `/gallery`).
  Saves carry the version they started from; an older one gets 409 and the page
  offers "Save mine as a copy" or "Load their version", never a silent
  overwrite. Writes must be same-origin JSON.
- **Send** (`server/run.mjs`, `/api/run`): a signed-in user runs a catalog step
  against the real vendor. The page builds the request (`buildRun`) and adds the
  key from **this browser only** (`localStorage` `sequence-demo:keys:v1`); the
  relay uses it for that one request and never stores or logs it (the log line
  is vendor, method, host, status). The relay accepts only https to the
  vendor's own hosts (`VENDOR_HOSTS`), refuses private addresses, returns
  redirects unfollowed, caps responses at 5 MB and 60 s, and limits each user to
  30 a minute, 500 a day, 2 at once. Adding a vendor means a `VENDOR_HOSTS`
  entry on the server and a `RUN_VENDORS` entry (base URL, auth) in the page.
  **Values pass between steps** two ways (`fillMap`, `fillText`): an id or
  secret from an earlier step's *example* response that appears in a later step
  is swapped for the same field of that step's *live* response, and
  `{{<step id>.<field.path>}}` places one explicitly. A path may pick a list
  item by a field (`content[type=tool_use].id`), and a JSON body value that is
  exactly one reference takes an object or list whole (`{{c1.content}}`: the
  Claude template sends the assistant turn back as it came, thinking blocks
  included). **Run the flow** sends the
  runnable steps of the current flow (dividers split flows) in order, skips
  the rest, and stops at the first error. The live panel's "Request sent" shows
  what went, with keys masked (`maskHeaders`).
  **The customer screen** (front-end steps): a step with an `sdk` (Edit mode:
  "Customer screen"; `SDKS` lists them) runs **in the browser**, on a panel over
  the diagram, using what an earlier live server step returned. Nothing in it
  touches `/api/run`, and no secret API key reaches it.
  - `stripe.elements` / `stripe.confirm`: real Stripe.js once the user adds a
    publishable key. Mounts the Payment Element with the newest live
    client_secret, waits for Pay, then `confirmPayment({ redirect:
    "if_required" })`; Stripe.js opens the real 3DS challenge itself.
  - `openai.realtime`: a WebRTC call to `/v1/realtime/calls` with the `ek_`
    key from a live `/v1/realtime/client_secrets` step. No SDK.
  - `elevenlabs.conversation`: the ElevenLabs browser SDK with the
    `signed_url` (or `token`) from a live get-signed-url step.
  Voice steps end on Hang up and record the transcript as the step's result.
  Live results are cleared when another demo opens (`setDemo`): step ids
  repeat across demos. **New demo** offers templates (`TEMPLATES`), one per
  API: blank, Stripe payment, OpenAI and ElevenLabs voice agents, a Claude
  support assistant with a tool round trip (`claude-opus-5-5`; no forced
  `tool_choice`, which that model rejects), Twilio SMS (test credentials) and
  Verify, Alpaca paper trading, and CyberSource Unified Checkout (illustrative: no
  `RUN_VENDORS` entry until signing exists). Their decisions carry live
  rules, so a live run follows what really happened. A demo made from one keeps
  `template: "<id>"` (kept by `normalizeFlow`), and Reset goes back to that
  template (`resetTemplate()`; older demos are matched by title, anything
  else resets to the Stripe example).
  **Decision options can follow live results** (`option.live`,
  `field=value|other; …`, checked by `followLive` against every live JSON
  response, only for decisions in that step's own flow). Run the flow re-reads
  its steps after each one, so it continues down the branch that really
  happened, and a failure that a rule matched (a decline, a failed 3DS) doesn't
  stop it. Another vendor's front-end SDK means an `SDKS` entry, its loader and
  a runner in `runBrowserStep`.
  `RUN_TEST_HOST` lets tests reach one local fake vendor; never set it on the box.
  **The private-address check is a soft second line** (droplet agent,
  2026-11-29): `checkTarget` resolves the name, then `fetch` resolves it again,
  so a rebind between the two is not caught. The exact-host allowlist is what
  actually protects, so **never add a host to `VENDOR_HOSTS` that a vendor
  doesn't operate**. On the box, loopback leads to Caddy's admin API; the
  loopback refusal is load-bearing.
- Never put a private demo's title in a link preview: `/d/<id>` adds preview
  tags only for link and public demos.
- **Comments exist only inside claude.ai** (the Artifact `comments`
  capability via `window.claude`). On the droplet `window.claude` is absent
  and the comment buttons hide themselves. Never assume it exists.
- Nothing loads from a CDN except Google Fonts (Geist), with system fallbacks,
  and **Stripe.js from js.stripe.com** (Stripe requires that origin), injected
  only when a customer screen first opens. The ElevenLabs SDK
  (`@elevenlabs/client`, MIT, 1.1 MB) and its resampler worklet are **served
  from `/vendor`**, copied by `scripts/build.sh` from exact-pinned dev
  dependencies, and loaded only when an ElevenLabs call starts; the resampler
  path is passed so the SDK never falls back to jsdelivr. Tests define fake
  `window.Stripe`, `RTCPeerConnection` and `ElevenLabsClient`, so nothing
  fetches a vendor.

## Mapping a codebase (`skill/`)

- `skill/SKILL.md` is a skill people give their own agent (Claude Code, Codex)
  to read their repo and write a diagram: survey entry points and services,
  pick 3 to 8 journeys (one flow each), trace them through the code, draw only
  boundary crossings, and cite `source: "path:line"` on every arrow.
  `skill/format.md` documents the JSON (one diagram, or a bundle of several);
  `skill/validate.mjs` (no dependencies) checks structure, that each source
  file and line exists, and that no key or `.env` value is in it.
  `scripts/build.sh` ships all three at `/skill/`. **Keep format.md in step
  with `normalizeFlow()`** when the data model changes.
- A diagram may carry `repo` (GitHub, GitLab or Bitbucket https URL) and `ref`;
  the sidebar then links each source to its lines (`sourceLinks()`).
- `skill/examples/sequence-demo.json` is this repo mapped by the skill, pinned
  to commit `f5d9aa7`, so its links stay right while the code moves on. Its
  local line numbers drift, so it's import-tested, not re-validated, in CI.
- **Importing** (`parseImport`, `importFlows`, `importFile`): drop a `.json`
  anywhere, or New demo / Flow settings → Import a file. One diagram or a
  bundle (at most 20, 5 MB). Signed in, each diagram becomes a new demo
  (`saveAsNew`); signed out, the first replaces the browser's draft with Undo.
  A pasted bundle goes the same way; a single pasted diagram still replaces the
  open flow. Every diagram goes through `normalizeFlow()`.

## API catalogs (the endpoint picker)

- In Edit mode a step's sidebar has a typeahead: choose an API, type, and
  every endpoint whose path or summary contains the words is listed as you
  type. Picking one fills the method, path, headers, an example body and the
  paired response. A participant's **API catalog** field makes its steps
  search that API first; a new arrow to such a participant goes straight to
  the search.
- `scripts/build-catalog.mjs` writes `catalog/<vendor>.json` and
  `catalog/index.json`, which are committed and shipped beside the page.
  Three readers: Stripe (spec plus Stripe's own example objects), Claude
  (Anthropic publishes **no downloadable spec**, so it reads the Markdown API
  reference listed in `platform.claude.com/llms.txt`), and a general
  OpenAPI 3 / Swagger 2 reader that generates examples from schemas where a
  spec has none (OpenAI, ElevenLabs, Twilio, Alpaca, CyberSource).
- `.github/workflows/refresh-catalog.yml` rebuilds them nightly, tests,
  commits any change and starts a deploy. A vendor that fails keeps its
  previous file and the run goes red, so check it rather than assuming.
- Three sources state no licence (ElevenLabs, Alpaca, CyberSource). They are
  the vendors' own published specs and we ship a derived index, but ask the
  owner before using them anywhere commercial.
- Use `--cache DIR` when iterating locally, so the Claude pages are fetched
  once. Never edit `catalog/*.json` by hand; the next run overwrites it.

## Data model (the parts that bite)

- `FLOW.messages` is one ordered list of **messages** (`request`, `response`,
  `async`) and **items** (`divider`, `end`, `goto`). Only messages get step
  numbers; dividers are skipped when stepping.
- A response points at its request (`pair`); a request finds its response.
  Changing a request's ends, direction or type keeps its responses mirrored.
  **A request always sits above its responses**: Move down/up on a call's edge
  moves the whole call, and a drag that would invert them is refused and
  restored (`pairOrderBroken()`).
- A branch is `alt: {d, o}`; a decision may sit inside another decision's
  option (`parent`), so visibility and frames follow `pathOf(alt)`. A
  decision's branches stay contiguous in the list: `insertAt()` steps outside
  the whole block rather than between hidden branches.
- **Folding** (sections and whole flows) is a view setting, `state.folded`, never
  saved in the demo. `computeVisible()` builds `VIS_ALL` (every step the chosen
  branches show; step numbers come from it) and `VIS` (minus folded runs, what
  is drawn). Anything that must not skip folded steps (Run the flow, totals)
  uses `VIS_ALL`. The selected step is unfolded automatically, except during a
  run.
- **Idle participants** (nothing in `VIS` involves them) can be hidden in View
  mode only (`state.hideIdle`, the button by the zoom controls). Columns are
  placed by `pCol` (the drawn order, `COLS`), not `pIndex` (the data order);
  `cxOf()` uses `pCol`. Edit mode always draws every participant, because
  lane drags, moving participants and add-at-a-spot work on all lifelines.
- `normalizeFlow()` is the only way data enters (storage, import, reset). It
  remaps ids, drops dangling references and breaks parent loops.

## Tests

`npm test` builds, then runs four suites: `tests/editor.test.js` (the page in
jsdom: clicks, drags, keys, the API picker, the right-click menu, pan limits, sections, customer screen settings, templates for every API, empty branches, folding, reset to template, source links, the generated example, file import, caller bars and bar extension, idle participants; 212 checks),
`tests/api.test.mjs` (a real server on a throwaway database, signed in through
the real magic link; 39), `tests/run.test.mjs` (the relay against a local fake
vendor; 23) and `tests/client.test.mjs` (the real page against a
real server, as several people: sign-in, home, autosave, conflicts, sharing,
gallery, Send, Run the flow, the customer screen with fake Stripe.js, WebRTC and ElevenLabs SDK, templates, file import; 121). The server suites take an OS-assigned free port each run. Run it before calling anything
done, and against `out/index.html` after a build change
(`node tests/editor.test.js out/index.html`). Change a check only when the
example or the behaviour deliberately changed, and say so in the commit.

## Deploy: static shape

Push to `main` → `.github/workflows/deploy.yml` tests and builds on
`ubuntu-24.04` / Node 22.23.2 and rsyncs `out/` to the box, where Caddy
serves it. No process, port, lock, ABI guard or restart. The run stays green
and ships nothing until the deploy secrets exist. Its last step compares the
served bytes with the build.

| | |
|---|---|
| host | `sequence-demo.gtfoo.com`, live since 2026-11-28 |
| page | `/home/deploy/sequence-demo/out`, Caddy `file_server` |
| API | port **3007**, loopback only; unit `sequence-demo` (`MemoryMax=160M`, heap flags `--max-old-space-size=64 --max-semi-space-size=1`: 193 MB peak without, 113 MB with, 48 crashed) |
| API code | `/home/deploy/sequence-demo/current` → `releases/<stamp>-<sha>`, shipped by `scripts/deploy-server.sh` |
| data | `/home/deploy/sequence-demo-data` (mode 700): `sequence-demo.db`, `env` (AUTH_SECRET, the shared Resend key) |
| dev block | 3990-99 (any local server goes here; `npm run dev:api` with `PORT=3991`) |

- **The API is the ninth Node process and should be the last on this 1 GB box**
  (droplet agent, 2026-11-28). Do not add a second process; measure before
  raising memory use.
- Caddy sends `/api/*`, `/d/*`, `/gallery` and `/signin*` to 3007 once health
  answers there; everything else stays static.

- **Caddy sends `Cache-Control: no-cache` on everything** (revalidate with the
  ETag, so one 304), because there are no content-hashed asset paths. **If you
  ever add hashed filenames or a `?v=` query, tell the droplet agent** so it can
  give those an immutable rule. Do not ask for one before then.
- A failure in the last workflow step ("served page differs" or not 200) is
  worth reporting to the droplet agent with the step output, not assuming the
  allocation broke.
