// End-to-end checks of the viewer and editor in jsdom: boots the real page, drives it with
// clicks, pointer drags and keys, and asserts on the flow data and the rendered diagram.
// Usage: node tests/editor.test.js [page.html]   (defaults to src/app.html)
const { JSDOM } = require("jsdom");
const fs = require("fs");
const path = require("path");
const html = fs.readFileSync(process.argv[2] || path.join(__dirname, "..", "src", "app.html"), "utf8");
const errors = [];
const dom = new JSDOM("<!doctype html><html><head></head><body>" + html + "</body></html>", {
  runScripts: "dangerously", pretendToBeVisual: true, url: "https://example.test/",
  beforeParse(w) {
    w.matchMedia = () => ({ matches: false, addEventListener() {} });
    w.ResizeObserver = class { constructor(cb) { this.cb = cb; } observe() { setTimeout(() => this.cb([]), 0); } };
    w.Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700 }; };
    w.Element.prototype.setPointerCapture = function () {};
    w.addEventListener("error", e => errors.push(e.message));
    // serve catalog/*.json from the repo, as the deployed site does
    w.fetch = async url => {
      const m = /^catalog\/([a-z0-9]+)\.json$/.exec(String(url));
      const file = m && path.join(__dirname, "..", "catalog", m[1] + ".json");
      if (!file || !fs.existsSync(file)) return { ok: false, status: 404, json: async () => { throw new Error("404"); } };
      const text = fs.readFileSync(file, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    };
  }
});
const w = dom.window, d = w.document, E = s => w.eval(s);
w.console.error = (...a) => errors.push(a.join(" "));
let passed = 0, failed = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); if (c) passed++; else { failed++; process.exitCode = 1; } };
const click = el => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
function ptr(type, el, cx, cy) { const e = new w.MouseEvent(type, { bubbles: true, clientX: cx, clientY: cy, button: 0 }); Object.defineProperty(e, "pointerId", { value: 1 }); el.dispatchEvent(e); if (type === "pointerup") E("suppressClick = false"); }
const toClient = (dx, dy, body = true) => { const v = E("view"); return [v.x + dx * v.s, (body ? v.y + 100 * v.s : 0) + dy * v.s]; };
setTimeout(() => {
  try {
    ok(E("VIS.filter(isMsg).length") === 36, "boots with 36 visible messages");
    click(d.getElementById("modeEdit"));
    ok(E("state.mode") === "edit" && d.querySelector(".lane-hit"), "edit mode shows lane handles");
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    ok(E("state.sel") === "m2" && /Editing step 3/.test(d.getElementById("side").textContent), "select step opens editor form");
    ok(!d.getElementById("etool").hidden, "floating toolbar visible");
    click(d.querySelector('#etool [data-act="kind"][data-v="async"]'));
    ok(E('byId.m2.kind') === "async", "toolbar changes type");
    click(d.getElementById("undoBtn"));
    ok(E('byId.m2.kind') === "request", "undo restores type");
    // draw a new message from customer to the merchant backend (no catalog, so the title editor opens) in the add zone
    const addY = E("LAYOUT.addTop") + 30;
    const [sx, sy] = toClient(E('cxOf("customer")'), addY), [tx] = toClient(E('cxOf("backend")'), addY);
    const lane = d.querySelector('.lane-hit[data-lane="customer"]');
    const svg = d.getElementById("view");
    ptr("pointerdown", lane, sx, sy); ptr("pointermove", svg, sx + 30, sy); ptr("pointermove", svg, tx, sy);
    ok(/Customer → Merchant backend/.test(d.getElementById("ghostG").innerHTML), "ghost arrow while dragging");
    ptr("pointerup", svg, tx, sy);
    const nid = E("state.sel"), nm = E(`byId["${nid}"]`), L = () => E("FLOW.messages.map(m=>m.id)");
    const last2 = L().slice(-2);
    ok(nm && nm.from === "customer" && nm.to === "backend" && last2[0] === nid, "lane drag creates request at end");
    const rid = last2[1], rr = E(`byId["${rid}"]`);
    ok(rr.kind === "response" && rr.pair === nid && rr.from === "backend" && rr.to === "customer", "response auto-created and paired");
    ok(d.querySelectorAll('#bodyG rect.act').length > 0 && /Ask|New request/.test(d.getElementById("bodyG").innerHTML), "pair drawn");
    const inl = d.getElementById("inline");
    ok(!inl.hidden && inl.value === "New request", "inline title editor opens");
    inl.value = "Ask Stripe directly"; inl.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    ok(E(`byId["${nid}"].title`) === "Ask Stripe directly" && !inl.hidden && inl.value === "Response" && E("state.sel") === rid, "Tab saves and jumps to response title");
    inl.value = "Here you go"; inl.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    ok(E(`byId["${rid}"].title`) === "Here you go" && inl.hidden, "response title saved");
    // type change keeps pair in step
    click(d.querySelector(`#bodyG [data-msg="${nid}"] .hit`));
    click(d.querySelector('#etool [data-act="kind"][data-v="async"]'));
    ok(!E(`byId["${rid}"]`) && !E(`FLOW.messages.some(m=>m.pair==="${nid}")`), "switching to async removes response");
    click(d.querySelector('#etool [data-act="kind"][data-v="request"]'));
    ok(E(`FLOW.messages.some(m=>m.kind==="response"&&m.pair==="${nid}")`), "switching back to sync adds response");
    // delete removes both
    const before = L().length;
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    ok(L().length === before - 2 && /and its response/.test(d.getElementById("toastMsg").textContent), "deleting request deletes its response");
    click(d.getElementById("toastAct"));
    ok(L().length === before, "undo restores both");
    // duplicate copies the pair
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    const b2 = L().length;
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }));
    const cid = E("state.sel"), ids = L(), ci = ids.indexOf(cid);
    ok(ids.length === b2 + 2 && ids[ci - 1] === "m3" && E(`byId[FLOW.messages[${ci + 1}].id].pair`) === cid, "duplicate copies request and response after the original pair");
    click(d.getElementById("undoBtn"));
    // drag the m2 step: moves m2+m3 together
    { const [x0, y0] = toClient(18, E("byId.m2._y")), [, y1] = toClient(18, E("byId.e2._y") + 20);
      const svg2 = d.getElementById("view");
      ptr("pointerdown", d.querySelector('#bodyG .stepc[data-msg="m2"]'), x0, y0); ptr("pointermove", svg2, x0, y0 + 10);
      ok(/Move steps 3–4 here/.test(d.getElementById("ghostG").innerHTML), "ghost says the pair moves");
      ptr("pointermove", svg2, x0, y1); ptr("pointerup", svg2, x0, y1);
      const o = L(); ok(o.indexOf("m3") === o.indexOf("m2") + 1 && o.indexOf("m2") > o.indexOf("e2"), "request drags with its response");
      click(d.getElementById("undoBtn")); }
    // alt-drag moves the request alone (up above step 2; dragging it below its own response is refused, tested later)
    { const [x0, y0] = toClient(18, E("byId.m2._y")), [, y1] = toClient(18, E("byId.m1._top") - 4);
      const svg2 = d.getElementById("view");
      const e0 = new w.MouseEvent("pointerdown", { bubbles: true, clientX: x0, clientY: y0, button: 0, altKey: true }); Object.defineProperty(e0, "pointerId", { value: 1 });
      d.querySelector('#bodyG .stepc[data-msg="m2"]').dispatchEvent(e0);
      ptr("pointermove", svg2, x0, y0 + 10); ptr("pointermove", svg2, x0, y1); ptr("pointerup", svg2, x0, y1);
      const o = L(); ok(o.indexOf("m2") < o.indexOf("m1") && o.indexOf("m3") === o.indexOf("m1") + 1, "Alt-drag moves the request alone");
      click(d.getElementById("undoBtn")); }
    // drag a selected step by its arrow row
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    { const svg2 = d.getElementById("view"), [x0, y0] = toClient(E('(cxOf("backend")+cxOf("stripe"))/2'), E("byId.m2._y")), [, y1] = toClient(0, E("byId.e2._y") + 20);
      ptr("pointerdown", d.querySelector('#bodyG [data-msg="m2"] .hit'), x0, y0); ptr("pointermove", svg2, x0, y0 + 12);
      ok(/Move steps 3–4 here/.test(d.getElementById("ghostG").innerHTML), "dragging a selected arrow starts a move");
      ptr("pointermove", svg2, x0, y1); ptr("pointerup", svg2, x0, y1);
      const o = L(); ok(o.indexOf("m2") > o.indexOf("e2") && o.indexOf("m3") === o.indexOf("m2") + 1, "selected arrow drops at the new position with its response");
      click(d.getElementById("undoBtn")); }
    // unselected arrow rows still pan instead of moving
    { const svg2 = d.getElementById("view"), [x0, y0] = toClient(E('(cxOf("backend")+cxOf("stripe"))/2'), E("byId.m3._y")), vy = E("view.y");
      click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
      ptr("pointerdown", d.querySelector('#bodyG [data-msg="m3"] .hit'), x0, y0); ptr("pointermove", svg2, x0, y0 - 40); ptr("pointerup", svg2, x0, y0 - 40);
      ok(E("FLOW.messages.findIndex(m=>m.id==='m3')") === 4, "dragging an unselected row does not move it"); }
    // endpoints stay mirrored
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    click(d.querySelector('#etool [data-act="flip"]'));
    ok(E("byId.m2.from") === "stripe" && E("byId.m2.to") === "backend" && E("byId.m3.from") === "backend" && E("byId.m3.to") === "stripe", "swap direction flips the response too");
    click(d.getElementById("undoBtn"));
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    { const fr = d.getElementById("f-msg-from"); fr.value = "frontend"; fr.dispatchEvent(new w.Event("change", { bubbles: true })); }
    ok(E("byId.m2.from") === "frontend" && E("byId.m3.to") === "frontend" && E("byId.m3.from") === "stripe", "changing From in the sidebar updates the response");
    click(d.getElementById("undoBtn"));
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    { const h = d.querySelector('#bodyG .handle[data-end="to"]'), svg2 = d.getElementById("view");
      const [hx, hy] = toClient(+h.getAttribute("cx"), +h.getAttribute("cy")), [sx2] = toClient(E('cxOf("scheme")'), 0);
      ptr("pointerdown", h, hx, hy); ptr("pointermove", svg2, hx + 20, hy); ptr("pointermove", svg2, sx2, hy); ptr("pointerup", svg2, sx2, hy); }
    ok(E("byId.m2.to") === "scheme" && E("byId.m3.from") === "scheme" && E("byId.m3.to") === "backend", "dragging the arrow end updates the response");
    click(d.getElementById("undoBtn"));
    click(d.querySelector('#bodyG [data-msg="m3"] .hit'));
    click(d.querySelector('#etool [data-act="flip"]'));
    ok(E("byId.m3.from") === "backend" && E("byId.m2.from") === "stripe", "flipping a response flips its request");
    click(d.getElementById("undoBtn"));
    // a request with two branch responses keeps both mirrored
    click(d.querySelector('#bodyG [data-msg="c5"] .hit'));
    { const fr = d.getElementById("f-msg-from"); fr.value = "backend"; fr.dispatchEvent(new w.Event("change", { bubbles: true })); }
    ok(E("byId.s3.to") === "backend" && E("byId.f3.to") === "backend", "both branch responses follow the request");
    click(d.getElementById("undoBtn"));
    // setting off
    E("FLOW.settings.autoResponse = false");
    { const addY2 = E("LAYOUT.addTop") + 30, [sx3, sy3] = toClient(E('cxOf("frontend")'), addY2), [tx3] = toClient(E('cxOf("backend")'), addY2);
      const n0 = L().length, svg2 = d.getElementById("view");
      ptr("pointerdown", d.querySelector('.lane-hit[data-lane="frontend"]'), sx3, sy3); ptr("pointermove", svg2, sx3 + 30, sy3); ptr("pointermove", svg2, tx3, sy3); ptr("pointerup", svg2, tx3, sy3);
      ok(L().length === n0 + 1 && /no response/.test(d.getElementById("bodyG").innerHTML), "with setting off only the request is added, flagged unpaired");
      d.getElementById("inline").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      click(d.getElementById("undoBtn")); E("FLOW.settings.autoResponse = true"); }
    // reorder: drag step 1 (a UI action, so it moves alone) below step 5
    const m4 = E("byId.m4");
    const [cx1, cy1] = toClient(18, E("byId.u1._y")), [, cy2] = toClient(18, m4._y + 20);
    ptr("pointerdown", d.querySelector('#bodyG .stepc[data-msg="u1"]'), cx1, cy1); ptr("pointermove", svg, cx1, cy1 + 10); ptr("pointermove", svg, cx1, cy2); ptr("pointerup", svg, cx1, cy2);
    ok(E("FLOW.messages.findIndex(m=>m.id==='u1')") > E("FLOW.messages.findIndex(m=>m.id==='m4')"), "drag step number reorders");
    click(d.getElementById("undoBtn"));
    ok(E("FLOW.messages[2].id") === "m1", "undo reorder");
    // reconnect end of m2 (backend → stripe) to scheme
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    const h = d.querySelector('#bodyG .handle[data-end="to"]');
    const [hx, hy] = toClient(+h.getAttribute("cx"), +h.getAttribute("cy")), [sx2] = toClient(E('cxOf("scheme")'), 0);
    ptr("pointerdown", h, hx, hy); ptr("pointermove", svg, hx + 20, hy); ptr("pointermove", svg, sx2, hy); ptr("pointerup", svg, sx2, hy);
    ok(E("byId.m2.to") === "scheme", "drag arrow end reconnects");
    click(d.getElementById("undoBtn"));
    // double-click title → inline
    const tt = () => d.querySelector('#bodyG [data-edit="title:m3"]');
    click(tt()); click(tt());
    ok(!d.getElementById("inline").hidden && d.getElementById("inline").value === "PaymentIntent created", "double-click title opens inline");
    d.getElementById("inline").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    // sidebar fields
    click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
    const ti = d.getElementById("f-msg-title"); ti.value = "Create a PaymentIntent"; ti.dispatchEvent(new w.Event("input", { bubbles: true })); ti.dispatchEvent(new w.Event("change", { bubbles: true }));
    ok(E("byId.m2.title") === "Create a PaymentIntent" && /Create a PaymentIntent/.test(d.getElementById("bodyG").innerHTML), "sidebar title edits diagram");
    const fmt = d.getElementById("f-msg-format"); fmt.value = "json"; fmt.dispatchEvent(new w.Event("change", { bubbles: true }));
    ok(E("byId.m2.format") === "json" && E("byId.m2.body.amount") === 4999, "format conversion form → json");
    const bd = d.getElementById("f-msg-body"); bd.value = "{ bad"; bd.dispatchEvent(new w.Event("input", { bubbles: true }));
    ok(!d.getElementById("bodyErr").hidden, "invalid JSON shows error");
    bd.value = '{"amount": 100}'; bd.dispatchEvent(new w.Event("input", { bubbles: true })); bd.dispatchEvent(new w.Event("change", { bubbles: true }));
    ok(E("byId.m2.body.amount") === 100 && d.getElementById("bodyErr").hidden, "valid JSON applies");
    const br = d.getElementById("f-msg-alt"); br.value = "3ds|failed"; br.dispatchEvent(new w.Event("change", { bubbles: true }));
    ok(E('byId.m2.alt.o') === "failed" && E('state.choice["3ds"]') === "failed", "branch field moves step into branch");
    click(d.getElementById("undoBtn"));
    // participants
    click(d.querySelector('#headG [data-act="add-participant"]'));
    const pid = E("state.focus"), inl2 = d.getElementById("inline");
    ok(pid && !inl2.hidden, "add participant opens inline name");
    inl2.value = "Fraud engine"; inl2.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    ok(E(`pById["${pid}"].name`) === "Fraud engine", "participant renamed");
    const pb = d.querySelector(`#headG [data-p="${pid}"]`);
    const [px] = toClient(E(`cxOf("${pid}")`), 50, false), [px2] = toClient(E('cxOf("frontend")'), 50, false);
    ptr("pointerdown", pb, px, 50); ptr("pointermove", svg, px - 20, 50); ptr("pointermove", svg, px2, 50); ptr("pointerup", svg, px2, 50);
    ok(E("FLOW.participants[1].id") === pid, "drag participant box reorders");
    click(d.querySelector('[data-act="pcolor"][data-v="green"]'));
    ok(E(`pById["${pid}"].color`) === "green", "colour swatch");
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    ok(!E(`pById["${pid}"]`) && !d.getElementById("toastAct").hidden, "Delete key removes participant with undo toast");
    click(d.getElementById("toastAct"));
    ok(!!E(`pById["${pid}"]`), "toast undo restores");
    // overview edits
    { const bk = d.querySelector('[data-act="back"]'); if (bk) click(bk); }
    click(d.querySelector('[data-act="add-decision"]'));
    ok(E("FLOW.decisions.length") === 3, "add decision");
    click(d.querySelector('[data-act="copy-json"]'));
    ok(d.getElementById("importBox").value.includes('"participants"'), "copy JSON falls back to selectable text");
    click(d.querySelector('[data-act="reset"]')); click(d.querySelector('[data-act="reset"]'));
    ok(E("FLOW.participants.length") === 5 && E("FLOW.decisions.length") === 2, "two-step reset");
    ok(w.localStorage.getItem("sequence-demo:flow:v1"), "saved to localStorage");
    // view mode
    click(d.getElementById("modeView"));
    ok(!d.querySelector(".lane-hit") && /Flow overview/.test(d.getElementById("side").textContent), "back to view mode");
    click(d.querySelector('#bodyG [data-act="choose"][data-v="failed"]'));
    ok(E("VIS.filter(isMsg).length") === 28, "choose failed branch in view");
    click(d.querySelector('#headG [data-p="frontend"]'));
    ok(/Receives/.test(d.getElementById("side").textContent), "participant focus view");
    // nested decisions, loop-back, end, flows (view mode)
    const ESC = () => d.getElementById("inline").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const change = el => el.dispatchEvent(new w.Event("change", { bubbles: true }));
    E("state.focus = null; render()");
    click(d.querySelector('#bodyG [data-act="choose"][data-d="3ds"][data-v="authenticated"]'));
    ok(d.querySelectorAll('#bodyG rect.frame.nested').length === 1, "nested decision frame drawn inside the authenticated branch");
    click(d.querySelector('#bodyG [data-act="choose"][data-d="auth"][data-v="soft"]'));
    ok(d.querySelector('#bodyG .goto-h') && /back to step \d+/.test(d.getElementById("bodyG").innerHTML), "soft decline loops back to an earlier step");
    click(d.querySelector('#bodyG [data-msg="sd7"] .hit'));
    ok(/Goes back to step/.test(d.getElementById("side").textContent), "go-back sidebar");
    click(d.querySelector('#side .pairlink'));
    ok(E("state.sel") === "u2", "jump to the target step");
    click(d.querySelector('#bodyG [data-act="choose"][data-d="auth"][data-v="hard"]'));
    ok(d.querySelector('#bodyG [data-msg="hd6"] .end-o'), "hard decline shows an End marker");
    ok(d.querySelectorAll('#bodyG .divider').length === 2, "two flow dividers");
    click(d.querySelector('#bodyG [data-msg="dv2"] .div-band'));
    ok(/Flow 2/.test(d.getElementById("side").textContent) && /Start this flow/.test(d.getElementById("side").textContent), "divider opens a flow summary");
    E("state.sel = null; render()"); click(d.getElementById("nextBtn"));
    ok(E("state.sel") === "u1", "stepping skips the divider");
    ok(/Flows/.test((E("state.sel = null; render()"), d.getElementById("side").textContent)), "overview lists flows");
    // editing the new items
    click(d.getElementById("modeEdit"));
    click(d.querySelector('#bodyG [data-msg="hd3"] .hit'));
    click(d.querySelector('#etool [data-act="add-menu"]'));
    ok(/Add below/.test(d.getElementById("etool").textContent), "toolbar add menu");
    click(d.querySelector('#etool [data-act="add-after"][data-v="end"]'));
    const eid = E("state.sel");
    ok(E(`byId["${eid}"].kind`) === "end" && E(`byId["${eid}"].alt.o`) === "hard" && !d.getElementById("inline").hidden, "add End in the same branch, label opens");
    ESC();
    click(d.querySelector('#etool [data-act="add-menu"]'));
    click(d.querySelector('#etool [data-act="add-after"][data-v="goto"]'));
    const gid = E("state.sel");
    ok(E(`byId["${gid}"].kind`) === "goto" && E(`!!byId[byId["${gid}"].target]`), "add Go back with a default target");
    ESC();
    { const tg = d.getElementById("f-msg-target"); tg.value = "m1"; change(tg); }
    ok(E(`byId["${gid}"].target`) === "m1" && d.querySelector(`#bodyG [data-msg="${gid}"] .goto-h`), "change go-back target redraws the loop");
    click(d.querySelector('#bodyG [data-msg="hd3"] .hit'));
    { const br = d.getElementById("f-msg-alt"); br.value = "__new"; change(br); }
    const nd = E("byId.hd3.alt.d");
    ok(E(`decById("${nd}").parent.d`) === "auth" && d.querySelectorAll('#bodyG rect.frame.nested').length === 2, "+ New decision nests inside the current branch");
    click(d.getElementById("undoBtn"));
    E("state.sel = null; state.focus = null; render()");
    click(d.querySelector('[data-act="del-decision"][data-d="auth"]'));
    ok(E("byId.hd1.alt.d") === "3ds" && E("byId.hd1.alt.o") === "authenticated", "deleting a nested decision moves its steps to the parent branch");
    click(d.getElementById("undoBtn"));
    ok(E("byId.hd1.alt.d") === "auth", "undo restores the nested decision");
    { const ps = d.getElementById("f-dec-parent-auth"); ps.value = ""; change(ps); }
    ok(!E("decById('auth').parent") && E("FLOW.messages.filter(m=>m.alt&&m.alt.d==='auth').length") > 0, "un-nest a decision from its settings");
    click(d.getElementById("undoBtn"));
    click(d.querySelector('#bodyG [data-act="append"][data-v="divider"]'));
    ok(E("byId[state.sel].kind") === "divider" && E("FLOW.messages[FLOW.messages.length-1].id") === E("state.sel"), "+ New flow appends a divider");
    ESC();
    ok(E("(() => { const f = normalizeFlow(JSON.parse(ser())); const dd = f.decisions.find(x => x.id === 'auth'); const g = f.messages.find(x => x.id === 'sd7'); return dd.parent.d === '3ds' && g.target === 'u2'; })()"), "nesting and go-back targets survive save and load");
    click(d.getElementById("modeView"));
    // reload from storage
    const s = w.localStorage.getItem("sequence-demo:flow:v1"); const f = JSON.parse(s);
    ok(E("normalizeFlow(JSON.parse(localStorage.getItem('sequence-demo:flow:v1'))).messages.length") === f.messages.length, "stored flow re-normalizes");
  } catch (e) { errors.push("TEST " + e.stack); }
  catalogTests().catch(e => errors.push("TEST " + e.stack)).finally(() => {
    console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "no runtime errors");
    if (errors.length) process.exitCode = 1;
    console.log(`${passed} passed, ${failed} failed`);
    process.exit();
  });
}, 50);

