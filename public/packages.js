/* Packages: the mailroom. Receive (scan, pick the resident, carrier, photo), pick up (scan or search, confirm, release),
   search with each package's history, residents, reports, settings. Works in the crew app (PIN) and the dashboard. */
"use strict";
const $view = document.getElementById("view");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const SLUG = document.body.getAttribute("data-slug");
const CREW = /^\/c\//.test(location.pathname);
const API = CREW ? "/api/c/" + SLUG + "/packages" : "/api/admin/packages";
let TOKEN = null; try { TOKEN = sessionStorage.getItem("crewToken:" + SLUG); } catch (e) {}
document.getElementById("back").href = CREW ? "./" : "/admin";
document.getElementById("back").textContent = CREW ? "‹ Crew app" : "‹ Dashboard";

let S = { settings: null, carriers: ["UPS","FedEx","USPS","Amazon","DHL","Other"], residents: null };
function oops(msg){ const e = document.getElementById("err"); e.textContent = msg || ""; e.hidden = !msg; if(msg) e.scrollIntoView({ block:"nearest" }); }
function headers(json){ const h = { "x-ch":"1" }; if(json) h["Content-Type"] = "application/json"; if(CREW && TOKEN) h.Authorization = "Bearer " + TOKEN; return h; }
function api(method, path, body){
  return fetch(API + path, { method, headers: headers(!!body), body: body ? JSON.stringify(body) : undefined, credentials:"same-origin" })
    .then(r => r.json().catch(() => ({})).then(j => {
      if (r.status === 401 || j.error === "SESSION_EXPIRED") { signIn(); throw new Error("Please sign in again."); }
      if (!r.ok) { const e = new Error(j.error || "Something went wrong. Try again."); e.data = j; e.status = r.status; throw e; }
      return j;
    }), e => { throw new Error(navigator.onLine === false ? "No internet connection. Try again when you have signal." : (e.message || "Couldn't reach the server.")); });
}
function signIn(){
  $view.innerHTML = `<div class="card"><h2>Please sign in</h2><p class="small muted">${CREW ? "Open the crew app, enter your PIN, then tap Packages." : "Log in to the dashboard, then open Packages."}</p><a class="btn primary" href="${CREW ? "./" : "/login"}">${CREW ? "Open the crew app" : "Log in"}</a></div>`;
  document.getElementById("tabs").innerHTML = "";
}
const when = d => d ? new Date(d).toLocaleString("en-US", { month:"short", day:"numeric", hour:"numeric", minute:"2-digit" }) : "";
const dayOnly = d => d ? new Date(d).toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" }) : "";
const iso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
function statusBadge(p){
  if (p.overdue) return `<span class="badge crit">Overdue · ${p.days} days</span>`;
  const cls = { received:"warn", notified:"good", picked:"neutral", returned:"neutral" }[p.status];
  return `<span class="badge ${cls}">${esc(p.statusLabel)}</span>`;
}
function pkRow(p, opts){
  opts = opts || {};
  return `<div class="pk" data-open="${p.id}" role="button" tabindex="0">
    ${opts.check ? `<input type="checkbox" class="pick" value="${p.id}" ${opts.checked ? "checked" : ""} aria-label="Release ${esc(p.tracking)}" style="width:24px;height:24px;min-height:0">` : `<span class="carrier">${esc(p.carrier)}</span>`}
    <div><div class="t">${esc(p.recipient)}</div><div class="s">${esc(p.address)}${p.lot ? " · lot " + esc(p.lot) : ""}</div>
      <div class="trk">${opts.check ? esc(p.carrier) + " · " : ""}${esc(p.tracking)}</div></div>
    <div style="text-align:right">${statusBadge(p)}<div class="tiny muted" style="margin-top:4px">${p.status === "picked" ? "Picked up " + when(p.pickedAt) : "In " + when(p.receivedAt)}</div></div></div>`;
}
function bindOpen(root){
  root.querySelectorAll("[data-open]").forEach(el => {
    el.onclick = e => { if (e.target.closest("input,button,a")) return; detail(+el.dataset.open); };
    el.onkeydown = e => { if (e.key === "Enter" && e.target === el) detail(+el.dataset.open); };
  });
}
async function loadResidents(force){
  if (!S.residents || force) S.residents = (await api("GET", "/residents")).residents;
  return S.residents;
}
function matchResidents(q){
  q = q.trim().toLowerCase(); if (!q) return [];
  const words = q.split(/\s+/);
  return S.residents.filter(r => { const hay = (r.name + " " + r.address + " " + r.lot).toLowerCase(); return words.every(w => hay.includes(w)); }).slice(0, 25);
}
/** Shrink a photo before it's sent (phones take big ones). */
function shrink(file){
  return new Promise((ok, no) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1600 / Math.max(img.width, img.height)); const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); ok(c.toDataURL("image/jpeg", 0.82)); };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error("That picture couldn't be opened.")); };
    img.src = url;
  });
}

/* ---------- barcode scanner ----------
   The Eyoyo scanner types like a keyboard and presses Enter. Each scan box submits on Enter. If the box isn't focused,
   fast typing that ends in Enter (a scanner, not a person) is caught anyway and sent to the screen's scan box. */
