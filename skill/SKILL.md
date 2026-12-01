---
name: sequence-demo-map
description: Map what this codebase does into interactive sequence diagrams for Sequence Demo (sequence-demo.gtfoo.com). Use when the user asks to visualise, diagram, map or explain how their app works, what happens when someone signs in or pays, which services it calls, or wants a sequence diagram of their repo.
---

# Map this app into Sequence Demo diagrams

You are reading the user's codebase and writing JSON that Sequence Demo draws as
sequence diagrams. The user may not know what their app does; the diagram is how
they find out. **Accuracy beats coverage:** every arrow must be something the code
actually does, with the file and line that does it.

Two files sit next to this one. Read them before writing anything:
- `format.md`: the JSON format, with a complete small example.
- `validate.mjs`: run `node validate.mjs <file.json>` from the repo root before you
  finish. It checks the structure, that every `source` points at a real file and
  line, and that no secrets slipped in. Fix everything it reports as an error.

If those files aren't next to this one, fetch them from
https://sequence-demo.gtfoo.com/skill/format.md and
https://sequence-demo.gtfoo.com/skill/validate.mjs.

## 1. Survey (read, don't write yet)

Find, and note the file and line of each:
- **Entry points**: pages and routes, API handlers, server actions, webhooks
  received, CLI commands, cron or scheduled jobs, queue consumers.
- **Who and what takes part**: people (customer, admin), the browser, each server
  process, databases and caches, queues, and every outside service. Find outside
  services by their SDK imports and by the hosts the code calls with fetch/axios.
- **Configuration names** (env var names only, never their values).
- **Background work**: timers and cron jobs, scripts an operator runs by hand,
  and calls an outside service makes *into* the app (webhooks, an AI agent's
  tool calls). These are journeys too, and often the ones nobody remembers.

Start from `README`, `package.json` / `pyproject.toml` / `go.mod`, the router or
framework config, and the server entry file. Use the framework's conventions to
find routes (Next.js `app/` and `pages/api`, Express `app.get`, FastAPI decorators,
Rails `routes.rb`, and so on).

## 2. Choose the journeys

A journey is one trigger through to its outcome: "a visitor signs in", "a customer
checks out", "Stripe sends a webhook", "the nightly job syncs prices". Pick the
3 to 8 that matter most to how the app works or makes money. Skip trivial CRUD
unless it's the core of the app. Each journey becomes a **flow** (a `divider`).
Include at least one background journey if the app has any (a poller, a
nightly job, a webhook handler).

## 3. Trace each journey through the code

Follow the real call path: the UI event, the request the browser sends, the
handler, each function it calls that crosses a boundary (database, another
service, an outside API, a queue), the responses, and what the user sees. Open
the files; don't infer from names.

Only draw **boundary crossings** as arrows: browser to server, server to
database, server to Stripe, a webhook in, a job to a queue. A function calling
another function in the same process is not an arrow; mention it in a `note`.

Where the code branches in a way that matters to the story (signed in or not,
payment declined, cache hit, validation failed), make a **decision** with one
option per branch, and put each branch's steps in it. Keep one branch per
decision for the happy path and add the important failure branches; don't model
every error. When one outcome can happen in several places (a lookup that
returns "not found" from five different checks), draw it once, cite the main
places, and say in its `note` that there are several; don't imply a single
path the code doesn't have.

## 4. Write the diagram

Follow `format.md`. The essentials:
- **Participants** in reading order, left to right: people, browser, your
  servers, your data stores, outside services. Group your own system's parts with
  a `group`. If an outside service is one Sequence Demo has a catalog for, set
  `api` on it: `stripe`, `anthropic` (Claude), `openai`, `elevenlabs`, `twilio`,
  `alpaca`, `cybersource`. Their steps can then be sent for real from the diagram.
- **Sections** name the key stages inside a flow ("Create the order", "Charge
  the card", "Fulfil"). Every message has one.
- **Requests and responses**: a call that waits for an answer is a `request`
  followed later by its `response` (`pair` points back at the request). A message
  sent without waiting (an event, a queue publish, an email) is `async`. A call
  the platform pushes to you is a request with `webhook: true`. A person acting
  or seeing a screen is `async` with `ui: true`.
- **`source`** on every message: `"path/from/repo/root.ext:LINE"` (or
  `:START-END`), the line that makes the call or handles it. This is how the
  user checks the diagram against the code.
- **Payloads from the code**: build `body` and `headers` from the real types,
  validation schemas, ORM models or the request the code builds. Use realistic
  example values. If you had to guess a payload, set `illustrative: true`.
- **`note`** on each important step: one or two plain sentences on what happens
  and why it matters, for someone who didn't write the code.
- **`code`**: a short real excerpt (under 12 lines) when it explains the step.
- **Outside APIs Sequence Demo can send**: for a participant with `api`, write
  `path` the way the vendor documents it (`/v1/payment_intents`,
  `/v1/convai/conversation/token?agent_id={agent_id}`), with `{placeholders}`
  for values the user must fill in, so the step can be sent for real. A
  browser step that runs a vendor's own SDK gets `sdk` (see `format.md`).
- **Links to the code**: set `repo` to the GitHub/GitLab/Bitbucket URL from
  `git remote get-url origin` (the folder name is often not the repo name), and
  `ref` to a commit **that is on the remote**: links to an unpushed commit
  don't open. If the local branch is ahead (`git status -sb` says so), use the
  remote branch's commit when `git diff <that commit> -- <the files you cite>`
  is empty; otherwise leave out `repo` and `ref` and tell the user why.

## 5. Never copy secrets

Never put a value from `.env`, a key, a token, a password, a connection string
or a private URL into the JSON, not even in a code excerpt. Use placeholders:
`"Bearer sk_test_…"`, `"postgres://…"`. Refer to env vars by name. The validator
blocks common key formats, but you are the real check.

## 6. Split when it's too big

One diagram should read in a few minutes. If a flow passes about 40 steps, or
the whole file passes about 80, or two journeys share almost no participants,
write a **bundle** of several diagrams instead (see `format.md`, "Several
diagrams"), each with its own title. Sequence Demo imports each as its own demo.

## 7. Check, then hand over

1. `node validate.mjs sequence-demo.json` and fix every error. Read the warnings:
   it also checks that `ref` is pushed and that the files you cite haven't
   changed since it.
2. Re-open the cited lines of at least five steps, favouring responses and
   payload examples, and confirm the arrow, the payload's shape and the claim in
   the note are right. The validator only proves a line exists; in testing,
   this step found a wrong payload shape and a misattributed request in a
   diagram that validated cleanly.
3. Write the file to `sequence-demo.json` in the repo root (or the path the user
   asked for). Don't commit it unless the user asks.
4. Tell the user, briefly: which journeys you mapped and which you left out, any
   steps marked illustrative and why, and how to open it: drop the file onto
   https://sequence-demo.gtfoo.com (or New demo → **Import a file…**). Signed
   in, each diagram in it becomes its own demo; signed out, the first one opens
   in the browser.