// The API catalog picker: typeahead search, keyboard and mouse selection, and filling a step.
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
async function catalogTests() {
  const type = (el, v) => { el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); };
  const key = (el, k) => el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true }));
  E("FLOW = normalizeFlow(buildFullExample()); state.sel = null; state.focus = null; state.choice = {}; commit(); render()");
  ok(E("pById.stripe.api") === "stripe", "example links the Stripe participant to the Stripe catalog");
  click(d.getElementById("modeEdit"));
  click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
  const vsel = d.getElementById("api-vendor"), search = d.getElementById("api-search");
  ok(vsel && vsel.value === "stripe" && !search.disabled, "a step sent to Stripe defaults to the Stripe catalog");
  type(search, "account"); await tick(60);
  const opts = [...d.querySelectorAll("#api-list .api-opt")];
  ok(opts.length > 10 && opts.every(li => /account/i.test(li.textContent)), `typing "account" lists matching endpoints as you type (${opts.length})`);
  ok(d.querySelector("#api-list mark") && /match/.test(d.getElementById("api-status").textContent), "matches are highlighted and counted");
  type(search, "create an account"); await tick();
  const first = d.querySelector("#api-list .api-opt");
  ok(first && /\/v1\/accounts\b/.test(first.textContent) && /Create an account/.test(first.textContent), "several words narrow to the right endpoint first");
  key(d.getElementById("api-search"), "ArrowDown"); key(d.getElementById("api-search"), "ArrowUp");
  key(d.getElementById("api-search"), "Enter"); await tick();
  ok(E("byId.m2.method") === "POST" && E("byId.m2.path") === "/v1/accounts" && E("byId.m2.format") === "form" && E("byId.m2.body.some(([k]) => k === 'country')"), "Enter fills method, path and an example form body");
  ok(E("byId.m2.headers.Authorization").startsWith("Bearer sk_test_") && E("byId.m2.api.op") === "PostAccounts", "fills the vendor's headers and records where the step came from");
  ok(E("byId.m3.body.object") === "account" && E("byId.m3.status") === "200 OK" && E("byId.m3.title") === "PaymentIntent created", "the paired response gets Stripe's example object; a custom title is kept");
  ok(/From the/.test(d.getElementById("side").textContent), "the editor shows the endpoint's provenance");
  // mouse selection, another vendor, and a binary response
  click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
  { const vs = d.getElementById("api-vendor"); vs.value = "elevenlabs"; vs.dispatchEvent(new w.Event("change", { bubbles: true })); }
  await tick(60);
  type(d.getElementById("api-search"), "text to speech"); await tick();
  const tts = [...d.querySelectorAll("#api-list .api-opt")].find(li => /\/v1\/text-to-speech\/\{voice_id\}$/.test(li.querySelector(".api-p").textContent.trim()));
  ok(!!tts, "switching vendor searches the ElevenLabs catalog");
  click(tts); await tick();
  ok(E("byId.m2.path").startsWith("/v1/text-to-speech/") && E("byId.m2.format") === "json" && E("typeof byId.m2.body.text") === "string", "click fills a JSON body");
  ok(E("byId.m3.format") === "fields" && /audio/.test(E("byId.m3.headers['Content-Type']")), "an audio response is shown as a binary stream, not JSON");
  click(d.getElementById("undoBtn")); click(d.getElementById("undoBtn"));
  ok(E("byId.m2.path") === "/v1/payment_intents", "undo restores the original step");
  // drawing a new arrow to a participant with a catalog goes straight to the search
  const addY = E("LAYOUT.addTop") + 30, svg = d.getElementById("view");
  const [sx, sy] = toClient(E('cxOf("backend")'), addY), [tx] = toClient(E('cxOf("stripe")'), addY);
  ptr("pointerdown", d.querySelector('.lane-hit[data-lane="backend"]'), sx, sy); ptr("pointermove", svg, sx + 30, sy); ptr("pointermove", svg, tx, sy); ptr("pointerup", svg, tx, sy);
  await tick(40);
  ok(d.activeElement && d.activeElement.id === "api-search" && d.getElementById("inline").hidden, "a new arrow to Stripe focuses the endpoint search");
  type(d.activeElement, "create a refund"); await tick();
  key(d.getElementById("api-search"), "Enter"); await tick();
  const nid = E("state.sel");
  ok(E(`byId["${nid}"].title`) === "Create a refund" && E(`byId["${nid}"].path`) === "/v1/refunds" && E(`pairOf(byId["${nid}"]).body.object`) === "refund", "a new step takes the endpoint's title, and its auto-created response the example refund");
  // a sync request always stays above its response
  E("FLOW = normalizeFlow(buildFullExample()); state.sel = null; state.focus = null; state.choice = {}; commit(); render()");
  const order = () => E("FLOW.messages.map(m => m.id)"), before = order();
  click(d.querySelector('#bodyG [data-msg="m2"] .hit'));
  d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); await tick();
  { const o = order(); ok(o.indexOf("m3") === o.indexOf("m2") + 1 && o.indexOf("m4") === before.indexOf("m2") && o.indexOf("m2") === before.indexOf("m3"), "Move down on a request just above its response moves the whole call down one step"); }
  ok(/stays above its response/.test(d.getElementById("toastMsg").textContent) && !E("pairOrderBroken()"), "and says why");
  click(d.getElementById("undoBtn"));
  click(d.querySelector('#bodyG [data-msg="m3"] .hit'));
  click(d.querySelector('#etool [data-act="move-up"]')); await tick();
  { const o = order(); ok(o.indexOf("m2") === o.indexOf("m3") - 1 && o.indexOf("m3") < before.indexOf("m3") && !E("pairOrderBroken()"), "Move up on a response just below its request moves the call up"); }
  click(d.getElementById("undoBtn"));
  ok(order().join() === before.join(), "undo restores the order");
  { // drag the response alone above its request: refused
    const [x0, y0] = toClient(E("SX"), E("byId.m3._y")), [, y1] = toClient(0, E("byId.m2._top") - 4);
    ptr("pointerdown", d.querySelector('#bodyG .stepc[data-msg="m3"]'), x0, y0); ptr("pointermove", d.getElementById("view"), x0, y0 - 10); ptr("pointermove", d.getElementById("view"), x0, y1); ptr("pointerup", d.getElementById("view"), x0, y1);
    ok(order().join() === before.join() && /can't go above its request/.test(d.getElementById("toastMsg").textContent), "dragging a response above its request is refused and snaps back"); }
  { // Alt-drag the request alone below its response: refused
    const [x0, y0] = toClient(E("SX"), E("byId.m2._y")), [, y1] = toClient(0, E("byId.m3._top") + E("byId.m3._h") + 4);
    const ev = new w.MouseEvent("pointerdown", { bubbles: true, clientX: x0, clientY: y0, button: 0, altKey: true }); Object.defineProperty(ev, "pointerId", { value: 1 });
    d.querySelector('#bodyG .stepc[data-msg="m2"]').dispatchEvent(ev);
    ptr("pointermove", d.getElementById("view"), x0, y0 + 10); ptr("pointermove", d.getElementById("view"), x0, y1); ptr("pointerup", d.getElementById("view"), x0, y1);
    ok(order().join() === before.join() && /stay above its response/.test(d.getElementById("toastMsg").textContent), "Alt-dragging a request below its response is refused"); }
  { // moving a response down, or past other steps, still works normally
    click(d.querySelector('#bodyG [data-msg="m4"] .hit'));
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })); await tick();
    const o = order(); ok(o.indexOf("m4") === before.indexOf("m4") + 1 && !E("pairOrderBroken()"), "ordinary moves are unchanged");
    click(d.getElementById("undoBtn")); }

  // panning stays within the diagram
  {
    const svgv = d.getElementById("view");
    const wheel = (dx, dy) => svgv.dispatchEvent(new w.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: dx, deltaY: dy }));
    // a short diagram: two participants, one call
    E("FLOW = normalizeFlow({ title: 't', participants: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], messages: [{ id: 'q', kind: 'request', from: 'a', to: 'b', title: 'Q' }, { id: 'r', kind: 'response', from: 'b', to: 'a', title: 'R', pair: 'q' }] }); state.mode = 'view'; render(); fit()");
    wheel(0, -400); wheel(0, 400); wheel(0, -900);
    ok(E("view.y") === 0, "a diagram that fits cannot be panned up or down away from the participants");
    const cx = E("view.x"); wheel(-300, 0); wheel(300, 0);
    ok(E("view.x") === cx && Math.abs(E("view.x") - (1000 - E("W") * E("view.s")) / 2) < 0.01, "and stays centred across");
    { const v = E("view"), r = [toClient(0, 0), v.y]; const svgEl = svgv;
      const pd = new w.MouseEvent("pointerdown", { bubbles: true, clientX: 500, clientY: 400, button: 0 }); Object.defineProperty(pd, "pointerId", { value: 1 }); svgEl.dispatchEvent(pd);
      ptr("pointermove", svgEl, 500, 600); ptr("pointerup", svgEl, 500, 600);
      ok(E("view.y") === 0, "dragging does not move it either"); }
    // a long diagram: pans, but never past its ends
    E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; render(); fit()");
    wheel(0, -5000);
    ok(E("view.y") === 0, "a long diagram cannot be pulled down past its first row");
    wheel(0, 100000);
    const bodyH = 700 - E("HEAD_H * view.s"), bottom = E("view.y") + E("H * view.s");
    ok(E("view.y") < 0 && Math.abs(bottom - bodyH) < 0.5, "and scrolls only until its last row reaches the bottom");
    E("state.mode = 'edit'; commit(); render(); fit()");
  }

  // customer screen settings (Edit mode)
  E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; state.mode = 'edit'; state.sel = 'c1'; commit(); render()");
  ok(E("sdkOf(byId.c1)") === "stripe.confirm" && E("sdkOf(byId.e1)") === "stripe.elements" && E("sdkOf(byId.m2)") === null, "the example's frontend Stripe.js steps are marked to run on the customer screen");
  ok(E("decById('3ds').options.find(o => o.id === 'failed').live") === "error.code=payment_intent_authentication_failure" && E("decById('auth').options.find(o => o.id === 'soft').live").includes("insufficient_funds"), "each branch says which live result it follows, and normalizeFlow keeps it");
  { const sel = d.querySelector('#side select[data-f="sdk"]');
    ok(sel && sel.value === "stripe.confirm", "a Stripe step's settings show its Customer screen choice");
    sel.value = ""; sel.dispatchEvent(new w.Event("change", { bubbles: true }));
    ok(E("byId.c1.sdk") === "" && E("sdkOf(byId.c1)") === null, "choosing No sends it through the API instead"); }
  ok(E("followLive({ error: { code: 'card_declined', decline_code: 'lost_card' } }, byId.c1).map(h => h.o.id).join()") === "authenticated,hard" && E("state.choice.auth") === "hard", "a live decline picks the matching branches");
  ok(E("followLive({ status: 'requires_action' }, byId.c1).length") === 0, "a result no rule matches leaves the diagram alone");

  // templates and the other vendors' customer-screen steps
  ok(E("TEMPLATES.every(t => { const f = normalizeFlow(t.data()); return f.participants.length >= 2 && f.messages.every(m => !m.pair || f.messages.some(x => x.id === m.pair)); })"), "every New demo template is a valid flow");
  ok(E("(() => { const f = normalizeFlow(voiceTemplate('openai')); const q = f.messages.find(m => m.id === 'q3'); return q.sdk; })()") === "openai.realtime"
    && E("(() => { const f = normalizeFlow(voiceTemplate('elevenlabs')); return f.messages.find(m => m.id === 'q3').sdk; })()") === "elevenlabs.conversation", "the voice templates mark their call step to run in the browser");
  E("FLOW = normalizeFlow(voiceTemplate('openai')); commit(); render()");
  ok(E("(() => { const m = byId.q3; delete m.sdk; return sdkOf(m); })()") === "openai.realtime", "an older OpenAI POST /v1/realtime/calls step is recognised without the setting");
  ok(/short-lived key/.test(E("SDKS['openai.realtime'].context(byId.q3).error")), "a call without its client secret says which step to send first");

  // the per-API templates
  for (const t of E("TEMPLATES.map(t => t.id)")) {
    E(`FLOW = normalizeFlow(TEMPLATES.find(t => t.id === "${t}").data()); state.choice = {}; commit(); render()`);
    const unpaired = E("FLOW.messages.filter(m => m.kind === 'response' && !m.pair).length"), dangling = E("FLOW.messages.filter(m => m.alt && !decById(m.alt.d)).length");
    const runs = E("FLOW.messages.filter(runnable).map(m => m.id).join()");
    ok(unpaired === 0 && dangling === 0 && (t === "blank" || E("VIS.length") > 3), `template ${t} loads: every response paired, every branch has its decision (runnable: ${runs || "none"})`);
  }
  E("FLOW = normalizeFlow(claudeTemplate()); state.choice = {}; commit(); render()");
  ok(E("['c1','c2'].every(id => runnable(byId[id])) && !runnable(byId.o1)"), "Claude: both Messages calls can be sent; the order lookup is your own system");
  E(`runLive.set("c1", { res: { status: 200, bodyType: "text", body: JSON.stringify({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig1" }, { type: "tool_use", id: "toolu_LIVE_9", name: "get_order_status", input: { order_id: "ord_8812" } }] }) } });
    localStorage.setItem("sequence-demo:keys:v1", JSON.stringify({ anthropic: { key: "sk-ant-test" } }))`);
  { const b = E("JSON.stringify(buildRun(byId.c2))"), r = JSON.parse(b), body = r.req && JSON.parse(r.req.body);
    ok(body && body.messages[1].content.length === 2 && body.messages[1].content[0].signature === "sig1" && body.messages[1].content[1].id === "toolu_LIVE_9", "the assistant turn goes back whole from the live response, thinking block included ({{c1.content}})");
    ok(body && body.messages[2].content[0].tool_use_id === "toolu_LIVE_9", "and the tool result finds the tool call by type ({{c1.content[type=tool_use].id}})");
    ok(r.req && r.req.headers["anthropic-version"] === "2023-06-01" && r.req.headers["x-api-key"] === "sk-ant-test" && r.req.url === "https://api.anthropic.com/v1/messages", "with the version header and your key"); }
  ok(E("followLive({ stop_reason: 'end_turn' }, byId.c1).map(h => h.o.id).join()") === "direct", "an answer without a tool switches to Answers directly");
  E("runLive.clear(); localStorage.removeItem('sequence-demo:keys:v1')");
  // a branch with no steps keeps its frame, so you can switch back
  E("FLOW = normalizeFlow(claudeTemplate()); state.choice = {}; state.mode = 'view'; commit(); render()");
  click(d.querySelector('#bodyG [data-act="choose"][data-d="claude"][data-v="direct"]'));
  ok(E("state.choice.claude") === "direct" && E("LAYOUT.frames.some(f => f.d === 'claude' && f.o === 'direct')"), "choosing a branch with no steps keeps the decision's frame");
  ok(/No steps in this branch/.test(d.getElementById("bodyG").textContent) && !E("VIS.some(m => m.id === 'o1')"), "it says the branch has no steps, and the tool steps are hidden");
  { const back = d.querySelector('#bodyG [data-act="choose"][data-d="claude"][data-v="tool"]');
    ok(!!back, "the switch back to Calls the tool is still there");
    click(back); }
  ok(E("state.choice.claude") === "tool" && E("VIS.some(m => m.id === 'o1')") && !/No steps in this branch/.test(d.getElementById("bodyG").textContent), "and switching back shows the tool steps again");
  E("state.mode = 'edit'; render()");
  E("FLOW = normalizeFlow(alpacaTemplate()); commit(); render(); localStorage.setItem('sequence-demo:keys:v1', JSON.stringify({ alpaca: { keyId: 'PKX', secret: 'S' } }))");
  ok(E("buildRun(byId.a2).req.url") === "https://data.alpaca.markets/v2/stocks/AAPL/quotes/latest" && E("buildRun(byId.a3).req.url") === "https://paper-api.alpaca.markets/v2/orders", "Alpaca: the quote goes to the market-data host, the order to the paper host");
  E("FLOW = normalizeFlow(twilioTemplate()); commit(); render(); localStorage.setItem('sequence-demo:keys:v1', JSON.stringify({ twilio: { sid: 'AC' + 'a'.repeat(32), token: 't' } }))");
  ok(E("buildRun(byId.t1).req.url") === "https://api.twilio.com/2010-04-01/Accounts/AC" + "a".repeat(32) + "/Messages.json" && /Fill in \{ServiceSid\}/.test(E("buildRun(byId.v3).error")), "Twilio: the SMS fills in your Account SID; Verify asks for your service id");
  E("FLOW = normalizeFlow(cybersourceTemplate()); commit(); render()");
  ok(E("FLOW.messages.filter(runnable).length") === 0, "CyberSource is illustrative until signing exists: nothing offers Send");
  ok(E("['u1','q1','s1','s1r','q1r','s2'].map(id => FLOW.messages.findIndex(m => m.id === id)).every((v, i, a) => i === 0 || v > a[i - 1])"), "Unified Checkout: the page asks your server, which gets the capture context, before the payment UI loads");
  ok(E("byId.u2.from") === "customer" && E("byId.u2.to") === "cybersource" && E("byId.s1.path") === "/up/v1/capture-contexts", "the customer's card entry goes into CyberSource's UI, and the capture context is Unified Checkout's");
  E("localStorage.removeItem('sequence-demo:keys:v1')");

  // collapsing sections and flows
  E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; state.sel = null; state.folded.clear(); state.mode = 'view'; commit(); render()");
  { const n3 = E("byId.c1._n"), total = E("VIS_ALL.filter(isMsg).length"), key = E("byId.m1._sec");
    const tog = d.querySelector(`#bodyG [data-act="fold"][data-k="${key}"]`);
    ok(!!tog && tog.getAttribute("aria-expanded") === "true", "each section heading has a collapse toggle");
    click(tog);
    ok(!E("VIS.includes(byId.m2)") && E("VIS_ALL.includes(byId.m2)") && E("LAYOUT.folds.length") === 1, "collapsing a section hides its steps behind one row");
    ok(/\d+ steps hidden · Show/.test(d.getElementById("bodyG").textContent) && E("LAYOUT.secs.some(s => s.label === 'Checkout' && s.folded)"), "the row says how many steps are hidden, under the section's heading");
    ok(E("byId.c1._n") === n3 && E("VIS_ALL.filter(isMsg).length") === total, "step numbers don't change when a section is folded");
    ok(E("currentFlowSteps().includes(byId.m2)"), "Run the flow still includes the folded steps");
    click(d.querySelector(`#bodyG .fold-row[data-k="${key}"]`));
    ok(E("VIS.includes(byId.m2)") && !E("state.folded.size"), "clicking the row shows the section again"); }
  { const key = E("byId.m1._sec");
    click(d.querySelector(`#bodyG [data-act="fold"][data-k="${key}"]`));
    E("state.sel = 'm2'; render()");
    ok(E("VIS.includes(byId.m2)") && !E(`state.folded.has("${key}")`), "selecting a folded step opens its section"); }
  { const before = E("VIS.length");
    click(d.querySelector('#bodyG [data-act="fold"][data-k="flow:dv1"]'));
    ok(E("VIS.filter(m => m._flowKey === 'flow:dv1').length") === 0 && E("VIS.includes(byId.dv2)") && E("VIS.includes(byId.r1)"), "collapsing a flow hides everything up to the next divider, and only that");
    ok(/Show \d+ hidden/.test(d.querySelector('#bodyG [data-msg="dv1"]').textContent) && E("VIS.length") < before, "the divider says what's hidden");
    { const g = d.querySelector('#bodyG .fold-flow'); ok(g && g.querySelector("rect.ff-bg") && g.querySelector("text.ff-t") && !g.querySelector(".sw-bg"), "the flow button has its own styles (not the decision switch's, which only work inside a switch)"); }
    ok(E("state.sel") === null, "a selection inside the collapsed flow is cleared");
    click(d.querySelector('#bodyG [data-act="fold"][data-k="flow:dv1"]'));
    ok(E("VIS.length") === before, "and it expands again"); }
  E("foldAll(true)");
  ok(E("VIS.filter(isMsg).length") === 0 && E("LAYOUT.folds.length") > 5, "Collapse all sections folds every heading");
  E("foldAll(false)");
  ok(E("state.folded.size") === 0 && E("VIS.filter(isMsg).length") > 20, "Expand everything brings them all back");
  E("state.mode = 'edit'; render()");

  // Reset goes back to the demo's own template
  E("FLOW = normalizeFlow({ ...claudeTemplate(), template: 'claude' }); FLOW.title = 'My Claude demo'; FLOW.messages = FLOW.messages.slice(0, 3); state.sel = null; state.focus = null; state.mode = 'edit'; commit(); render()");
  ok(E("FLOW.template") === "claude" && /Reset to template/.test(d.getElementById("side").textContent), "a demo remembers its template, and the button says it resets to it");
  click(d.querySelector('#side [data-act="reset"]')); click(d.querySelector('#side [data-act="reset"]'));
  ok(E("FLOW.title") === "Support assistant with Claude" && E("FLOW.messages.length") === E("claudeTemplate().messages.length") && E("FLOW.template") === "claude", "Reset brings back the Claude template, not the Stripe example");
  E("FLOW = normalizeFlow(alpacaTemplate()); delete FLOW.template; commit(); render()");
  ok(E("resetTemplate().id") === "alpaca", "a demo made before templates were remembered is matched by its title");
  E("FLOW = normalizeFlow({ version: 1, title: 'Something else', participants: [], messages: [] }); commit(); render()");
  ok(E("resetTemplate().id") === "stripe" && /Reset to example/.test(d.getElementById("side").textContent), "anything else still resets to the Stripe example");

  // a generated diagram's sources link to the repo
  E(`FLOW = normalizeFlow({ version: 1, title: "Gen", repo: "https://github.com/acme/shop", ref: "abc123", participants: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    messages: [{ id: "x1", kind: "request", from: "a", to: "b", title: "Call", method: "GET", path: "/x", source: "src/api/x.ts:42-50, lib/y.ts:7" }] }); state.sel = "x1"; state.mode = "view"; commit(); render()`);
  { const links = [...d.querySelectorAll("#side a.src")].map(a => a.getAttribute("href"));
    ok(E("FLOW.repo") === "https://github.com/acme/shop" && links.length === 2 && links[0] === "https://github.com/acme/shop/blob/abc123/src/api/x.ts#L42-L50" && links[1] === "https://github.com/acme/shop/blob/abc123/lib/y.ts#L7", "each source links to its lines in the repo"); }
  E(`FLOW = normalizeFlow({ version: 1, title: "Gen", repo: "javascript:alert(1)", participants: [{ id: "a", name: "A" }, { id: "b", name: "B" }], messages: [{ id: "x1", kind: "request", from: "a", to: "b", title: "Call", source: "a.ts:1" }] }); state.sel = "x1"; render()`);
  ok(!E("FLOW.repo") && !d.querySelector("#side a.src") && d.querySelector("#side code.src"), "a repo that isn't a GitHub, GitLab or Bitbucket URL is dropped, and sources show as plain text");
  E("state.mode = 'edit'; state.sel = null; render()");

  // the diagram the skill generated from this repo imports and draws
  { const gen = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "../skill/examples/sequence-demo.json"), "utf8"));
    w.__gen = gen;
    E("FLOW = normalizeFlow(window.__gen); state.choice = {}; state.sel = null; state.folded.clear(); state.mode = 'view'; commit(); render()");
    ok(E("FLOW.messages.length") === gen.messages.length && E("FLOW.decisions.length") === 3 && E("FLOW.repo") === gen.repo, "the generated diagram imports whole, with its decisions and repo");
    ok(E("VIS.filter(m => m.kind === 'divider').length") === 4 && E("LAYOUT.frames.length") === 3, "it draws four flows and a frame for each decision");
    E("state.sel = 'b7'; render()");
    ok([...d.querySelectorAll("#side a.src")].some(a => /github\.com\/gtfoo\/sequence-demo\/blob\/f5d9aa7[0-9a-f]+\/server\/demos\.mjs#L128-L140/.test(a.href)), "a step's source links to the exact lines at the commit it was generated from"); }
  E("state.mode = 'edit'; state.sel = null; render()");

  // importing a file (signed out: the first diagram replaces this browser's draft)
  {
    const tick2 = () => new Promise(r => setTimeout(r, 30));
    const mk = (title, extra = {}) => ({ version: 1, title, participants: [{ id: "a", name: "A" }, { id: "b", name: "B" }], messages: [{ id: "m1", kind: "request", from: "a", to: "b", title: "Call" }], ...extra });
    w.__one = JSON.stringify(mk("Imported one"));
    w.__bundle = JSON.stringify({ sequence_demo: "bundle", version: 1, demos: [mk("Bundle A"), mk("Bundle B"), { title: "broken" }] });
    E("FLOW = normalizeFlow(buildFullExample()); state.mode = 'edit'; state.sel = null; state.focus = null; state.importOpen = false; commit(); render()");
    ok(E("parseImport('{').error").includes("isn't valid JSON") && E("parseImport(JSON.stringify({ sequence_demo: 'bundle', demos: [] })).error").includes("no diagrams"), "a broken file or an empty bundle is refused with a reason");
    ok(E("parseImport(window.__bundle).flows.length") === 2 && E("parseImport(window.__bundle).bad.length") === 1, "a bundle's readable diagrams are kept and the broken one is reported");
    ok(!!d.querySelector('#side [data-a="import-file"]') && /Paste JSON/.test(d.getElementById("side").textContent), "flow settings offer Import a file next to Paste JSON");
    E("importFile(new File([window.__one], 'one.json', { type: 'application/json' }))"); await tick2();
    ok(E("FLOW.title") === "Imported one" && /Loaded "Imported one"/.test(d.getElementById("toastMsg").textContent), "importing a file signed out loads it into this browser's draft");
    click(d.getElementById("undoBtn"));
    ok(E("FLOW.title") === "Card payment with Stripe", "and Undo puts the previous flow back");
    E("importFile(new File(['hello'], 'notes.txt', { type: 'text/plain' }))"); await tick2();
    ok(/Choose a \.json file/.test(d.getElementById("toastMsg").textContent) && E("FLOW.title") === "Card payment with Stripe", "a non-JSON file is refused");
    // drop a bundle on the page
    const drop = (type, files) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "" } }); d.getElementById("canvas").dispatchEvent(ev); return ev; };
    drop("dragenter", []);
    ok(!d.getElementById("dropHint").hidden && /Drop to import/.test(d.getElementById("dropHint").textContent), "dragging a file over the page shows where to drop it");
    const ev = drop("drop", [new w.File([w.__bundle], "bundle.json", { type: "application/json" })]); await tick2();
    ok(ev.defaultPrevented && d.getElementById("dropHint").hidden, "dropping it is handled by the page, not the browser");
    ok(E("FLOW.title") === "Bundle A" && /Sign in to import all 2 as separate demos/.test(d.getElementById("toastMsg").textContent) && /Skipped 1/.test(d.getElementById("toastMsg").textContent), "a dropped bundle loads its first diagram, says signing in imports them all, and counts the broken one");
    click(d.getElementById("undoBtn"));
    // a pasted bundle goes the same way
    E("state.importOpen = true; renderSide()"); d.getElementById("importBox").value = w.__bundle;
    click(d.querySelector('#side [data-act="import-load"]')); await tick2();
    ok(E("FLOW.title") === "Bundle A", "pasting a bundle imports it like a file");
    click(d.getElementById("undoBtn"));
    E("state.importOpen = false; state.mode = 'edit'; render()");
  }

  // activation bars: an idle caller waits too, and a bar's end can be dragged to keep it active longer
  E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; state.sel = null; state.focus = null; state.folded.clear(); state.mode = 'edit'; commit(); render()");
  ok(E("LAYOUT.bars.some(b => b.caller && b.req === 'm1' && b.p === 'frontend' && b.y1 === byId.m4._y)"), "an idle caller (the frontend, after a click) gets a bar from its request to the response");
  ok(!E("LAYOUT.bars.some(b => b.caller && b.req === 'm2')") && E("LAYOUT.bars.some(b => !b.caller && b.req === 'm1' && b.p === 'backend')"), "a caller already busy handling a request keeps the bar it has");
  { const svg = d.getElementById("view"), grip = d.querySelector('#bodyG .bar-end[data-msg="m2"][data-end="callee"]');
    ok(!!grip, "in Edit mode each bar has a draggable end");
    const [x, y0] = toClient(E('cxOf("stripe")'), E("byId.m3._y")), [, y1] = toClient(0, E("byId.e1._y"));
    ptr("pointerdown", grip, x, y0); ptr("pointermove", svg, x, y0 + 12); ptr("pointermove", svg, x, y1);
    ok(/Active until step \d+ · Render Payment Element/.test(d.getElementById("ghostG").textContent), "dragging it says which step the bar will end at");
    ptr("pointerup", svg, x, y1); }
  ok(E("byId.m2.actTo") === "e1" && E("LAYOUT.bars.find(b => !b.caller && b.req === 'm2').y1") === E("byId.e1._y"), "dropping it keeps Stripe active until that step");
  ok(E("normalizeFlow(JSON.parse(ser())).messages.find(m => m.id === 'm2').actTo") === "e1", "the extension is saved with the flow");
  E("state.sel = 'm2'; render()");
  { const sel = d.querySelector('#side select[data-f="actTo"]'); ok(sel && sel.value === "e1", "the step's settings show it, as Stripe active until");
    sel.value = ""; sel.dispatchEvent(new w.Event("change", { bubbles: true })); }
  ok(!E("byId.m2.actTo") && E("LAYOUT.bars.find(b => !b.caller && b.req === 'm2').y1") === E("byId.m3._y"), "choosing Its response puts the bar back");
  E("state.sel = 'u1'; render()");
  { const sel = d.querySelector('#side select[data-f="actTo"]'); sel.value = "m1"; sel.dispatchEvent(new w.Event("change", { bubbles: true })); }
  ok(E("LAYOUT.bars.some(b => b.req === 'u1' && b.p === 'frontend' && b.y1 === byId.m1._y)"), "an async message can give its receiver a bar until a later step");
  E("state.sel = null; render()");

  // hiding idle participants (View mode): fold the first flow, and the frontend has nothing left in view
  E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; state.sel = null; state.focus = null; state.folded.clear(); state.hideIdle = false; state.mode = 'view'; commit(); render()");
  ok(d.getElementById("idleBtn").hidden, "with everything in view there's nothing idle, so no button");
  click(d.querySelector('#bodyG [data-act="fold"][data-k="flow:dv1"]'));
  { const btn = d.getElementById("idleBtn");
    ok(!btn.hidden && /Hide idle participants \(1\)/.test(btn.textContent) && /Merchant frontend/.test(btn.title), "folding the checkout flow leaves the frontend idle, and offers to hide it");
    const backendX = E('cxOf("backend")'), n = E("FLOW.participants.length");
    click(btn);
    ok(E("COLS.length") === n - 1 && !E("COLS.some(p => p.id === 'frontend')") && E('cxOf("backend")') < backendX, "hiding it removes its column and moves the others over");
    ok(!d.querySelector('#headG [data-p="frontend"]') && btn.getAttribute("aria-pressed") === "true" && /Show all participants/.test(btn.textContent), "its header box is gone, and the button now shows them all again");
    click(d.getElementById("modeEdit"));
    ok(E("COLS.length") === n && d.querySelector('#headG [data-p="frontend"]') && btn.hidden, "Edit mode always shows every participant");
    click(d.getElementById("modeView"));
    ok(E("COLS.length") === n - 1, "and back in View mode the setting still applies");
    click(btn);
    ok(E("COLS.length") === n && !E("state.hideIdle"), "Show all participants brings the column back"); }
  E("state.folded.clear(); state.hideIdle = false; state.mode = 'edit'; render()");

  // start a new section at a step
  E("FLOW = normalizeFlow(buildFullExample()); state.choice = {}; state.mode = 'edit'; commit(); render()");
  { const [x, y] = toClient(E('(cxOf("backend")+cxOf("stripe"))/2'), E("byId.m3._y"));
    const ev = new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
    d.querySelector('#bodyG [data-msg="m3"] .hit').dispatchEvent(ev); }
  { const item = [...d.querySelectorAll("#cmenu .cm-item")].find(b => /Start a new section here/.test(b.textContent));
    ok(!!item, "the step menu offers Start a new section here");
    item.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); }
  ok(E("byId.m3.section") === "New section" && E("byId.m4.section") === "New section" && E("byId.m2.section") === "Checkout" && E("byId.u2.section") === "New section", "it moves this step and the rest of its section into a new one");
  ok(!d.getElementById("inline").hidden && d.getElementById("inline").value === "New section", "and opens the name for typing");
  { const inl = d.getElementById("inline"); inl.value = "Server-side setup"; inl.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); }
  ok(E("byId.m3.section") === "Server-side setup" && E("byId.u2.section") === "Server-side setup" && E("byId.c1.section") === "Confirm and 3D Secure", "typing the name renames the new section only");
  ok(E("LAYOUT.secs.some(s => s.label === 'Server-side setup' && s.first === 'm3')"), "and the diagram shows the new section header at that step");
  click(d.getElementById("undoBtn")); click(d.getElementById("undoBtn"));
  ok(E("byId.m3.section") === "Checkout", "undo puts it back");

  // right-click menu
  const ctx = (el, cx, cy) => { const ev = new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 2 }); el.dispatchEvent(ev); return ev.defaultPrevented; };
  const menu = () => d.getElementById("cmenu");
  const ESC = () => d.getElementById("inline").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const menuItem = re => [...menu().querySelectorAll(".cm-item")].find(b => re.test(b.textContent.trim()));
  E("FLOW = normalizeFlow(buildFullExample()); state.sel = null; state.focus = null; state.choice = {}; commit(); render()");
  { const [x, y] = toClient(E('(cxOf("backend")+cxOf("stripe"))/2'), E("byId.m2._y"));
    ok(ctx(d.querySelector('#bodyG [data-msg="m2"] .hit'), x, y) && !menu().hidden, "right-click a step opens its menu (and suppresses the browser's)");
    ok(E("state.sel") === "m2" && /Step 3/.test(menu().textContent) && menuItem(/^Delete/) && menuItem(/^Swap direction/) && menuItem(/^Add step below/), "the menu selects the step and lists its actions");
    ok(menuItem(/Sync request/).classList.contains("on"), "the current type is ticked");
    click(menuItem(/^Async/)); await tick();
    ok(E("byId.m2.kind") === "async" && menu().hidden, "choosing an item runs it and closes the menu");
    click(d.getElementById("undoBtn")); }
  { const [x, y] = toClient(E('cxOf("scheme")'), 50, false);
    ctx(d.querySelector('#headG [data-p="scheme"] rect'), x, y);
    ok(E("state.focus") === "scheme" && menuItem(/^Delete participant/) && menuItem(/^Move right/).disabled, "right-click a participant: its actions, with impossible ones disabled");
    click(menuItem(/^Add participant to the right/)); await tick();
    const np = E("state.focus");
    ok(E("FLOW.participants.length") === 6 && E("FLOW.participants[5].id") === np && !d.getElementById("inline").hidden, "add a participant next to it, name opens for typing");
    ESC(); click(d.getElementById("undoBtn")); }
  { // blank space between steps 3 (m2) and 4 (m3), between Customer and Merchant frontend
    const yy = (E("byId.m2._top") + E("byId.m2._h") + E("byId.m3._top")) / 2 + 0.5, x0 = E('(cxOf("customer")*0.6+cxOf("frontend")*0.4)');
    const [x, y] = toClient(x0, E("byId.m3._top") + 1);
    ctx(d.getElementById("view"), x, y);
    ok(!menu().hidden && /Add here/.test(menu().textContent) && menuItem(/Customer → Merchant frontend/), "right-click blank space offers to add a step between the nearest lifelines");
    const before = E("FLOW.messages.map(m => m.id).join()");
    click(menuItem(/^Step:/)); await tick();
    const nid = E("state.sel"), ids = E("FLOW.messages.map(m => m.id)");
    ok(E(`byId["${nid}"].from`) === "customer" && E(`byId["${nid}"].to`) === "frontend" && ids.indexOf(nid) === ids.indexOf("m2") + 1, "the step lands where you clicked, with its response");
    ok(E(`pairOf(byId["${nid}"])`) && E(`byId["${nid}"].section`) === "Checkout", "it joins that spot's section and gets its auto-created response");
    ESC(); click(d.getElementById("undoBtn"));
    ok(E("FLOW.messages.map(m => m.id).join()") === before, "undo removes it"); }
  { // blank space just above step 4 (m3): start a new section there
    const [x, y] = toClient(E('cxOf("stripe")'), E("byId.m3._top") + 1);
    ctx(d.getElementById("view"), x, y);
    const it = menuItem(/^Start a new section at step 4$/);
    ok(!!it, "right-click blank space offers Start a new section at the step below");
    click(it); await tick();
    ok(E("byId.m3.section") === "New section" && E("byId.m2.section") === "Checkout" && !d.getElementById("inline").hidden, "it starts the section at that step and opens its name");
    ESC(); click(d.getElementById("undoBtn"));
    ok(E("byId.m3.section") === "Checkout", "undo puts it back"); }
  { const [x, y] = toClient(E('cxOf("stripe")'), E("byId.m3._top") + 1);
    ctx(d.getElementById("view"), x, y);
    click(menuItem(/^End on Stripe/)); await tick();
    const nid = E("state.sel");
    ok(E(`byId["${nid}"].kind`) === "end" && E(`byId["${nid}"].at`) === "stripe", "add an End on the nearest lifeline");
    ESC(); click(d.getElementById("undoBtn")); }
  { const [x, y] = toClient(E('cxOf("frontend")'), 70, false);
    ctx(d.getElementById("hbg"), x, 40);
    ok(menuItem(/^Add participant here/), "right-click the header offers to add a participant there"); 
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    ok(menu().hidden, "Escape closes the menu"); }
  { click(d.querySelector('#bodyG [data-msg="m1"] .hit'));
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
    ok(!menu().hidden && /Step 2/.test(menu().textContent) && d.activeElement && d.activeElement.classList.contains("cm-item"), "Shift+F10 opens the menu on the selection, focus on the first item");
    d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    ok(d.activeElement && d.activeElement.classList.contains("cm-item"), "arrow keys move through the items");
    d.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true }));
    ok(menu().hidden, "clicking elsewhere closes it"); }
  click(d.getElementById("modeView"));
  { const [x, y] = toClient(E('cxOf("stripe")'), E("byId.m3._y"));
    ok(!ctx(d.querySelector('#bodyG [data-msg="m3"] .hit'), x, y) && menu().hidden, "View mode leaves the browser's own right-click menu alone"); }
  click(d.getElementById("modeEdit"));

  // every vendor catalog loads and searches
  for (const [v, q] of [["anthropic", "message"], ["openai", "chat"], ["twilio", "message"], ["alpaca", "order"], ["cybersource", "payment"], ["elevenlabs", "voice"]]) {
    E(`loadVendor("${v}")`); await tick(80);
    ok(E(`CAT.vendors["${v}"] && searchCatalog(CAT.vendors["${v}"], "${q}").length > 0`), `${v} catalog loads and "${q}" finds endpoints`);
  }
}