let scanTarget = null, buf = "", last = 0;
document.addEventListener("keydown", e => {
  if (!scanTarget || !document.body.contains(scanTarget)) return;
  const tag = (e.target.tagName || "").toLowerCase();
  if (e.target === scanTarget || tag === "textarea" || (tag === "input" && e.target.type !== "checkbox") || tag === "select") return;
  const now = Date.now();
  if (now - last > 80) buf = "";
  last = now;
  if (e.key === "Enter") { if (buf.length >= 6) { e.preventDefault(); scanTarget.value = buf; scanTarget.dispatchEvent(new CustomEvent("scan")); } buf = ""; return; }
  if (e.key.length === 1) buf += e.key;
});
function scanBox(input, onScan){
  scanTarget = input;
  const go = () => { const v = input.value.trim(); if (v) onScan(v); };
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } });
  input.addEventListener("scan", go);
  setTimeout(() => input.focus(), 50);
}

/* ---------- navigation ---------- */
const TABS = [["home","Home","M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"],["receive","Receive","M12 4v12M6 10l6 6 6-6M4 20h16"],["pickup","Pick up","M12 20V8M6 14l6-6 6 6M4 4h16"],
  ["search","Search","M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5"],["residents","Residents","M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 5.1a3 3 0 0 1 0 5.8"],["reports","Reports","M4 20V10M10 20V4M16 20v-7M22 20H2"]];
function nav(cur){
  const t = document.getElementById("tabs"); t.style.setProperty("--ntabs", TABS.length);
  t.innerHTML = TABS.map(([k, label, d]) => `<a href="#${k}" class="${k === cur ? "on" : ""}" ${k === cur ? 'aria-current="page"' : ""}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>${label}</a>`).join("");
}
document.querySelector("[data-go=settings]").onclick = () => { location.hash = "settings"; };
function route(){
  oops(""); scanTarget = null;
  const [k, arg] = (location.hash.slice(1) || "home").split("=");
  nav(k);
  ({ home: Home, receive: Receive, pickup: Pickup, search: () => Search(arg), residents: Residents, reports: Reports, settings: Settings }[k] || Home)();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

/* ---------- home ---------- */
async function Home(){
  $view.innerHTML = `<p class="muted">Loading…</p>`;
  try{
    const d = await api("GET", "?status=waiting"); S.settings = d.settings; place();
    const c = d.counts;
    $view.innerHTML = `<h1>Mailroom</h1><p class="muted small">${esc(cap(d.settings.place))}${d.settings.hours ? " · open " + esc(d.settings.hours) : ""}</p>
      ${d.emailOn ? "" : `<div class="warn-box small"><b>Emails aren't going out from this server yet.</b> Packages are saved and marked, but residents won't get the email until the mail settings (SMTP_URL) are set in Render.</div>`}
      <div class="bigbtns"><a class="btn primary" href="#receive" style="display:grid;place-items:center;text-decoration:none">⬇ Receive</a><a class="btn" href="#pickup" style="display:grid;place-items:center;text-decoration:none">⬆ Pick up</a></div>
      <div class="tiles4">
        <button class="tile" data-f="waiting"><div class="big num">${c.waiting}</div><div class="lbl">Waiting for pickup</div></button>
        <button class="tile" data-f="today"><div class="big num">${c.receivedToday}</div><div class="lbl">Received today</div></button>
        <button class="tile" data-f="picked"><div class="big num">${c.pickedToday}</div><div class="lbl">Picked up today</div></button>
        <button class="tile ${c.overdue ? "crit" : ""}" data-f="overdue"><div class="big num">${c.overdue}</div><div class="lbl">Overdue (${d.settings.overdueDays}+ days)</div></button>
      </div>
      <div class="card"><div class="row between" style="margin-bottom:6px"><h2 style="margin:0">Waiting for pickup</h2><a class="small" href="#search">Search all</a></div>
        ${d.packages.length ? d.packages.slice(0, 40).map(p => pkRow(p)).join("") : `<p class="muted small" style="margin:0">Nothing waiting. ✓</p>`}
        ${d.packages.length > 40 ? `<p class="small" style="margin:10px 0 0"><a href="#search">See all ${d.packages.length}</a></p>` : ""}</div>`;
    $view.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { location.hash = "search=" + b.dataset.f; });
    bindOpen($view);
  }catch(e){ $view.innerHTML = ""; oops(e.message); }
}
const cap = s => String(s || "").replace(/^./, c => c.toUpperCase());
function place(){ if (S.settings) document.getElementById("place").textContent = cap(S.settings.place) + (S.settings.hours ? " · " + S.settings.hours : ""); }

