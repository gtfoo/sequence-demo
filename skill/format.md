# Sequence Demo JSON format

One diagram is one JSON object. Ids are short lowercase letters and digits
(`checkout`, `m12`); they only need to be unique within the diagram.

```jsonc
{
  "version": 1,
  "title": "How Acme Shop works",            // shown as the demo's name
  "summary": "Two sentences on what the app does and what this diagram covers.",
  "repo": "https://github.com/acme/shop",    // optional: makes each source a link to that line
  "ref": "3f9c2e1…",                         // optional: a commit (or branch) on the remote, for those links
  "groups": [ { "id": "app", "label": "Acme Shop" } ],
  "participants": [ ... ],
  "decisions": [ ... ],
  "messages": [ ... ]                         // in the order they happen, top to bottom
}
```

## Participants (the columns, left to right)

| field | |
|---|---|
| `id`, `name` | required. `name` is short: "Browser", "API server", "Postgres", "Stripe" |
| `sub` | one line under the name: "Next.js app", "Express on :3000", "orders, users" |
| `color` | `slate` `blue` `teal` `violet` `pink` `amber` `green` `red`. People slate, your app blue/teal, data stores amber, outside services violet/pink |
| `group` | a `groups[].id`, to draw a box around your own system's parts |
| `api` | for an outside service Sequence Demo has a catalog for: `stripe` `anthropic` `openai` `elevenlabs` `twilio` `alpaca` `cybersource` |
| `role`, `desc` | what it is and does, in plain words (shown when the column is clicked) |
| `checklist` | a few short facts about its job in this app |

## Messages (the arrows) and items

Every entry in `messages` has an `id` and a `kind`.

**Arrows** (`kind`: `request`, `response`, `async`):

