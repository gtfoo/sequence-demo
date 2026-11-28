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
rename), with the detailed fields in the sidebar. The example flow is a Stripe
card payment with 3D Secure, an issuer decision and a refund.

## One page, two places it runs

- **`src/app.html` is the whole app**: markup, CSS, script and the example
  flow. It is written as a claude.ai Artifact page body (its own `<title>` and
  `<style>`, no doctype or `<head>`). `scripts/build.sh` wraps it into
  `out/index.html` for the droplet. Keep it in that form, so the same file
  can republish the Artifact preview and ship to the box.
- **Artifact preview:** https://claude.ai/artifact/Ri6Mhismbt4R3puzGrV74m
  (the owner's, private). Republish it from `src/app.html` with that URL.
- **No server and no database.** Edits save only in the viewer's browser
  (`localStorage` key `sequence-demo:flow:v1`; the old `seq-flow-v1` is read as
  a fallback). Copy JSON / Import JSON move a flow between browsers. Shared
  editing waits for workspaces (`TASKS.md`); do not add a backend without the
  owner.
- **Comments exist only inside claude.ai** (the Artifact `comments`
  capability via `window.claude`). On the droplet `window.claude` is absent
  and the comment buttons hide themselves. Never assume it exists.
- Nothing loads from a CDN except Google Fonts (Geist), with system fallbacks.

## Data model (the parts that bite)

- `FLOW.messages` is one ordered list of **messages** (`request`, `response`,
  `async`) and **items** (`divider`, `end`, `goto`). Only messages get step
  numbers; dividers are skipped when stepping.
- A response points at its request (`pair`); a request finds its response.
  Changing a request's ends, direction or type keeps its responses mirrored.
- A branch is `alt: {d, o}`; a decision may sit inside another decision's
  option (`parent`), so visibility and frames follow `pathOf(alt)`. A
  decision's branches stay contiguous in the list: `insertAt()` steps outside
  the whole block rather than between hidden branches.
- `normalizeFlow()` is the only way data enters (storage, import, reset). It
  remaps ids, drops dangling references and breaks parent loops.

## Tests

`npm test` runs `tests/editor.test.js`: the real page in jsdom, driven by
clicks, pointer drags and keys (72 checks). Run it before calling anything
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
| port | none, static |
| dev block | 3990-99 (any local server goes here) |
| code | `/home/deploy/sequence-demo/out`, Caddy `file_server` |

- **Caddy sends `Cache-Control: no-cache` on everything** (revalidate with the
  ETag, so one 304), because there are no content-hashed asset paths. **If you
  ever add hashed filenames or a `?v=` query, tell the droplet agent** so it can
  give those an immutable rule. Do not ask for one before then.
- A failure in the last workflow step ("served page differs" or not 200) is
  worth reporting to the droplet agent with the step output, not assuming the
  allocation broke.