/* ---------- receive ---------- */
let R = null;   // the package being received
async function Receive(keep){
  const prev = keep && R ? { res: R.res, manual: R.manual } : {};
  R = { tracking: "", carrier: "", res: prev.res || null, manual: prev.manual || null, photo: null, dupOk: false };
  $view.innerHTML = `<h1>Receive a package</h1>
    <div id="rc-done"></div>
    <div class="card">
      <div class="field"><label for="rc-scan">1 · Scan the shipping label</label>
        <div class="scan"><input id="rc-scan" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Scan, or type the tracking number" enterkeyhint="go"><button class="btn" id="rc-scan-go" type="button">Enter</button></div>
        <div class="scanhint"><span class="dot"></span>Ready for the scanner. It types the number and presses Enter.</div>
        <div id="rc-trk"></div></div>
      <div class="field"><label for="rc-who">2 · Recipient <span class="muted" style="font-weight:400">name, address or lot</span></label>
        <div id="rc-picked"></div>
        <input id="rc-who" autocomplete="off" placeholder="Start typing: Smith, 141 Deer, lot 52…">
        <div id="rc-list"></div>
        <button class="btn small" id="rc-manual" type="button" style="margin-top:8px">Not in the list? Type it in</button>
        <div id="rc-man" hidden class="grid2" style="margin-top:10px">
          <div><label for="rc-mname">Recipient's name</label><input id="rc-mname" maxlength="120"></div>
          <div><label for="rc-maddr">Property address or lot</label><input id="rc-maddr" maxlength="200"></div>
        </div></div>
      <div class="field"><label>3 · Carrier</label><div class="chips" id="rc-car">${S.carriers.map(c => `<button type="button" class="chip" data-c="${c}" aria-pressed="false">${c}</button>`).join("")}</div></div>
      <div class="field"><label for="rc-photo">4 · Photo of the package <span class="muted" style="font-weight:400">optional</span></label>
        <input type="file" id="rc-photo" accept="image/*" capture="environment"><div id="rc-prev"></div></div>
      <div class="field"><label for="rc-notes">Notes <span class="muted" style="font-weight:400">optional: large box, keep cold, signed for…</span></label><input id="rc-notes" maxlength="500"></div>
      <label class="check field"><input type="checkbox" id="rc-notify" ${!S.settings || S.settings.notify ? "checked" : ""}> Email the resident that it's here</label>
      <button class="btn primary block" id="rc-save" type="button" style="min-height:56px;font-size:18px">Save package</button>
    </div>`;
  if (!S.settings) api("GET", "/settings").then(s => { S.settings = s; place(); }).catch(() => {});
  const box = document.getElementById("rc-scan");
  scanBox(box, v => check(v));
  document.getElementById("rc-scan-go").onclick = () => box.value.trim() && check(box.value.trim());
  document.querySelectorAll("#rc-car .chip").forEach(b => b.onclick = () => setCarrier(b.dataset.c));
  const who = document.getElementById("rc-who"), list = document.getElementById("rc-list");
  loadResidents().catch(e => oops(e.message));
  who.oninput = () => {
    if (!S.residents) return;
    const m = matchResidents(who.value);
    list.innerHTML = m.length ? `<div class="res-list">${m.map(r => `<button type="button" data-r="${r.id}"><b>${esc(r.name || "(no name)")}</b><div class="sub">${esc(r.address)}${r.lot ? " · lot " + esc(r.lot) : ""}${r.email && !r.noNotices ? "" : " · no email"}</div></button>`).join("")}</div>`
      : who.value.trim().length > 1 ? `<p class="small muted" style="margin:6px 0 0">No one matches. Check the spelling, or type them in.</p>` : "";
    list.querySelectorAll("[data-r]").forEach(b => b.onclick = () => pickRes(S.residents.find(r => r.id === +b.dataset.r)));
  };
  who.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); const f = list.querySelector("[data-r]"); if (f) f.click(); } };
  document.getElementById("rc-manual").onclick = () => { R.res = null; R.manual = {}; showPicked(); document.getElementById("rc-man").hidden = false; document.getElementById("rc-mname").focus(); };
  document.getElementById("rc-photo").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { R.photo = await shrink(f); document.getElementById("rc-prev").innerHTML = `<img class="photo-prev" src="${R.photo}" alt="Package photo">`; } catch (x) { oops(x.message); }
  };
  document.getElementById("rc-save").onclick = save;
  if (R.res) showPicked();
  if (R.manual && R.manual.name) { document.getElementById("rc-man").hidden = false; document.getElementById("rc-mname").value = R.manual.name; document.getElementById("rc-maddr").value = R.manual.addr || ""; }
}
function setCarrier(c){ R.carrier = c; document.querySelectorAll("#rc-car .chip").forEach(b => b.setAttribute("aria-pressed", b.dataset.c === c)); }
function pickRes(r){
  R.res = r; R.manual = null; document.getElementById("rc-man").hidden = true;
  document.getElementById("rc-who").value = ""; document.getElementById("rc-list").innerHTML = ""; showPicked();
}
function showPicked(){
  const el = document.getElementById("rc-picked"), who = document.getElementById("rc-who"), man = document.getElementById("rc-manual");
  if (R.res) {
    el.innerHTML = `<div class="picked"><div><b>${esc(R.res.name)}</b><div class="small">${esc(R.res.address)}${R.res.lot ? " · lot " + esc(R.res.lot) : ""}</div>
      <div class="tiny ${R.res.email && !R.res.noNotices ? "muted" : ""}" style="${R.res.email && !R.res.noNotices ? "" : "color:var(--warn-text)"}">${R.res.noNotices ? "Asked not to get package emails" : R.res.email ? "Will be emailed" : "No email on file: they won't be notified"}</div></div>
      <button class="btn small" type="button" id="rc-change">Change</button></div>`;
    who.hidden = true; man.hidden = true;
    document.getElementById("rc-change").onclick = () => { R.res = null; el.innerHTML = ""; who.hidden = false; man.hidden = false; who.focus(); };
  } else { el.innerHTML = ""; who.hidden = !!R.manual; man.hidden = !!R.manual; }
}
async function check(v){
  const out = document.getElementById("rc-trk");
  try {
    const d = await api("GET", "/check?code=" + encodeURIComponent(v));
    if (d.tracking.length < 4) { out.innerHTML = `<p class="small" style="color:var(--crit-text);margin:6px 0 0">That's too short for a tracking number. Scan again.</p>`; return; }
    R.tracking = d.tracking; R.dupOk = false;
    document.getElementById("rc-scan").value = d.tracking;
    if (d.carrier) setCarrier(d.carrier);
    out.innerHTML = d.duplicate ? `<div class="warn-box small"><b>Already scanned.</b> This tracking number came in ${when(d.duplicate.receivedAt)} for ${esc(d.duplicate.recipient)} (${esc(d.duplicate.statusLabel)}).
        <div class="row wrap" style="margin-top:8px"><button class="btn small" type="button" id="rc-dupopen">Open it</button><button class="btn small" type="button" id="rc-dupok">It's a second box: receive anyway</button></div></div>`
      : `<p class="small" style="margin:6px 0 0;color:var(--good-text)">✓ ${esc(d.tracking)}${d.carrier ? " · looks like " + esc(d.carrier) : ""}</p>`;
    if (d.duplicate) {
      document.getElementById("rc-dupopen").onclick = () => detail(d.duplicate.id);
      document.getElementById("rc-dupok").onclick = () => { R.dupOk = true; out.innerHTML = `<p class="small" style="margin:6px 0 0">Will be received again: ${esc(d.tracking)}</p>`; };
    }
    if (!R.res && !R.manual) document.getElementById("rc-who").focus();
  } catch (e) { oops(e.message); }
}
async function save(){
  oops("");
  const box = document.getElementById("rc-scan");
  if (!R.tracking && box.value.trim()) await check(box.value.trim());
  if (!R.tracking) return oops("Scan the shipping label first (or type the tracking number and press Enter).");
  const manual = !document.getElementById("rc-man").hidden;
  const body = { tracking: R.tracking, carrier: R.carrier, notes: document.getElementById("rc-notes").value, photo: R.photo,
    notify: document.getElementById("rc-notify").checked, allowDuplicate: R.dupOk };
  if (R.res) body.memberId = R.res.id;
  else if (manual) { body.recipient = document.getElementById("rc-mname").value; body.address = document.getElementById("rc-maddr").value; R.manual = { name: body.recipient, addr: body.address }; }
  else return oops("Pick the recipient: type their name, address or lot and tap them in the list.");
  if (!R.carrier) return oops("Pick the carrier.");
  const btn = document.getElementById("rc-save"); btn.disabled = true; btn.textContent = "Saving…";
  try {
    const d = await api("POST", "", body);
    const n = d.notice, p = d.package;
    const msg = `<div class="ok-box"><b>✓ Saved: ${esc(p.carrier)} for ${esc(p.recipient)}</b><div class="small">${esc(p.tracking)}</div>
      <div class="small">${n ? (n.sent ? "Emailed " + esc(n.to.join(", ")) : "Not emailed: " + esc(n.why || "the email couldn't be sent")) : "No email sent."}</div>
      <div class="row wrap" style="margin-top:8px"><button class="btn small" id="rc-same" type="button">Another for ${esc(p.recipient.split(" ")[0])}</button></div></div>`;
    Receive(false);
    document.getElementById("rc-done").innerHTML = msg;
    const keep = body.memberId ? S.residents.find(r => r.id === body.memberId) : null;
    document.getElementById("rc-same").onclick = () => { Receive(false); R.res = keep; if (!keep) { R.manual = { name: p.recipient, addr: p.address || p.lot }; document.getElementById("rc-man").hidden = false; document.getElementById("rc-mname").value = p.recipient; document.getElementById("rc-maddr").value = p.address || p.lot; document.getElementById("rc-who").hidden = true; document.getElementById("rc-manual").hidden = true; } else showPicked(); };
  } catch (e) {
    btn.disabled = false; btn.textContent = "Save package";
    if (e.status === 409) { R.dupOk = false; oops(e.message + " Tap “receive anyway” if it's a second box."); await check(R.tracking); }
    else oops(e.message);
  }
}