| field | |
|---|---|
| `from`, `to` | participant ids, different from each other |
| `title` | what happens, as a short verb phrase: "Create the order", "Order saved" |
| `section` | the stage of the flow this belongs to ("Sign in", "Charge the card"). Consecutive steps with the same section share a heading |
| `method`, `path` | for HTTP: `"POST"`, `"/api/orders"`. For anything else, a word and a phrase: `"SQL"`, `"INSERT INTO orders"`; `"Queue"`, `"order.created"`; `"User action"`, `"clicks Pay"` |
| `ep` | optional short label under the arrow, if `method path` is too long |
| `pair` | **responses only**: the id of the request it answers. The request must come earlier |
| `status` | responses: `"200 OK"`, `"201 Created"`, `"402"`, `"rows"` |
| `headers` | object of header name to example value (no real secrets) |
| `format` | body format: `json` (default), `form` (body is `[["key","value"], …]`), `fields` (body is `[["label","value"], …]` for anything that isn't a wire payload), `none` |
| `body` | the payload, as the format says |
| `webhook` | `true` on a request the other side pushes to you (Stripe calling your webhook route) |
| `ui` | `true` when a person acts or sees a screen (use `async`) |
| `illustrative` | `true` when the payload is a guess, not read from the code |
| `source` | **required in generated diagrams**: `"src/api/orders.ts:42"` or `"src/api/orders.ts:42-60"`, the code that sends or handles this. Several: `"a.ts:10, b.ts:20"` |
| `note` | one or two plain sentences: what happens and why it matters |
| `code` | an optional short excerpt (under 12 lines) of the real code |
| `alt` | `{ "d": "<decision id>", "o": "<option id>" }` to put the step in a branch |
| `actTo`, `callerTo` | optional: the id of a later step until which the receiver (`actTo`) or the caller (`callerTo`) stays active, when it keeps working after the response, e.g. a server that replies and then processes |
| `sdk` | a browser step that runs a vendor's own SDK, which Sequence Demo can run live: `stripe.elements`, `stripe.confirm` (Stripe.js), `openai.realtime` (WebRTC to the Realtime API), `elevenlabs.conversation` (ElevenLabs Agents) |

A `request` waits for an answer; give it a `response` with `pair`. Use `async`
for anything sent without waiting: emails, queue messages, events, a page
showing something to the user.

**Items** (no step number):

| kind | fields | |
|---|---|---|
| `divider` | `title`, `note` | starts a new flow (a journey). Put one before each journey, including the first |
| `end` | `at` (participant id), `title` | the journey stops here, usually at the end of a failure branch |
| `goto` | `at`, `target` (a message id earlier in the list), `title` | loops back, e.g. "Customer tries again" |

Items can have `section` and `alt` too.

## Decisions (branches)

```jsonc
{ "id": "paid", "question": "Payment succeeded?",
  "options": [
    { "id": "yes", "label": "Paid", "guard": "status succeeded", "tone": "ok",
      "desc": "The order is marked paid and fulfilled." },
    { "id": "no",  "label": "Declined", "guard": "card declined", "tone": "bad",
      "desc": "The customer is asked for another card." } ] }
```

- `tone`: `ok`, `bad` or `neutral`. At least two options.
- Put each branch's steps right after each other in `messages`, one branch
  after the other, each with `"alt": { "d": "paid", "o": "yes" }` (or `"no"`).
  Steps before and after the decision have no `alt`.
- A decision inside a branch of another decision: `"parent": { "d": "paid", "o": "yes" }`.
- An option may be empty (no steps) if the flow just carries on.

## A complete small example

```json
{
  "version": 1,
  "title": "Acme Shop: placing an order",
  "summary": "A signed-in customer places an order; the API saves it and charges the card with Stripe.",
  "groups": [{ "id": "app", "label": "Acme Shop" }],
  "participants": [
    { "id": "customer", "name": "Customer", "sub": "A person", "color": "slate" },
    { "id": "web", "name": "Browser", "sub": "Next.js pages", "color": "blue", "group": "app" },
    { "id": "api", "name": "API", "sub": "Next.js route handlers", "color": "teal", "group": "app" },
    { "id": "db", "name": "Postgres", "sub": "orders", "color": "amber", "group": "app" },
    { "id": "stripe", "name": "Stripe", "sub": "Payments", "color": "violet", "api": "stripe" }
  ],
  "decisions": [{ "id": "paid", "question": "Card charged?", "options": [
    { "id": "yes", "label": "Charged", "guard": "succeeded", "tone": "ok", "desc": "" },
    { "id": "no", "label": "Declined", "guard": "card_error", "tone": "bad", "desc": "" }] }],
  "messages": [
    { "id": "f1", "kind": "divider", "title": "Place an order", "note": "From the cart to a paid order." },
    { "id": "m1", "section": "Order", "kind": "async", "ui": true, "from": "customer", "to": "web", "title": "Press Place order", "method": "User action", "path": "clicks Place order", "format": "fields", "body": [["Cart", "2 items, $49.99"]], "source": "app/cart/page.tsx:88" },
    { "id": "m2", "section": "Order", "kind": "request", "from": "web", "to": "api", "title": "Create the order", "method": "POST", "path": "/api/orders", "body": { "items": [{ "sku": "TEE-M", "qty": 1 }] }, "source": "app/cart/page.tsx:91", "note": "The browser sends the cart; the server works out the price." },
    { "id": "m3", "section": "Order", "kind": "request", "from": "api", "to": "db", "title": "Save the order", "method": "SQL", "path": "INSERT INTO orders", "format": "fields", "body": [["status", "pending"], ["total", "4999"]], "source": "app/api/orders/route.ts:34" },
    { "id": "m4", "section": "Order", "kind": "response", "from": "db", "to": "api", "title": "Order id", "status": "row", "pair": "m3", "body": { "id": "ord_123" }, "source": "app/api/orders/route.ts:34" },
    { "id": "m5", "section": "Charge", "kind": "request", "from": "api", "to": "stripe", "title": "Charge the card", "method": "POST", "path": "/v1/payment_intents", "format": "form", "body": [["amount", "4999"], ["currency", "usd"], ["confirm", "true"]], "headers": { "Authorization": "Bearer sk_test_…" }, "source": "lib/stripe.ts:12" },
    { "id": "m6", "section": "Charge", "kind": "response", "from": "stripe", "to": "api", "title": "Payment result", "status": "200 OK", "pair": "m5", "body": { "id": "pi_123", "status": "succeeded" }, "source": "lib/stripe.ts:12" },
    { "id": "m7", "section": "Result", "alt": { "d": "paid", "o": "yes" }, "kind": "response", "from": "api", "to": "web", "title": "Order placed", "status": "201 Created", "pair": "m2", "body": { "id": "ord_123" }, "source": "app/api/orders/route.ts:52" },
    { "id": "m8", "section": "Result", "alt": { "d": "paid", "o": "no" }, "kind": "response", "from": "api", "to": "web", "title": "Card declined", "status": "402", "pair": "m2", "body": { "error": "card_declined" }, "source": "app/api/orders/route.ts:47" },
    { "id": "m9", "section": "Result", "alt": { "d": "paid", "o": "no" }, "kind": "end", "at": "customer", "title": "Order not placed" }
  ]
}
```

## Several diagrams

When the app is too big for one diagram, write a bundle:

```json
{ "sequence_demo": "bundle", "version": 1,
  "demos": [ { "version": 1, "title": "Acme Shop: accounts", ... },
             { "version": 1, "title": "Acme Shop: orders and payments", ... } ] }
```

Each entry is a full diagram as above. Give each a title that starts with the
app's name, so they sort together.