/* ---------- pick up ---------- */
async function Pickup(){
  $view.innerHTML = `<h1>Pick up</h1>
    <div class="card">
      <label for="pu-scan">Scan the package, or search by name, address, lot or tracking number</label>
      <div class="scan"><input id="pu-scan" autocomplete="off" spellcheck="false" placeholder="Scan or search" enterkeyhint="search"><button class="btn" id="pu-go" type="button">Find</button></div>
      <div class="scanhint"><span class="dot"></span>Ready for the scanner.</div>
    </div>
    <div id="pu-out"></div>`;
  const box = document.getElementById("pu-scan");
  scanBox(box, find);
  document.getElementById("pu-go").onclick = () => box.value.trim() && find(box.value.trim());
}
async function find(v){
  const out = document.getElementById("pu-out");
  out.innerHTML = `<p class="muted small">Looking…</p>`;
  try {
    // a scan (one long code) finds by tracking number; anything else searches names, addresses and lots too
    let list = [];
    if (/^[A-Za-z0-9-]{8,}$/.test(v) && /\d{4}/.test(v)) list = (await api("GET", "/lookup?code=" + encodeURIComponent(v))).packages;
    if (!list.length) list = (await api("GET", "?status=all&q=" + encodeURIComponent(v))).packages;
    const waiting = list.filter(p => p.waiting), gone = list.filter(p => !p.waiting);
    if (!list.length) { out.innerHTML = `<div class="card"><p style="margin:0">Nothing found for “${esc(v)}”. Check the spelling, or scan again.</p></div>`; return; }
    // the resident's other packages waiting, so they can take them all at once
    let more = [];
    if (waiting.length && waiting.every(p => p.memberId && p.memberId === waiting[0].memberId)) {
      more = (await api("GET", "?status=waiting&memberId=" + waiting[0].memberId)).packages.filter(p => !waiting.some(w => w.id === p.id));
    }
    const all = waiting.concat(more);
    out.innerHTML = `${all.length ? `<div class="card"><h2>Waiting (${all.length})</h2><p class="small muted" style="margin-top:-4px">Tick the ones being picked up.</p>
        ${all.map(p => pkRow(p, { check: true, checked: waiting.some(w => w.id === p.id) })).join("")}
        <button class="btn primary block" id="pu-next" type="button" style="margin-top:12px;min-height:54px">Release…</button></div>` : ""}
      ${gone.length ? `<div class="card"><h2>Already picked up or returned</h2>${gone.map(p => pkRow(p)).join("")}</div>` : ""}`;
    bindOpen(out);
    const btn = document.getElementById("pu-next");
    if (btn) btn.onclick = () => { const ids = [...out.querySelectorAll(".pick:checked")].map(c => +c.value); if (!ids.length) return oops("Tick at least one package."); confirmRelease(all.filter(p => ids.includes(p.id))); };
  } catch (e) { out.innerHTML = ""; oops(e.message); }
}
function confirmRelease(list){
  scanTarget = null;
  const out = document.getElementById("pu-out") || $view;
  out.innerHTML = `<div class="confirm"><h2>Release ${list.length} package${list.length === 1 ? "" : "s"}?</h2>
    ${list.map(p => pkRow(p)).join("")}
    <div class="field" style="margin-top:14px"><label for="pu-by">Picked up by</label><input id="pu-by" maxlength="120" value="${esc(list[0].recipient)}" autocomplete="off">
      <div class="tiny muted">The person taking it. Change it if someone else is picking up for them.</div></div>
    <div class="field"><label for="pu-note">Note <span class="muted" style="font-weight:400">optional</span></label><input id="pu-note" maxlength="200" placeholder="e.g. showed ID, picked up for a neighbor"></div>
    <div class="row wrap"><button class="btn primary" id="pu-yes" type="button" style="min-height:54px;flex:1">Yes, release ${list.length === 1 ? "it" : "them"}</button><button class="btn" id="pu-no" type="button" style="min-height:54px">Cancel</button></div></div>`;
  document.getElementById("pu-by").select();
  document.getElementById("pu-no").onclick = Pickup;
  document.getElementById("pu-yes").onclick = async () => {
    const by = document.getElementById("pu-by").value.trim(), note = document.getElementById("pu-note").value;
    if (by.length < 2) return oops("Type the name of the person picking it up.");
    const b = document.getElementById("pu-yes"); b.disabled = true; b.textContent = "Releasing…";
    const done = [], fail = [];
    for (const p of list) { try { done.push(await api("POST", "/" + p.id + "/pickup", { pickedUpBy: by, note })); } catch (e) { fail.push(p.tracking + ": " + e.message); } }
    await Pickup();
    document.getElementById("pu-out").innerHTML = `<div class="ok-box"><b>✓ Released ${done.length} package${done.length === 1 ? "" : "s"} to ${esc(by)}.</b>
      ${done.length ? `<div class="small">${when(done[0].pickedAt)} · released by ${esc(done[0].releasedBy)}</div>` : ""}</div>${fail.length ? `<div class="warn-box small">${fail.map(esc).join("<br>")}</div>` : ""}`;
  };
}

/* ---------- search ---------- */
async function Search(filter){
  const f = filter === "today" ? { status:"all", today:true } : { status: filter || "waiting" };
  $view.innerHTML = `<h1>Packages</h1>
    <div class="card"><div class="scan"><input id="se-q" type="search" placeholder="Name, address, lot, or part of a tracking number" autocomplete="off"><button class="btn" id="se-go" type="button">Search</button></div>
      <div class="chips" id="se-st" style="margin-top:10px">${[["waiting","Waiting"],["overdue","Overdue"],["received","Received"],["notified","Notification sent"],["picked","Picked up"],["returned","Returned"],["all","All"]].map(([k, l]) => `<button type="button" class="chip" data-s="${k}" aria-pressed="${k === f.status}">${l}</button>`).join("")}</div></div>
    <div class="card" id="se-out"><p class="muted small">Loading…</p></div>`;
  const q = document.getElementById("se-q");
  let st = f.status;
  const run = async () => {
    const out = document.getElementById("se-out");
    try {
      let d = await api("GET", `?status=${st}&q=${encodeURIComponent(q.value.trim())}`);
      let list = d.packages;
      if (f.today && !q.value.trim()) { const t = iso(new Date()); list = list.filter(p => iso(new Date(p.receivedAt)) === t); }
      out.innerHTML = list.length ? `<p class="small muted" style="margin:0 0 4px">${list.length}${list.length === 300 ? "+" : ""} package${list.length === 1 ? "" : "s"}${f.today && !q.value.trim() ? " received today" : ""}</p>` + list.map(p => pkRow(p)).join("") : `<p class="muted small" style="margin:0">No packages match.</p>`;
      bindOpen(out);
    } catch (e) { out.innerHTML = ""; oops(e.message); }
  };
  scanBox(q, run);
  document.getElementById("se-go").onclick = run;
  document.querySelectorAll("#se-st .chip").forEach(b => b.onclick = () => { st = b.dataset.s; f.today = false; document.querySelectorAll("#se-st .chip").forEach(c => c.setAttribute("aria-pressed", c === b)); run(); });
  run();
}

/* ---------- one package: details, history, actions ---------- */
async function detail(id){
  scanTarget = null;
  $view.innerHTML = `<p class="muted">Loading…</p>`;
  let p;
  try { p = await api("GET", "/" + id); } catch (e) { $view.innerHTML = ""; return oops(e.message); }
  const back = `<button class="btn small" type="button" id="dt-back">‹ Back</button>`;
  $view.innerHTML = `<div class="row between" style="margin-bottom:10px">${back}${statusBadge(p)}</div>
    <div class="card"><h1 style="font-size:22px">${esc(p.recipient)}</h1>
      <p class="muted" style="margin:0">${esc(p.address)}${p.lot ? " · lot " + esc(p.lot) : ""}</p>
      <table style="margin-top:12px"><tbody>
        <tr><td class="muted">Carrier</td><td><b>${esc(p.carrier)}</b></td></tr>
        <tr><td class="muted">Tracking</td><td class="num" style="word-break:break-all">${esc(p.tracking)}</td></tr>
        <tr><td class="muted">Received</td><td>${when(p.receivedAt)} by ${esc(p.receivedBy)}</td></tr>
        <tr><td class="muted">Emailed</td><td>${p.notifiedAt ? when(p.notifiedAt) + (p.notifyCount > 1 ? ` (${p.notifyCount} times)` : "") : `<span style="color:var(--warn-text)">${esc(p.notifyError || "Not yet")}</span>`}</td></tr>
        ${p.pickedAt ? `<tr><td class="muted">Picked up</td><td>${when(p.pickedAt)} by <b>${esc(p.pickedUpBy)}</b>, released by ${esc(p.releasedBy)}</td></tr>` : ""}
        ${p.returnedAt ? `<tr><td class="muted">Returned</td><td>${when(p.returnedAt)} by ${esc(p.releasedBy)}</td></tr>` : ""}
        ${p.notes ? `<tr><td class="muted">Notes</td><td>${esc(p.notes)}</td></tr>` : ""}
      </tbody></table>
      ${p.photo ? `<img class="photo-prev" id="dt-photo" alt="Package photo" style="max-width:100%;max-height:320px">` : ""}
    </div>
    ${p.waiting ? `<div class="card"><h2>Actions</h2><div class="row wrap">
        <button class="btn primary" id="dt-release" type="button">Release…</button>
        <button class="btn" id="dt-notify" type="button">${p.notifiedAt ? "Resend email" : "Send email"}</button>
        <button class="btn" id="dt-edit" type="button">Edit</button>
        <button class="btn danger" id="dt-return" type="button">Returned to carrier…</button></div>
        <div id="dt-act" style="margin-top:12px"></div></div>`
      : `<div class="card"><button class="btn" id="dt-undo" type="button">Undo “${esc(p.statusLabel)}” (put it back to waiting)</button></div>`}
    <div class="card"><h2>History</h2><ul class="hist">${p.history.map(h => `<li><div><b>${esc(h.action)}</b> · ${esc(h.who)}</div><div class="small">${esc(h.detail)}</div><div class="when">${new Date(h.at).toLocaleString("en-US", { month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit", second:"2-digit" })}</div></li>`).join("")}</ul></div>`;
  document.getElementById("dt-back").onclick = () => { history.length > 1 ? route() : (location.hash = "search"); };
  if (p.photo) photoInto(document.getElementById("dt-photo"), p.id);
  const act = document.getElementById("dt-act");
  const go = async (fn, ok) => { oops(""); try { await fn(); detail(id); if (ok) setTimeout(() => { const c = document.querySelector(".card"); if (c) c.insertAdjacentHTML("beforebegin", `<div class="ok-box">${ok}</div>`); }, 300); } catch (e) { oops(e.message); } };
  if (p.waiting) {
    document.getElementById("dt-release").onclick = () => { $view.innerHTML = `<div id="pu-out"></div>`; confirmRelease([p]); };
    document.getElementById("dt-notify").onclick = () => {
      act.innerHTML = `<div class="grid2"><div><label for="dt-email">Send to <span class="muted" style="font-weight:400">leave blank for the email on file</span></label><input id="dt-email" type="email" placeholder="name@example.com"></div>
        <div style="align-self:end"><button class="btn primary" id="dt-send" type="button">Send</button></div></div>`;
      document.getElementById("dt-send").onclick = () => go(async () => { const r = await api("POST", "/" + id + "/notify", { email: document.getElementById("dt-email").value.trim() || undefined }); }, "✓ Email sent.");
    };
    document.getElementById("dt-edit").onclick = async () => {
      await loadResidents().catch(() => {});
      act.innerHTML = `<div class="field"><label for="ed-who">Resident <span class="muted" style="font-weight:400">search to change who it's for</span></label><input id="ed-who" placeholder="Name, address or lot"><div id="ed-list"></div></div>
        <div class="grid2"><div class="field"><label for="ed-name">Recipient's name</label><input id="ed-name" value="${esc(p.recipient)}"></div><div class="field"><label for="ed-addr">Property address</label><input id="ed-addr" value="${esc(p.address)}"></div>
          <div class="field"><label for="ed-lot">Lot</label><input id="ed-lot" value="${esc(p.lot)}"></div><div class="field"><label for="ed-car">Carrier</label><select id="ed-car">${S.carriers.map(c => `<option ${c === p.carrier ? "selected" : ""}>${c}</option>`).join("")}</select></div></div>
        <div class="field"><label for="ed-trk">Tracking number</label><input id="ed-trk" value="${esc(p.tracking)}" class="num"></div>
        <div class="field"><label for="ed-notes">Notes</label><input id="ed-notes" value="${esc(p.notes)}"></div>
        <button class="btn primary" id="ed-save" type="button">Save changes</button>`;
      let memberId;
      const w = document.getElementById("ed-who"), l = document.getElementById("ed-list");
      w.oninput = () => { const m = S.residents ? matchResidents(w.value) : []; l.innerHTML = m.length ? `<div class="res-list">${m.map(r => `<button type="button" data-r="${r.id}"><b>${esc(r.name)}</b><div class="sub">${esc(r.address)}</div></button>`).join("")}</div>` : "";
        l.querySelectorAll("[data-r]").forEach(b => b.onclick = () => { const r = S.residents.find(x => x.id === +b.dataset.r); memberId = r.id; document.getElementById("ed-name").value = r.name; document.getElementById("ed-addr").value = r.address; document.getElementById("ed-lot").value = r.lot; l.innerHTML = ""; w.value = r.name; }); };
      document.getElementById("ed-save").onclick = () => go(() => api("PUT", "/" + id, { memberId, recipient: document.getElementById("ed-name").value, address: document.getElementById("ed-addr").value, lot: document.getElementById("ed-lot").value,
        carrier: document.getElementById("ed-car").value, tracking: document.getElementById("ed-trk").value, notes: document.getElementById("ed-notes").value }), "✓ Saved.");
    };
    document.getElementById("dt-return").onclick = () => {
      act.innerHTML = `<div class="field"><label for="rt-why">Why? <span class="muted" style="font-weight:400">optional</span></label><input id="rt-why" placeholder="Refused, wrong address, never picked up…"></div>
        <button class="btn danger" id="rt-yes" type="button">Yes, mark it returned</button>`;
      document.getElementById("rt-yes").onclick = () => go(() => api("POST", "/" + id + "/return", { reason: document.getElementById("rt-why").value }));
    };
  } else {
    document.getElementById("dt-undo").onclick = () => go(() => api("POST", "/" + id + "/undo"));
  }
}
function photoInto(img, id){
  fetch(API + "/" + id + "/photo", { headers: headers(false), credentials:"same-origin" }).then(r => r.ok ? r.blob() : null).then(b => { if (b) img.src = URL.createObjectURL(b); });
}

/* ---------- residents ---------- */
async function Residents(){
  $view.innerHTML = `<h1>Residents</h1><p class="muted small">From the Members list. Emails and addresses are changed on the Members page${CREW ? " (ask the boss)" : ""}.</p>
    <div class="card"><input id="rs-q" type="search" placeholder="Name, address or lot" autocomplete="off"><div id="rs-out" style="margin-top:8px"><p class="muted small">Loading…</p></div></div>`;
  try { await loadResidents(true); } catch (e) { return oops(e.message); }
  const q = document.getElementById("rs-q"), out = document.getElementById("rs-out");
  const draw = () => {
    const list = q.value.trim() ? matchResidents(q.value) : S.residents.slice(0, 50);
    const noEmail = S.residents.filter(r => !r.email).length;
    out.innerHTML = `<p class="tiny muted">${S.residents.length} residents · ${noEmail} without an email${q.value.trim() ? "" : " · showing the first 50: search to find anyone"}</p>` + list.map(r => `<div class="pk" style="cursor:default"><span class="carrier" style="min-width:34px">${r.email && !r.noNotices ? "✉" : "—"}</span>
      <div><div class="t">${esc(r.name || "(no name)")}</div><div class="s">${esc(r.address)}${r.lot ? " · lot " + esc(r.lot) : ""} · ${r.noNotices ? "asked for no package emails" : r.email ? "gets package emails" : "no email on file"}</div></div>
      <div class="row" style="gap:6px"><button class="btn small" type="button" data-hist="${r.id}">Packages</button>${!CREW && r.email ? `<button class="btn small" type="button" data-opt="${r.id}" data-on="${r.noNotices ? 1 : 0}">${r.noNotices ? "Email them" : "No emails"}</button>` : ""}</div></div>`).join("");
    out.querySelectorAll("[data-hist]").forEach(b => b.onclick = () => history_(+b.dataset.hist));
    out.querySelectorAll("[data-opt]").forEach(b => b.onclick = async () => { try { S.residents = (await fetch("/api/admin/packages/residents/" + b.dataset.opt + "/notices", { method:"POST", headers: headers(true), body: JSON.stringify({ on: b.dataset.on === "1" }), credentials:"same-origin" }).then(r => r.json())).residents; draw(); } catch (e) { oops(e.message); } });
  };
  q.oninput = draw; draw();
}
async function history_(memberId){
  const r = S.residents.find(x => x.id === memberId);
  $view.innerHTML = `<button class="btn small" type="button" id="hi-back">‹ Residents</button><h1 style="margin-top:10px">${esc(r ? r.name : "")}</h1><p class="muted small">${esc(r ? r.address : "")}</p><div class="card" id="hi-out"><p class="muted small">Loading…</p></div>`;
  document.getElementById("hi-back").onclick = Residents;
  try { const d = await api("GET", "?status=all&memberId=" + memberId); const out = document.getElementById("hi-out");
    out.innerHTML = d.packages.length ? d.packages.map(p => pkRow(p)).join("") : `<p class="muted small" style="margin:0">No packages yet.</p>`; bindOpen(out);
  } catch (e) { oops(e.message); }
}

/* ---------- reports ---------- */
async function Reports(){
  const t = new Date(), from = new Date(t.getFullYear(), t.getMonth(), 1);
  $view.innerHTML = `<h1>Reports</h1>
    <div class="card"><div class="grid2">
      <div class="field"><label for="rp-kind">Report</label><select id="rp-kind"><option value="received">Packages received</option><option value="picked">Packages picked up</option><option value="waiting">Waiting for pickup now</option><option value="all">Everything received, any status</option></select></div>
      <div class="field"><label for="rp-car">Carrier</label><select id="rp-car"><option value="">All carriers</option>${S.carriers.map(c => `<option>${c}</option>`).join("")}</select></div>
      <div class="field"><label for="rp-from">From</label><input type="date" id="rp-from" value="${iso(from)}"></div>
      <div class="field"><label for="rp-to">To</label><input type="date" id="rp-to" value="${iso(t)}"></div>
      <div class="field" style="grid-column:1/-1"><label for="rp-prop">Resident or property <span class="muted" style="font-weight:400">optional: an address or lot</span></label><input id="rp-prop" placeholder="e.g. 141 Deer Run, or lot 52"></div>
    </div>
    <div class="row wrap"><button class="btn primary" id="rp-go" type="button">Show</button><a class="btn" id="rp-xlsx" href="#">Download Excel</a><a class="btn" id="rp-csv" href="#">Download CSV</a></div></div>
    <div id="rp-out"></div>`;
  const qs = () => { const k = document.getElementById("rp-kind").value; return `kind=${k}&from=${document.getElementById("rp-from").value}&to=${document.getElementById("rp-to").value}&carrier=${encodeURIComponent(document.getElementById("rp-car").value)}&property=${encodeURIComponent(document.getElementById("rp-prop").value.trim())}`; };
  const dl = async (ext, e) => { e.preventDefault(); try {
      const r = await fetch(API + "/report." + ext + "?" + qs(), { headers: headers(false), credentials:"same-origin" });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || "The report couldn't be made."); }
      const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = `packages-${document.getElementById("rp-kind").value}.${ext}`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (x) { oops(x.message); } };
  document.getElementById("rp-xlsx").onclick = e => dl("xlsx", e);
  document.getElementById("rp-csv").onclick = e => dl("csv", e);
  document.getElementById("rp-kind").onchange = () => { const w = document.getElementById("rp-kind").value === "waiting"; document.getElementById("rp-from").disabled = w; document.getElementById("rp-to").disabled = w; };
  const show = async () => {
    const out = document.getElementById("rp-out");
    try { const d = await api("GET", "/report?" + qs());
      const cars = Object.entries(d.byCarrier).sort((a, b) => b[1] - a[1]);
      out.innerHTML = `<div class="card"><h2>${d.total} package${d.total === 1 ? "" : "s"}</h2>
        ${cars.length ? `<div class="chips" style="margin-bottom:10px">${cars.map(([c, n]) => `<span class="badge neutral">${esc(c)} · ${n}</span>`).join("")}</div>` : ""}
        <div style="overflow-x:auto"><table><thead><tr><th>Received</th><th>Recipient</th><th>Property</th><th>Carrier</th><th>Status</th><th>Tracking</th></tr></thead><tbody>
        ${d.packages.slice().reverse().map(p => `<tr data-open="${p.id}" style="cursor:pointer"><td>${dayOnly(p.receivedAt)}</td><td>${esc(p.recipient)}</td><td>${esc(p.address)}${p.lot ? " · " + esc(p.lot) : ""}</td><td>${esc(p.carrier)}</td><td>${statusBadge(p)}</td><td class="num tiny">${esc(p.tracking)}</td></tr>`).join("")}
        </tbody></table></div></div>`;
      out.querySelectorAll("[data-open]").forEach(r => r.onclick = () => detail(+r.dataset.open));
    } catch (e) { out.innerHTML = ""; oops(e.message); } };
  document.getElementById("rp-go").onclick = show; show();
}

/* ---------- settings ---------- */
async function Settings(){
  nav("");
  let s; try { s = await api("GET", "/settings"); S.settings = s; place(); } catch (e) { return oops(e.message); }
  const ro = CREW ? "disabled" : "";
  $view.innerHTML = `<h1>Mailroom settings</h1>${CREW ? `<p class="small muted">Only the boss can change these, from the dashboard.</p>` : ""}
    <div class="card">
      <div class="field"><label for="st-place">Where packages are picked up</label><input id="st-place" value="${esc(s.place)}" ${ro} maxlength="120"><div class="tiny muted">Used in the email: “Pick it up at the Deerfield office mailroom”.</div></div>
      <div class="field"><label for="st-hours">Hours</label><input id="st-hours" value="${esc(s.hours)}" ${ro} maxlength="120" placeholder="9 AM to 5 PM"></div>
      <div class="field"><label for="st-days">Overdue after (days)</label><input id="st-days" type="number" min="1" max="90" value="${s.overdueDays}" ${ro} style="max-width:140px"></div>
      <div class="field"><label for="st-note">Anything else for the email <span class="muted" style="font-weight:400">optional</span></label><textarea id="st-note" maxlength="500" ${ro} placeholder="e.g. Please bring ID. Packages not picked up in 14 days are returned.">${esc(s.note)}</textarea></div>
      <label class="check field"><input type="checkbox" id="st-notify" ${s.notify ? "checked" : ""} ${ro}> Email residents when a package comes in (staff can untick it for one package)</label>
      ${CREW ? "" : `<button class="btn primary" id="st-save" type="button">Save settings</button>`}
    </div>
    <div class="card"><h2>The barcode scanner</h2><p class="small">The Eyoyo EY-037 works like a keyboard: plug in its USB receiver (or pair it by Bluetooth on an iPad or phone), open Receive or Pick up, and scan. The tracking number fills in and Enter is pressed for you. Keep the scanner in its default keyboard mode with the Enter (CR) suffix on, which is how it comes.</p>
      <p class="small" style="margin:0">On an iPad with a Bluetooth scanner, the on-screen keyboard may hide; tap the scan box to bring it back. You can always type a tracking number and press Enter instead.</p></div>`;
  if (!CREW) document.getElementById("st-save").onclick = async () => {
    try { S.settings = await api("PUT", "/settings", { place: document.getElementById("st-place").value, hours: document.getElementById("st-hours").value, overdueDays: +document.getElementById("st-days").value, note: document.getElementById("st-note").value, notify: document.getElementById("st-notify").checked });
      place(); $view.insertAdjacentHTML("afterbegin", `<div class="ok-box">✓ Saved.</div>`); } catch (e) { oops(e.message); }
  };
}

route();
