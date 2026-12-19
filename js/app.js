// Deadlock Replay Lab: everything runs in this browser tab. See README for how to verify.
import * as store from './store.js';

"use strict";
// ------------------------------------------------------------------ state
const S = { index: [], match: null, assets: null, mid: null, focus: null, tab: "overview", mode: "bin", modeOverride: null, panelState: {}, me: [], G: null };
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
};
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmt = v => { const a = Math.abs(v); return a >= 10000 ? (v/1000).toFixed(1) + "k" : a >= 100 ? Math.round(v).toLocaleString() : a >= 10 ? v.toFixed(0) : a >= 1 ? v.toFixed(1) : v === 0 ? "0" : v.toFixed(2); };
const fmtFull = v => Math.round(v).toLocaleString();
const clock = s => `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,"0")}`;
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const SLOTS = ["--s1","--s2","--s3","--s4","--s5","--s6","--s7","--s8"];
const TEAM = { 2: { name: "The Hidden King", short: "Hidden King", cls: "t2", v: "--amber" }, 3: { name: "The Archmother", short: "Archmother", cls: "t3", v: "--sapphire" } };
const teamName = t => (TEAM[t] || {}).short || `Team ${t}`;
const teamColor = t => css((TEAM[t] || {}).v || "--other");
const modeName = m => ({ street_brawl: "Street Brawl", "6v6": "Standard 6v6" }[m] || m || "");

// ------------------------------------------------------------------ game data → per-match assets
async function gamedata() {
  S.G ||= await fetch("data/gamedata.json").then(r => r.json());
  return S.G;
}
const titleize = n => String(n).replace(/^(upgrade_|citadel_ability_|citadel_weapon_|ability_|modifier_)/, "").replace(/_/g, " ").replace(/\//g, " / ").trim().replace(/\b\w/g, c => c.toUpperCase());
function buildAssets(m, G) {
  const sb = m.match.mode === "street_brawl";
  const names = new Set(m.names || []);
  for (const grp of Object.values(m.series)) for (const per of Object.values(grp)) if (per && typeof per === "object" && !Array.isArray(per)) for (const k of Object.keys(per)) for (const part of k.split("|")) if (!/^\d{15,}$/.test(part)) names.add(part);
  for (const it of m.items) names.add(it.item);
  const abilities = {};
  for (const n of names) {
    const base = n.split("/")[0];
    const a = G.abilities[n] || G.abilities[base] || G.abilities[n.replace(/_crit$/, "")];
    if (a) {
      const e = { ...a, stats: sb && a.stats_sb ? a.stats_sb : a.stats };
      if (n.endsWith("_crit") && !/crit/i.test(e.name)) e.name += " (crit)";
      abilities[n] = e;
    } else abilities[n] = { name: G.friendly[n] || titleize(n) };
  }
  const heroes = {};
  for (const p of m.players) { const hh = G.heroes[String(p.hero_id)] || {}; heroes[p.hero_id] = { name: p.hero, icon: hh.icon, card: hh.card }; }
  return { abilities, heroes, mode: m.match.mode, enhanced_arrow: G.enhanced_arrow };
}

// ------------------------------------------------------------------ "me"
async function loadMe() { S.me = (await store.getSetting("me")) || []; }
async function addMe(sid) { if (!S.me.includes(sid)) { S.me.push(sid); await store.setSetting("me", S.me); } }
const meIn = m => m.players.find(p => S.me.includes(p.sid)) || null;
function summarize(m) {
  const me = meIn(m), fin = me ? m.final?.[me.sid] : null;
  return {
    mode: m.match.mode, duration: m.match.clock, hero: me?.hero || null, hero_id: me?.hero_id ?? null,
    result: me && m.match.winner ? (me.team === m.match.winner ? "win" : "loss") : "unknown",
    kda: fin ? [fin.kills, fin.deaths, fin.assists] : null,
  };
}

// ------------------------------------------------------------------ library
async function loadIndex(selectId) {
  S.index = (await store.listMatches()).sort((a, b) => (b.played_at || 0) - (a.played_at || 0));
  renderLib();
  const want = selectId || S.mid || (S.index[0] && S.index[0].id);
  if (want && want !== S.mid) await openMatch(want);
  if (!S.index.length) renderEmpty();
}
function renderEmpty() {
  S.mid = null;
  const folder = "showDirectoryPicker" in window;
  $("#main").innerHTML = "";
  $("#main").append(h("div", { id: "empty" },
    h("h2", {}, "Every hit, heal and hotel stay from your Deadlock replays"),
    h("p", {}, "Drop a replay file on the left to see damage, mitigation, healing and items in 10-second detail, round by round. The file is read by this page on your computer and is never uploaded. Matches you analyze are saved in this browser only."),
    h("p", {}, "To get a replay:"),
    h("ol", {},
      h("li", {}, "In Deadlock, open Match History, pick a match and choose Download Replay."),
      h("li", {}, "The game saves it as a .dem file in ", h("code", {}, "Steam\\steamapps\\common\\Deadlock\\game\\citadel\\replays"), "."),
      h("li", {}, folder ? "Use Open replays folder to pick that folder once; new replays then show up for you to analyze." : "Choose replays and pick one or more .dem files from that folder."))));
}
function renderLib() {
  const lib = $("#lib"); lib.innerHTML = "";
  let lastDay = null;
  for (const e of S.index) {
    const s = e.summary || {};
    const dt = e.played_at ? new Date(e.played_at) : null;
    const day = dt ? dt.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }) : "Unknown date";
    if (day !== lastDay) { lib.append(h("div", { class: "lib-h" }, day)); lastDay = day; }
    const kda = s.kda ? `${s.kda[0]}/${s.kda[1]}/${s.kda[2]}` : "";
    const icon = s.hero_id != null ? S.G?.heroes[String(s.hero_id)]?.icon : null;
    lib.append(h("div", { class: "m" + (e.id === S.mid ? " sel" : ""), role: "button", tabindex: "0", onclick: () => openMatch(e.id), onkeydown: ev => { if (ev.key === "Enter") openMatch(e.id); }, title: `Match ${e.id}` },
      h("img", { src: icon || "", alt: s.hero || "" }),
      h("div", {}, h("div", { class: "t1" }, s.hero || "Pick your player", h("span", { class: "muted", style: "font-weight:400" }, `  ${kda}`)),
        h("div", { class: "t2" }, `${dt ? dt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}, ${modeName(s.mode)}, ${s.duration || ""}`),
        h("div", { class: "t2" }, `Match ${e.id}`)),
      h("span", { class: "res " + (s.result || "unknown") }, s.result === "win" ? "Win" : s.result === "loss" ? "Loss" : "?")));
  }
}
async function openMatch(mid) {
  const rec = await store.getMatch(mid);
  if (!rec) return;
  const G = await gamedata();
  S.mid = mid; renderLib();
  const m = rec.match;
  S.match = m; S.rec = rec; S.assets = buildAssets(m, G);
  S.players = Object.fromEntries(m.players.map(p => [p.sid, p]));
  S.panelState = {}; S.round = null;
  m.match.me = meIn(m)?.sid || null;
  // a url() inside a CSS variable resolves against the stylesheet that uses it (css/), so pass an absolute URL
  document.documentElement.style.setProperty("--enh-arrow", G.enhanced_arrow ? `url("${new URL(G.enhanced_arrow, document.baseURI).href}")` : "none");
  const mine = S.players[m.match.me];
  document.documentElement.style.setProperty("--team-me", mine ? teamColor(mine.team) : css("--brass"));
  S.focus = m.match.me || m.players[0].sid;
  renderMatch();
  if (!m.match.me) askMe(m);
}
function askMe(m) {
  const list = $("#meList"); list.innerHTML = "";
  for (const p of m.players.slice().sort((a, b) => a.team - b.team)) {
    list.append(h("button", { type: "button", onclick: async () => { await addMe(p.sid); $("#meDlg").close(); await refreshSummaries(); openMatch(S.mid); } },
      h("img", { src: S.G.heroes[String(p.hero_id)]?.icon || "", alt: "" }), h("span", {}, h("b", {}, p.name), h("br"), h("span", { class: "muted small" }, `${p.hero}, ${teamName(p.team)}`))));
  }
  if (!$("#meDlg").open) $("#meDlg").showModal();
}
$("#meSkip").onclick = () => $("#meDlg").close();
async function refreshSummaries() {
  for (const e of await store.listMatches()) {
    const rec = await store.getMatch(e.id);
    rec.summary = summarize(rec.match);
    await store.putMatch(rec);
  }
  await loadIndex(S.mid);
}

// ------------------------------------------------------------------ analysis queue (Web Worker)
const FLOORS = [["read", "Opening the replay"], ["parse", "Reading every tick"], ["valve", "Valve's post-match tables"], ["damage", "Hits, resists and barriers"], ["calibrate", "Fitting Valve's totals to 10 s"], ["healing", "Healing and anti-heal"], ["series", "Building the charts"], ["save", "Saving to this browser"]];
const STAGE_ALIAS = { counters: "valve", doorman: "healing" };
const queue = [];
let worker = null, busy = false, current = null, t0 = 0, tick = null;
function enqueue(files) {
  for (const f of files) {
    if (!/\.dem$/i.test(f.name)) { queueNote(`${f.name} is not a .dem replay, skipped.`, true); continue; }
    queue.push(f);
  }
  runNext();
}
function queueNote(text, err) {
  const q = $("#queue");
  q.prepend(h("div", { class: "qrow" }, h("span", { class: err ? "err" : "" }, text)));
  while (q.children.length > 4) q.lastChild.remove();
}
function runNext() {
  if (busy || !queue.length) { if (!busy) hideLoading(); return; }
  const file = queue.shift();
  busy = true; current = { file, id: Math.random().toString(36).slice(2) };
  worker ||= makeWorker();
  showLoading(file);
  worker.postMessage({ id: current.id, file });
}
function makeWorker() {
  const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  w.onmessage = async ({ data: d }) => {
    if (!current || d.id !== current.id) return;
    if (d.type === "stage") setStage(STAGE_ALIAS[d.stage] || d.stage);
    else if (d.type === "progress") { setStage("parse"); setProgress(d.frac); }
    else if (d.type === "warn") queueNote(d.message, true);
    else if (d.type === "error") { queueNote(`${current.file.name}: ${d.message}`, true); finish(); }
    else if (d.type === "done") {
      setStage("save");
      const m = d.match;
      const id = String(m.match.id || current.file.name.replace(/\.dem$/i, ""));
      const rec = { id, match: m, played_at: current.file.lastModified || Date.now(), source_file: current.file.name, added_at: Date.now() };
      rec.summary = summarize(m);
      await store.putMatch(rec);
      queueNote(`Saved match ${id} (${modeName(m.match.mode)}, ${m.match.clock}).`);
      finish(id);
    }
  };
  w.onerror = e => { queueNote(`The analyzer stopped: ${e.message || "unknown error"}.`, true); worker = null; finish(); };
  return w;
}
async function finish(openId) {
  busy = false; current = null;
  if (openId && !queue.length) { await loadIndex(openId); await openMatch(openId); }
  else if (openId) await loadIndex();
  runNext();
}
function cancelCurrent() {
  if (worker) { worker.terminate(); worker = null; }
  if (current) queueNote(`Cancelled ${current.file.name}.`, true);
  queue.length = 0; busy = false; current = null; hideLoading();
}

// ------------------------------------------------------------------ loading screen: an elevator dial
function dialSvg() {
  const svg = $(".ld-dial svg");
  const ns = "http://www.w3.org/2000/svg", el = (t, a) => { const e = document.createElementNS(ns, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  svg.innerHTML = "";
  svg.append(el("path", { d: "M 20 110 A 90 90 0 0 1 200 110", fill: "none", stroke: css("--axis"), "stroke-width": 2 }));
  FLOORS.forEach((f, i) => {
    const a = Math.PI - (i / (FLOORS.length - 1)) * Math.PI;
    const x = 110 + Math.cos(a) * 90, y = 110 - Math.sin(a) * 90;
    const tx = 110 + Math.cos(a) * 74, ty = 114 - Math.sin(a) * 74;
    svg.append(el("circle", { cx: x, cy: y, r: 5, class: "floor-lamp", "data-i": i, fill: css("--page"), stroke: css("--brass"), "stroke-width": 1.5 }));
    const t = el("text", { x: tx, y: ty, "text-anchor": "middle", "font-size": 11, fill: css("--ink-2"), "font-family": "Jost" }); t.textContent = String(i + 1); svg.append(t);
  });
  svg.append(el("line", { x1: 110, y1: 110, x2: 110, y2: 34, stroke: css("--ink"), "stroke-width": 3, "stroke-linecap": "round", class: "needle" }));
  svg.append(el("circle", { cx: 110, cy: 110, r: 8, fill: css("--brass") }));
}
function showLoading(file) {
  const L = $("#loading");
  if (L.hidden) { dialSvg(); L.hidden = false; }
  $(".ld-file").textContent = `${file.name}, ${(file.size / 1e6).toFixed(0)} MB`;
  $(".ld-floors").innerHTML = "";
  FLOORS.forEach(([k, label]) => $(".ld-floors").append(h("li", { "data-k": k }, h("i"), h("span", {}, label), h("span"))));
  t0 = performance.now();
  clearInterval(tick); tick = setInterval(() => { $(".ld-elapsed").textContent = `${((performance.now() - t0) / 1000).toFixed(0)} s`; }, 500);
  $(".ld-queue").textContent = queue.length ? `${queue.length} more after this` : "";
  setStage("read"); setProgress(0);
  $("#ld-cancel").focus();
}
function setStage(k) {
  const idx = FLOORS.findIndex(f => f[0] === k);
  if (idx < 0) return;
  document.querySelectorAll(".ld-floors li").forEach((li, i) => { li.className = i < idx ? "done" : i === idx ? "on" : ""; });
  const frac = k === "parse" ? null : idx / (FLOORS.length - 1);
  if (frac !== null) setNeedle(frac);
  document.querySelectorAll(".floor-lamp").forEach((c, i) => c.setAttribute("fill", i <= idx ? css("--brass") : css("--page")));
  if (k !== "parse") setProgress(Math.max(0.85, idx / (FLOORS.length - 1)));
}
function setProgress(frac) {
  const pct = Math.round(frac * 100);
  $(".ld-bar i").style.width = pct + "%";
  $(".ld-bar").setAttribute("aria-valuenow", String(pct));
  const li = document.querySelector('.ld-floors li[data-k="parse"] span:last-child');
  if (li && frac < 1) li.textContent = `${pct}%`; else if (li) li.textContent = "";
  const pIdx = FLOORS.findIndex(f => f[0] === "parse");
  setNeedle((pIdx - 1 + Math.min(1, frac) * 1.5) / (FLOORS.length - 1));
}
function setNeedle(frac) {
  const n = document.querySelector(".needle"); if (!n) return;
  n.style.transform = `rotate(${-90 + Math.max(0, Math.min(1, frac)) * 180}deg)`;
}
function hideLoading() { $("#loading").hidden = true; clearInterval(tick); }
$("#ld-cancel").onclick = cancelCurrent;

// ------------------------------------------------------------------ file input, drag and drop, replays folder
const drop = $("#drop");
$("#pick").onclick = () => $("#file").click();
$("#file").onchange = e => { enqueue([...e.target.files]); e.target.value = ""; };
["dragenter", "dragover"].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === "drop" || !e.relatedTarget) drop.classList.remove("over"); }));
document.addEventListener("drop", e => { enqueue([...e.dataTransfer.files]); });
if ("showDirectoryPicker" in window) {
  $("#folderBtn").hidden = false;
  $("#folderBtn").onclick = openFolder;
}
async function openFolder() {
  let dir = await store.getSetting("replaysDir");
  try {
    if (dir && (await dir.queryPermission({ mode: "read" })) !== "granted" && (await dir.requestPermission({ mode: "read" })) !== "granted") dir = null;
    if (!dir) { dir = await window.showDirectoryPicker({ id: "deadlock-replays", mode: "read" }); await store.setSetting("replaysDir", dir); }
  } catch (e) { if (e.name !== "AbortError") queueNote(`Could not open the folder: ${e.message}`, true); return; }
  const saved = new Set(S.index.map(e => e.source_file)), savedIds = new Set(S.index.map(e => e.id));
  const files = [];
  for await (const [name, handle] of dir.entries()) if (handle.kind === "file" && /\.dem$/i.test(name)) files.push({ name, handle, file: await handle.getFile() });
  files.sort((a, b) => b.file.lastModified - a.file.lastModified);
  $("#fdPath").textContent = `Folder: ${dir.name}. Change it by picking a different folder next time from your browser's site settings.`;
  const list = $("#fdList"); list.innerHTML = "";
  for (const f of files) {
    const done = saved.has(f.name) || savedIds.has(f.name.replace(/\.dem$/i, ""));
    list.append(h("label", { class: "rp" }, h("input", { type: "checkbox", value: f.name, disabled: done ? "" : null }), h("span", {}, f.name),
      h("span", { class: "muted small" }, `${new Date(f.file.lastModified).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}, ${(f.file.size / 1e6).toFixed(0)} MB`),
      h("span", { class: "small" + (done ? " muted" : "") }, done ? "Saved" : "New")));
  }
  if (!files.length) list.append(h("p", {}, "No .dem files in this folder."));
  $("#fdSel").onclick = () => { const pick = new Set([...list.querySelectorAll("input:checked")].map(i => i.value)); $("#folderDlg").close(); enqueue(files.filter(f => pick.has(f.name)).map(f => f.file)); };
  $("#fdNew").onclick = () => { $("#folderDlg").close(); enqueue(files.filter(f => !(saved.has(f.name) || savedIds.has(f.name.replace(/\.dem$/i, "")))).map(f => f.file)); };
  $("#folderDlg").showModal();
}
$("#fdClose").onclick = () => $("#folderDlg").close();
$("#wipeBtn").onclick = async () => {
  if (!confirm("Delete every saved match and setting from this browser? Your replay files are not touched.")) return;
  await store.clearAll(); S.index = []; S.match = null; S.me = []; renderLib(); renderEmpty();
};
$("#aboutBtn").onclick = () => { if (S.match) { S.tab = "about"; renderMatch(); } else renderEmpty(); };

// ------------------------------------------------------------------ labels & icons
const isPlayerKey = k => k === "npc" || /^\d{15,}$/.test(k);
function heroIcon(sid) { const p = S.players[sid]; return p ? (S.assets.heroes[p.hero_id] || {}).icon : null; }
function labelOf(key) {
  // returns {text, icons[], desc?}
  const parts = String(key).split("|");
  const out = { text: [], icons: [], info: [] };
  for (const p of parts) {
    if (isPlayerKey(p)) {
      if (p === "npc") { out.text.push("Troopers / NPCs"); continue; }
      const pl = S.players[p]; out.text.push(pl ? `${pl.hero}` : p);
      const ic = heroIcon(p); if (ic) out.icons.push(ic);
      if (pl) out.info.push({ kind: "player", pl });
    } else {
      const a = S.assets.abilities[p] || {};
      out.text.push(a.name || p);
      if (a.icon) out.icons.push(a.icon);
      out.info.push({ kind: "ability", a, key: p });
    }
  }
  return { text: out.text.join(" · "), icons: out.icons, info: out.info };
}
/* Hover card for a legend/table entry: description now, and pinnable (Alt) for details at time t. */
function keyTip(key, t, owner) {
  const isItem = !String(key).includes("|") && S.assets.abilities[key] && owner && S.players[owner] && t != null;
  return `<div class="row" data-k="${esc(key)}" ${owner ? `data-o="${owner}"` : ""} style="display:block">${isItem ? itemDetail(key, t, owner) : descHTML(key)}</div>` +
    (TIP.pinned ? "" : `<div class="pinhint">Hold Alt to pause, then hover the card for ${t == null ? "end-of-match" : "time-of-event"} details</div>`);
}
const fmtNum = v => Number.isInteger(v) ? String(v) : (+v.toFixed(2)).toString();
/* Item/ability icon, with the in-game "enhanced" overlay when enhanced. */
function iconHTML(ability, enhanced, size) {
  const a = S.assets.abilities[ability] || {};
  if (!a.icon) return "";
  return `<span class="eico${enhanced ? " enh" : ""}"><img src="${a.icon}" alt="" ${size ? `style="width:${size}px;height:${size}px"` : ""}></span>`;
}
/* The item's stat lines (Street Brawl values in Street Brawl matches). enhanced: apply the enhanced bonus. */
function statsHTML(ability, enhanced) {
  const a = S.assets.abilities[ability] || {};
  if (!a.stats || !a.stats.length) return "";
  const arrow = S.assets.enhanced_arrow ? `<img src="${S.assets.enhanced_arrow}" alt="">` : "";
  let html = `<div class="istats">`, sec = null;
  for (const st of a.stats) {
    if (st.sec === "Enhanced" && !enhanced) continue;
    if (st.sec !== sec) { sec = st.sec; if (sec) html += `<div class="sh">${esc(sec === "Enhanced" ? "Enhanced bonus" : sec)}</div>`; }
    const v = enhanced && st.bonus !== null ? st.value + st.bonus : st.value;
    const sign = st.sign && v > 0 ? "+" : "";
    let line = `<b>${sign}${fmtNum(v)}${esc(st.unit || "")}</b> ${esc(st.label)}`;
    if (st.cond) line += ` <span class="k">(${esc(st.cond)})</span>`;
    if (st.scale) line += ` <span class="k">${st.scale.stat === "boon" ? `+${fmtNum(st.scale.k)} per boon` : `+${fmtNum(st.scale.k)}× ${esc(st.scale.stat)}`}</span>`;
    if (st.bonus !== null && st.bonus !== 0 && (enhanced || S.assets.mode === "street_brawl")) {
      const b = `${st.bonus > 0 ? "+" : ""}${fmtNum(st.bonus)}${esc(st.unit || "")}`;
      line += enhanced ? ` <span class="eb" title="Enhanced bonus">${arrow}${b}</span>` : ` <span class="pre" title="Bonus if enhanced">(enhanced ${b})</span>`;
    }
    html += `<div class="ln">${line}</div>`;
  }
  if (S.assets.mode === "street_brawl") html += `<div class="note">Street Brawl values.${a.enhanceable && !enhanced ? " Bracketed numbers = extra if enhanced." : ""}</div>`;
  return html + `</div>`;
}
function descHTML(key) {
  const L = labelOf(key);
  let html = `<div class="th">${esc(L.text)}</div>`;
  for (const i of L.info) {
    if (i.kind === "player") {
      const card = (S.assets.heroes[i.pl.hero_id] || {}).icon;
      html += `<div class="desc">${card ? `<img src="${card}">` : "<span></span>"}<div><div>${esc(i.pl.hero)} — ${esc(i.pl.name)}</div><div class="k">${teamName(i.pl.team) + (i.pl.sid === S.match.match.me ? ", you" : "")}</div></div></div>`;
    } else if (i.a && (i.a.desc || i.a.icon || i.a.slot)) {
      const meta = [i.a.slot, i.a.tier ? "Tier " + i.a.tier : null, i.a.kind].filter(Boolean).join(" · ");
      html += `<div class="desc" style="margin-top:6px">${i.a.icon ? `<img src="${i.a.icon}">` : "<span></span>"}<div><div><b>${esc(i.a.name || i.key)}</b></div>${meta ? `<div class="k">${esc(meta)}</div>` : ""}${i.a.desc ? `<div style="margin-top:3px">${esc(i.a.desc)}</div>` : ""}${statsHTML(i.key, false)}</div></div>`;
    }
  }
  return html;
}
const myTeam = () => (S.players[S.match.match.me] || S.players[S.focus] || {}).team;

// ------------------------------------------------------------------ tooltip
const tip = $("#tip"), tip2 = $("#tip2");
/* Tooltip. Hold Alt (or click a chart) to pin it; then hover a player or item row inside it for details
   at that moment. Release Alt / Esc / click elsewhere to unpin. ctx = {t: match seconds, owner: sid} */
const TIP = { pinned: false, ctx: {} };
function placeAt(el, x, y) {
  const r = el.getBoundingClientRect();
  if (x + r.width > innerWidth - 8) x = Math.max(8, innerWidth - r.width - 8);
  if (y + r.height > innerHeight - 8) y = Math.max(8, innerHeight - r.height - 8);
  el.style.left = x + "px"; el.style.top = y + "px";
}
function showTip(html, ev, ctx) {
  if (TIP.pinned) return;
  TIP.ctx = ctx || {};
  tip.innerHTML = html; tip.style.display = "block";
  const r = tip.getBoundingClientRect(); let x = ev.clientX + 14, y = ev.clientY + 14;
  if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = Math.max(8, innerHeight - r.height - 8);
  tip.style.left = x + "px"; tip.style.top = y + "px";
}
function hideTip(force) {
  if (TIP.pinned && force !== true) return;
  TIP.pinned = false; tip.classList.remove("pinned");
  tip.style.display = "none"; tip2.style.display = "none";
}
function pinTip(how) {
  if (TIP.pinned || tip.style.display !== "block") return;
  TIP.pinned = how; tip.classList.add("pinned");
  tip.querySelectorAll(".pinhint").forEach(x => x.remove());
  const rows = [...tip.querySelectorAll("[data-k]")].filter(r => detailHTML(r.dataset.k, TIP.ctx.t, r.dataset.o || TIP.ctx.owner) !== null);
  tip.querySelectorAll("[data-k]").forEach(r => { if (!rows.includes(r)) r.removeAttribute("data-k"); });
  tip.append(h("div", { class: "pinhint" }, rows.length ? "Paused — hover a player or item for details. " : "Paused. ",
    how === "alt" ? "Release Alt to close." : "Esc or click elsewhere to close."));
  for (const r of rows) r.addEventListener("mouseenter", () => {
    tip.querySelectorAll(".row.on").forEach(x => x.classList.remove("on")); r.classList.add("on");
    tip2.innerHTML = detailHTML(r.dataset.k, TIP.ctx.t, r.dataset.o || TIP.ctx.owner); tip2.style.display = "block";
    wireDetail();
    const tr = tip.getBoundingClientRect(), rr = r.getBoundingClientRect();
    const w = tip2.getBoundingClientRect().width;
    placeAt(tip2, tr.right + 6 + w < innerWidth ? tr.right + 6 : tr.left - w - 6, rr.top - 10);
  });
}
function wireDetail() {
  const box = tip2.querySelector(".dbox");
  tip2.querySelectorAll(".bi[data-a]").forEach(b => b.addEventListener("mouseenter", () => {
    if (box) box.innerHTML = itemDetail(b.dataset.a, TIP.ctx.t, b.dataset.o, false);
  }));
}
document.addEventListener("keydown", e => {
  if (e.key === "Alt") { e.preventDefault(); pinTip("alt"); }
  if (e.key === "Escape" && TIP.pinned) hideTip(true);
});
document.addEventListener("keyup", e => { if (e.key === "Alt") { e.preventDefault(); if (TIP.pinned === "alt") hideTip(true); } });
window.addEventListener("blur", () => { if (TIP.pinned === "alt") hideTip(true); });
document.addEventListener("mousedown", e => { if (TIP.pinned && !tip.contains(e.target) && !tip2.contains(e.target)) { e.stopPropagation(); hideTip(true); } }, true);

// ---- what a player had / what an item was doing at time t
const binAt = t => Math.max(0, Math.min(nb() - 1, Math.floor(((t ?? S.match.match.duration_s) - 0.001) / BIN())));
/* Items a player owned at time t: [{a, enh}]. "upgraded" = the item was enhanced (Street Brawl). */
function buildAt(sid, t) {
  const tt = t ?? 1e9, own = [];
  const idx = a => { for (let k = own.length - 1; k >= 0; k--) if (own[k].a === a) return k; return -1; };
  for (const it of S.match.items) {
    if (it.sid !== sid || it.t > tt) continue;
    if (it.event === "sold") { const k = idx(it.item); if (k >= 0) own.splice(k, 1); }
    else if (it.event === "upgraded") {
      for (const f of it.from || []) { const k = idx(f); if (k >= 0) own.splice(k, 1); }
      const k = idx(it.item);
      if (k >= 0) own[k].enh = true; else own.push({ a: it.item, enh: true });
    } else {
      for (const f of it.from || []) { const k = idx(f); if (k >= 0) own.splice(k, 1); }
      own.push({ a: it.item, enh: false });
    }
  }
  return own;
}
const ownedAt = (sid, a, t) => buildAt(sid, t).find(x => x.a === a) || null;
function stackAt(points, t) { let v = 0; for (const [pt, n] of points) { if (pt <= (t ?? 1e9)) v = n; else break; } return v; }
function stacksFor(sid, ability, t) {
  const self = [], onEnemies = [];
  for (const s of S.match.stacks || []) {
    if (s.a !== ability) continue;
    const n = stackAt(s.p, t), max = Math.max(...s.p.map(p => p[1]));
    if (s.v === sid) self.push({ n, max, from: s.c });
    else if (s.c === sid) onEnemies.push({ v: s.v, n, max });
  }
  return { self, onEnemies };
}
function stackBadge(sid, ability, t) {
  const st = stacksFor(sid, ability, t);
  const n = Math.max(0, ...st.self.map(x => x.n));
  return n > 1 ? `<span class="stk" title="Stacks at this moment">${n}</span>` : "";
}
function itemDetail(ability, t, owner, withHeader = true) {
  const a = S.assets.abilities[ability] || {};
  const meta = [a.slot, a.tier ? "Tier " + a.tier : null, a.kind].filter(Boolean).join(" · ");
  const own = owner && S.players[owner] ? ownedAt(owner, ability, t) : null;
  const enh = !!(own && own.enh);
  const tag = enh ? `<span class="enh-tag">${S.assets.enhanced_arrow ? `<img src="${S.assets.enhanced_arrow}" alt="">` : ""}Enhanced</span>` : "";
  let html = `<div class="desc">${a.icon ? iconHTML(ability, enh, 48) : "<span></span>"}<div><div><b>${esc(a.name || ability)}</b>${tag}</div>${meta ? `<div class="k">${esc(meta)}</div>` : ""}${a.desc ? `<div style="margin-top:3px">${esc(a.desc)}</div>` : ""}${statsHTML(ability, enh)}</div></div>`;
  if (owner && S.players[owner]) {
    const st = stacksFor(owner, ability, t), when = t == null ? "end of match" : clock(t);
    const lines = [];
    for (const x of st.self) lines.push(`On ${esc(S.players[owner].hero)}${x.from !== owner && S.players[x.from] ? ` (from ${esc(S.players[x.from].hero)})` : ""}: <b>${x.n}</b> stack${x.n === 1 ? "" : "s"} <span class="muted">(max ${x.max})</span>`);
    for (const x of st.onEnemies) if (x.n > 0 || t == null) lines.push(`On ${esc(S.players[x.v]?.hero || "NPC")}: <b>${x.n}</b> <span class="muted">(max ${x.max})</span>`);
    const bought = S.match.items.find(it => it.sid === owner && it.item === ability && it.event === "purchased");
    const enhAt = S.match.items.find(it => it.sid === owner && it.item === ability && it.event === "upgraded" && it.t <= (t ?? 1e9));
    html += `<div class="small" style="margin-top:6px">${bought || own ? (own ? `Owned at ${when}${bought ? ` (bought ${clock(bought.t)})` : ""}${enhAt ? `, enhanced ${clock(enhAt.t)}` : ""}` : `Not owned at ${when}`) : ""}</div>`;
    if (lines.length) html += `<div class="sect">Stacks at ${when}</div><div class="small">${lines.join("<br>")}</div>`;
  }
  return html;
}
function playerDetail(sid, t) {
  const p = S.players[sid]; if (!p) return null;
  const c = S.match.cumulative[sid] || {}, i = binAt(t), when = t == null ? "end of match" : clock(t);
  const get = k => (c[k] || [])[i] ?? 0;
  const build = buildAt(sid, t);
  let html = `<div class="bh"><img src="${heroIcon(sid) || ""}"><div><b>${esc(p.hero)}</b> — ${esc(p.name)}<div class="muted small">${teamName(p.team) + (p.sid === S.match.match.me ? ", you" : "")} · at ${when}</div></div></div>`;
  html += `<div class="stats"><span>Net worth <b>${fmtFull(get("net_worth"))}</b></span><span>K/D/A <b>${get("kills")}/${get("deaths")}/${get("assists")}</b></span><span>Level <b>${get("level")}</b></span>${S.match.match.mode === "street_brawl" ? "" : `<span>Unspent <b>${fmtFull(get("souls_unspent"))}</b></span>`}</div>`;
  const nEnh = build.filter(b => b.enh).length;
  html += `<div class="sect">Build at ${when} (${build.length} items${nEnh ? `, ${nEnh} enhanced` : ""})</div><div class="build">`;
  for (const b of build) { const A = S.assets.abilities[b.a] || {}; html += `<div class="bi" data-a="${esc(b.a)}" data-o="${sid}" title="${b.enh ? "Enhanced" : ""}">${iconHTML(b.a, b.enh, 22)}<span>${esc(A.name || b.a)}</span>${stackBadge(sid, b.a, t)}</div>`; }
  if (!build.length) html += `<div class="muted small">No items yet.</div>`;
  html += `</div><div class="dbox muted small">Hover an item for its description and stacks.</div>`;
  return html;
}
/* key: "sid" | "ability" | "sid|ability" | "ability|cat" ... -> popover HTML or null */
function detailHTML(key, t, owner) {
  if (!key) return null;
  const parts = String(key).split("|");
  const sid = parts.find(x => /^\d{15,}$/.test(x) && S.players[x]);
  const ab = parts.find(x => !isPlayerKey(x) && S.assets.abilities[x] && (S.assets.abilities[x].desc || S.assets.abilities[x].icon));
  if (sid && !ab) return playerDetail(sid, t);
  if (ab) return itemDetail(ab, t, sid || owner);
  return null;
}

// ------------------------------------------------------------------ charts
const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
function niceTicks(lo, hi, n = 4) { const step = niceMax((hi - lo) / n); const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6)); return out; }

/* Generic time chart.
   opts: {kind: "line"|"bars"|"area", x: [seconds], series: [{key,label,color,values,width,dash,icon,emph,hatch}],
          width, height, xMin, xMax, xr: [lo,hi] zoom window, binW (bar width in s), onZoom(xr|null),
          yFmt, tipFmt, yMax, symmetric, events: [{t,label,color}], tooltipTitle(i), tipHTML(i)} */
function timeChart(opts) {
  const W = opts.width || 1000, H = opts.height || 240, m = { l: 52, r: opts.rightPad || 16, t: 8, b: 26 };
  const svg = sv("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.aria || "chart" });
  const xs = opts.x, n = xs.length, ser = opts.series, bwT = opts.binW || 0;
  const fullMin = opts.xMin ?? 0, fullMax = opts.xMax || xs[n - 1] || 1;
  const [xMin, xMax] = opts.xr || [fullMin, fullMax];
  const pw = W - m.l - m.r;
  const X = t => m.l + (t - xMin) / ((xMax - xMin) || 1) * pw;
  const T = px => xMin + (px - m.l) / pw * (xMax - xMin);
  const vis = i => xs[i] + bwT >= xMin && xs[i] <= xMax;
  let lo = 0, hi = 0;
  const stacked = opts.kind === "bars" || opts.kind === "area";
  if (stacked) { for (let i = 0; i < n; i++) if (vis(i)) { let t = 0; for (const s of ser) t += Math.max(0, s.values[i] || 0); if (t > hi) hi = t; } }
  else for (const s of ser) s.values.forEach((v, i) => { if (v === null || v === undefined || !vis(i)) return; if (v > hi) hi = v; if (v < lo) lo = v; });
  if (opts.yMax !== undefined) hi = Math.max(hi, opts.yMax);
  const defs = sv("defs"); svg.append(defs);
  const clipId = "c" + Math.random().toString(36).slice(2, 9);
  const cp = sv("clipPath", { id: clipId }); cp.append(sv("rect", { x: m.l, y: 0, width: pw, height: H })); defs.append(cp);
  const fillOf = s => {
    if (!s.hatch) return s.color;
    const id = "h" + Math.random().toString(36).slice(2, 9);
    const pat = sv("pattern", { id, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    pat.append(sv("rect", { width: 6, height: 6, fill: s.color, opacity: .22 }));
    pat.append(sv("line", { x1: 0, y1: 0, x2: 0, y2: 6, stroke: s.color, "stroke-width": 2.5 }));
    defs.append(pat); return `url(#${id})`;
  };
  if (opts.symmetric) { const a = Math.max(Math.abs(lo), Math.abs(hi)); lo = -a; hi = a; }
  hi = hi > 0 ? niceMax(hi) : (lo < 0 ? 0 : 1); if (lo < 0) lo = -niceMax(-lo);
  const Y = v => m.t + (hi - v) / (hi - lo || 1) * (H - m.t - m.b);
  // grid + axes
  for (const tv of niceTicks(lo, hi, opts.height > 320 ? 7 : 4)) {
    svg.append(sv("line", { x1: m.l, x2: W - m.r, y1: Y(tv), y2: Y(tv), stroke: css(tv === 0 ? "--axis" : "--grid"), "stroke-width": 1 }));
    const tx = sv("text", { x: m.l - 6, y: Y(tv) + 4, "text-anchor": "end" }); tx.textContent = (opts.yFmt || fmt)(tv); svg.append(tx);
  }
  const span = xMax - xMin, pxPerS = pw / (span || 1);
  const step = [10, 20, 30, 60, 120, 300, 600].find(s => s * pxPerS >= 70) || 600;
  for (let t = Math.ceil(xMin / step) * step; t <= xMax; t += step) { const tx = sv("text", { x: X(t), y: H - 6, "text-anchor": "middle" }); tx.textContent = clock(t); svg.append(tx); }
  const g = sv("g", { "clip-path": `url(#${clipId})` }); svg.append(g);
  for (const ev of opts.events || []) {
    if (ev.t < xMin || ev.t > xMax) continue;
    g.append(sv("line", { x1: X(ev.t), x2: X(ev.t), y1: m.t, y2: H - m.b, stroke: ev.color || css("--axis"), "stroke-width": 1, "stroke-dasharray": "2 3", opacity: .8 }));
  }
  if (opts.kind === "bars") {
    const acc = new Array(n).fill(0);
    ser.forEach((s, si) => {
      const fill = fillOf(s);
      s.values.forEach((v, i) => {
        if (!(v > 0) || !vis(i)) { if (v > 0) acc[i] += v; return; }
        const y0 = Y(acc[i]), y1 = Y(acc[i] + v); acc[i] += v;
        const top = ser.slice(si + 1).every(z => !(z.values[i] > 0));
        const x0 = X(xs[i]), x1 = X(xs[i] + bwT), gap = (x1 - x0) > 6 ? 1 : 0.3;
        const w = Math.max(0.8, x1 - x0 - 2 * gap), hgt = Math.max(0.5, y0 - y1 - (acc[i] - v > 0 ? 1 : 0));
        g.append(sv("rect", { x: x0 + gap, y: y1, width: w, height: hgt, fill, rx: top ? Math.min(3, w / 2) : 0 }));
      });
    });
  } else if (opts.kind === "area") {
    const acc = new Array(n).fill(0);
    const layers = ser.map(s => { const lo_ = acc.slice(); s.values.forEach((v, i) => acc[i] += Math.max(0, v)); return { s, lo: lo_, hi: acc.slice() }; });
    for (const L of layers) {
      let d = ""; xs.forEach((t, i) => d += (i ? "L" : "M") + X(t).toFixed(1) + "," + Y(L.hi[i]).toFixed(1));
      for (let i = n - 1; i >= 0; i--) d += "L" + X(xs[i]).toFixed(1) + "," + Y(L.lo[i]).toFixed(1);
      g.append(sv("path", { d: d + "Z", fill: fillOf(L.s), opacity: .9, stroke: css("--surface"), "stroke-width": 1 }));
    }
  } else if (opts.kind === "lead") {
    const s = ser[0]; const y0 = Y(0);
    let d = `M${X(xs[0]).toFixed(1)},${y0}`; s.values.forEach((v, i) => d += `L${X(xs[i]).toFixed(1)},${Y(v).toFixed(1)}`); d += `L${X(xs[n - 1]).toFixed(1)},${y0}Z`;
    for (const [cy, ch, col] of [[m.t, y0 - m.t, teamColor(2)], [y0, H - m.b - y0, teamColor(3)]]) {
      const id = "c" + Math.random().toString(36).slice(2, 9); const c = sv("clipPath", { id }); c.append(sv("rect", { x: m.l, y: cy, width: pw, height: Math.max(0, ch) })); defs.append(c);
      const gg = sv("g", { "clip-path": `url(#${id})` }); gg.append(sv("path", { d, fill: col, opacity: .5 })); g.append(gg);
    }
    let ln = ""; s.values.forEach((v, i) => ln += (i ? "L" : "M") + X(xs[i]).toFixed(1) + "," + Y(v).toFixed(1));
    g.append(sv("path", { d: ln, fill: "none", stroke: css("--ink"), "stroke-width": 1.5, "stroke-linejoin": "round" }));
    const imax = s.values.indexOf(Math.max(...s.values)), imin = s.values.indexOf(Math.min(...s.values));
    for (const [i, col] of [[imax, teamColor(2)], [imin, teamColor(3)]]) if (s.values[i]) g.append(sv("circle", { cx: X(xs[i]), cy: Y(s.values[i]), r: 4.5, fill: col, stroke: css("--surface"), "stroke-width": 2 }));
  } else {
    for (const s of ser.slice().sort((a, b) => (a.emph ? 1 : 0) - (b.emph ? 1 : 0))) {
      let d = "", pen = false;
      s.values.forEach((v, i) => { if (v === null || v === undefined) { pen = false; return; } d += (pen ? "L" : "M") + X(xs[i]).toFixed(1) + "," + Y(v).toFixed(1); pen = true; });
      g.append(sv("path", { d, fill: "none", stroke: s.color, "stroke-width": s.emph ? 3 : (s.width || 2), "stroke-dasharray": s.dash || "", "stroke-linejoin": "round", "stroke-linecap": "round", opacity: s.dim ? .45 : 1 }));
      if (s.endIcon) {
        let li = n - 1; while (li > 0 && xs[li] > xMax) li--;
        if (s.values[li] !== null) svg.append(sv("image", { href: s.endIcon, x: Math.min(X(xs[li]), W - m.r) + 4, y: Y(s.values[li]) - 9, width: 18, height: 18 }));
      }
    }
  }
  // hover + drag-to-zoom layer
  const cross = sv("line", { y1: m.t, y2: H - m.b, stroke: css("--ink-2"), "stroke-width": 1, visibility: "hidden" }); svg.append(cross);
  const sel = sv("rect", { y: m.t, height: H - m.t - m.b, fill: css("--accent"), opacity: .18, visibility: "hidden" }); svg.append(sel);
  const hit = sv("rect", { x: m.l, y: 0, width: pw, height: H, fill: "transparent", style: opts.onZoom ? "cursor:crosshair" : "" }); svg.append(hit);
  const toSvg = ev => { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  let dragX = null, justDragged = false;
  hit.addEventListener("click", () => { if (justDragged) { justDragged = false; return; } if (tip.style.display === "block") pinTip("click"); });
  if (opts.onZoom) {
    hit.addEventListener("mousedown", ev => { ev.preventDefault(); dragX = Math.max(m.l, Math.min(W - m.r, toSvg(ev).x)); });
    window.addEventListener("mouseup", function up(ev) {
      if (dragX === null) return;
      const x2 = Math.max(m.l, Math.min(W - m.r, toSvg(ev).x)), x1 = dragX; dragX = null; sel.setAttribute("visibility", "hidden");
      justDragged = Math.abs(x2 - x1) > 6;
      if (Math.abs(x2 - x1) > 6) { const a = T(Math.min(x1, x2)), b = T(Math.max(x1, x2)); if (b - a >= 5) { hideTip(); opts.onZoom([Math.max(fullMin, a), Math.min(fullMax, b)]); } }
    });
    hit.addEventListener("dblclick", () => { if (opts.xr) { hideTip(); opts.onZoom(null); } });
  }
  hit.addEventListener("mousemove", ev => {
    const p = toSvg(ev);
    if (dragX !== null) {
      sel.setAttribute("x", Math.min(dragX, p.x)); sel.setAttribute("width", Math.abs(p.x - dragX)); sel.setAttribute("visibility", "visible");
      hideTip(); return;
    }
    const t = T(p.x);
    let i;
    if (opts.kind === "bars") i = Math.min(n - 1, Math.max(0, Math.floor((t - xs[0]) / (bwT || 1))));
    else { i = 0; let best = 1e9; xs.forEach((x, k) => { const dd = Math.abs(x - t); if (dd < best) { best = dd; i = k; } }); }
    const cx = opts.kind === "bars" ? X(xs[i] + bwT / 2) : X(xs[i]);
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
    let html = `<div class="th">${opts.tooltipTitle ? opts.tooltipTitle(i) : clock(xs[i])}</div>`;
    const tAt = opts.kind === "bars" ? Math.min(xs[i] + bwT, S.match.match.duration_s) : xs[i];
    const ctx = { t: tAt, owner: opts.owner || S.focus };
    if (opts.tipHTML) { showTip(html + opts.tipHTML(i), ev, ctx); return; }
    const rows = ser.map(s => ({ s, v: s.values[i] })).filter(r => r.v !== 0 && r.v !== null && r.v !== undefined);
    rows.sort((a, b) => b.v - a.v);
    if (stacked) html += `<div class="row"><span></span><span></span><span>Total</span><b>${(opts.tipFmt || fmtFull)(rows.reduce((a, r) => a + r.v, 0))}</b></div>`;
    for (const r of rows.slice(0, 14)) html += `<div class="row" data-k="${esc(r.s.key || "")}"><i style="background:${r.s.color}"></i>${r.s.icon ? `<img src="${r.s.icon}">` : "<span></span>"}<span>${esc(r.s.label)}</span><b>${(opts.tipFmt || fmtFull)(r.v)}</b></div>`;
    if (rows.length > 14) html += `<div class="muted small">+${rows.length - 14} more</div>`;
    if (!rows.length) html += `<div class="muted">nothing in this window</div>`;
    const evs = (opts.events || []).filter(e => opts.kind === "bars" ? (e.t >= xs[i] && e.t < xs[i] + bwT) : Math.abs(e.t - xs[i]) < 5);
    for (const e of evs) html += `<div class="small" style="margin-top:3px">${esc(e.label)} @ ${clock(e.t)}</div>`;
    if (!TIP.pinned) html += `<div class="pinhint">Hold Alt or click to pause this tooltip</div>`;
    showTip(html, ev, ctx);
  });
  hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); if (dragX === null) hideTip(); });
  return svg;
}
function legend(series, totals, fmtT = fmtFull) {
  const el = h("div", { class: "legend" });
  for (const s of series) {
    const sp = h("span", {}, h("i", { style: `background:${s.color}` }), s.icon ? h("img", { src: s.icon, alt: "" }) : null, s.label,
      totals ? h("span", { class: "tot" }, " " + fmtT(totals[s.key] || 0)) : null);
    if (s.key && !s.noDesc) { sp.addEventListener("mousemove", e => showTip(keyTip(s.key, null, S.focus), e, { t: null, owner: S.focus })); sp.addEventListener("mouseleave", hideTip); }
    el.append(sp);
  }
  return el;
}
const ESTIMATE = { text: "10 s timing estimated", title: "Totals match Valve's own post-match numbers exactly for every reporting interval (about 3 minutes). Valve only reports at that resolution, so the split into 10-second points uses the replay's individual hits, debuff uptime and observed healing as weights." };

/* A panel whose chart can switch Per 10 s / Running total, zoom, and open full page.
   id: stable key (keeps the panel's view while you switch players).
   opts: {wide, badge, modes: false | true, defaultMode: "bin"|"cum", modeLabels: [bin, cum]}
   build(pc) -> {sub, body};  pc = {mode, xr, big, width, height(k), onZoom} */
function livePanel(id, title, opts, build) {
  const st = S.panelState[id] || (S.panelState[id] = { mode: null, xr: null });
  const sec = h("section", { class: "panel" + (opts.wide ? " wide" : "") });
  let overlay = null;
  const mode = () => st.mode || S.modeOverride || opts.defaultMode || S.mode;
  const draw = (box, big) => {
    box.innerHTML = "";
    const ctl = h("div", { class: "pctl" });
    if (opts.modes) {
      const [lb, lc] = opts.modeLabels || ["Per 10 s", "Running total"];
      ctl.append(h("div", { class: "seg", role: "group", "aria-label": "Chart values" },
        h("button", { "aria-pressed": String(mode() === "bin"), onclick: () => { st.mode = "bin"; redraw(); } }, lb),
        h("button", { "aria-pressed": String(mode() === "cum"), onclick: () => { st.mode = "cum"; redraw(); } }, lc)));
    }
    if (st.xr) ctl.append(h("button", { class: "ib", title: "Show the whole match", onclick: () => { st.xr = null; redraw(); } }, `${clock(st.xr[0])}–${clock(st.xr[1])} ✕`));
    ctl.append(big ? h("button", { class: "ib", title: "Close full page (Esc)", "aria-label": "Close full page", onclick: closeFs }, "✕ Close")
                   : h("button", { class: "ib", title: "Full page", "aria-label": "Open full page", onclick: openFs }, "⛶"));
    box.append(h("div", { class: "ph" }, h("h3", {}, title, opts.badge ? h("span", { class: "badge", title: opts.badge.title }, opts.badge.text) : null), ctl));
    const width = big ? Math.max(640, Math.round(box.clientWidth || innerWidth - 64) - 28) : 1000;
    const res = build({ mode: mode(), xr: st.xr || roundWin(), big, width,
      height: k => big ? Math.max(260, Math.round((innerHeight - 220) * k)) : null,
      onZoom: xr => { st.xr = xr; redraw(); } });
    if (res.sub) box.append(h("div", { class: "sub" }, res.sub));
    box.append(res.body);
    if (res.zoomable !== false && !res.noZoomHint) box.append(h("div", { class: "zhint" }, "Drag across a chart to zoom in · double-click to zoom back out"));
  };
  const redraw = () => { hideTip(); draw(sec, false); if (overlay) draw(overlay.firstChild, true); };
  function onKey(e) { if (e.key === "Escape") closeFs(); }
  function openFs() {
    hideTip();
    overlay = h("div", { class: "fs", onclick: e => { if (e.target === overlay) closeFs(); } }, h("section", { class: "panel fs-in", role: "dialog", "aria-label": title }));
    document.body.append(overlay); document.addEventListener("keydown", onKey);
    draw(overlay.firstChild, true);
  }
  function closeFs() { hideTip(); if (overlay) overlay.remove(); overlay = null; document.removeEventListener("keydown", onKey); }
  draw(sec, false);
  return sec;
}
/* For panels without a time chart (tables, timelines). */
function staticPanel(title, sub, bodyFn, opts = {}) {
  return livePanel("static:" + title, title, { ...opts, modes: false }, pc => ({ sub, body: bodyFn(pc), noZoomHint: true }));
}

// ------------------------------------------------------------------ data helpers
const nb = () => S.match.match.bins;
const BIN = () => S.match.match.bin_s;
const binStarts = () => Array.from({ length: nb() }, (_, i) => i * BIN());
const binEnds = () => Array.from({ length: nb() }, (_, i) => Math.min((i + 1) * BIN(), S.match.match.duration_s));
const cumsum = a => { let s = 0; return a.map(v => s += v); };
const diff = a => a.map((v, i) => i ? v - a[i - 1] : v);
const sum = a => a.reduce((x, y) => x + y, 0);
/* Street Brawl rounds: [{n, lo, hi, team}] (each round runs from the previous round's end, buy phase included). */
function roundList() {
  let prev = 0;
  return (S.match.rounds || []).map(x => { const o = { n: x.round, lo: prev, hi: x.t, team: x.team, a: x.a, s: x.s }; prev = x.t; return o; });
}
function roundWin() { if (!S.round) return null; const r = roundList().find(x => x.n === S.round); return r ? [r.lo, r.hi] : null; }
function inWin(i) { const w = roundWin(); if (!w) return true; const c = i * BIN() + BIN() / 2; return c >= w[0] && c < w[1]; }
const mask = arr => roundWin() ? arr.map((v, i) => inWin(i) ? v : 0) : arr;
/* A counter's value at time t (from the 10 s cumulative samples). */
function cumAt(sid, field, t) { const a = (S.match.cumulative[sid] || {})[field] || []; let v = 0; binEnds().forEach((e, i) => { if (e <= t + 0.01) v = a[i] ?? v; }); return v; }
/* One player's grouped series, limited to the selected round (bins outside it are zero). */
function seriesFor(group, sid) {
  const d = ((S.match.series[group] || {})[sid]) || {};
  if (!roundWin()) return d;
  const o = {};
  for (const [k, a] of Object.entries(d)) { if (!Array.isArray(a)) continue; const m = mask(a); if (m.some(v => v)) o[k] = m; }
  return o;
}
const binTitle = cum => i => cum ? `By ${clock(binEnds()[i])}` : `${clock(binStarts()[i])}–${clock(binEnds()[i])}`;
/* Common time-chart args for a panel context. */
const tcArgs = (pc, cum, extra = {}) => ({ kind: cum ? "area" : "bars", x: cum ? binEnds() : binStarts(), binW: BIN(), xMax: S.match.match.duration_s,
  xr: pc.xr, onZoom: pc.onZoom, width: pc.width, tooltipTitle: binTitle(cum), ...extra });

/* Breakdown chart for one player's grouped series. Top 7 categories by total + "Other". */
function breakdownPanel(title, sub, group, opts = {}) {
  return livePanel(S.tab + ":" + group, title, { ...opts, modes: true }, pc => {
    const sid = opts.sid || S.focus;
    const data = seriesFor(group, sid);
    const keys = Object.keys(data).sort((a, b) => sum(data[b]) - sum(data[a]));
    const body = h("div");
    if (!keys.length) { body.append(h("div", { class: "empty-chart" }, opts.emptyText || "Nothing recorded for this player.")); return { sub, body, noZoomHint: true }; }
    const top = keys.slice(0, 7), rest = keys.slice(7);
    const totals = {};
    const ser = top.map((k, i) => { const L = labelOf(k); totals[k] = sum(data[k]); return { key: k, label: L.text, icon: L.icons[L.icons.length - 1], color: opts.colorFor ? opts.colorFor(k, i) : css(SLOTS[i]), values: data[k] }; });
    if (rest.length) {
      const vals = new Array(nb()).fill(0); for (const k of rest) data[k].forEach((v, i) => vals[i] += v);
      totals.__other = sum(vals); ser.push({ key: "__other", noDesc: true, label: `Other (${rest.length})`, color: css("--other"), values: vals });
    }
    const cum = pc.mode === "cum";
    body.append(legend(ser, totals, opts.tipFmt || fmtFull));
    body.append(timeChart(tcArgs(pc, cum, { series: ser.map(s => ({ ...s, values: cum ? cumsum(s.values) : s.values })),
      height: pc.height(1) || opts.height || 220, events: opts.events, yFmt: opts.yFmt, tipFmt: opts.tipFmt })));
    const total = sum(Object.values(totals));
    return { sub: (sub ? sub + " " : "") + `Total ${opts.tipFmt ? opts.tipFmt(total) : fmtFull(total)}.`, body };
  });
}
const DTYPES = ["Bullet", "Spirit", "Melee", "Other"];
/* Landed damage (solid) with the mitigated part of the same damage type stacked on top (hatched),
   plus a separate "% mitigated" chart. landedGroup/mitGroup: series groups keyed by damage type. */
function overlayPanel(title, sub, landedGroup, mitGroup, { events } = {}) {
  return livePanel(S.tab + ":" + landedGroup + "+" + mitGroup, title, { wide: true, badge: ESTIMATE, modes: true }, pc => {
    const sid = S.focus, landed = seriesFor(landedGroup, sid), mit = seriesFor(mitGroup, sid);
    const zeros = () => new Array(nb()).fill(0);
    const types = DTYPES.filter(t => sum(landed[t] || []) + sum(mit[t] || []) > 0);
    const body = h("div");
    if (!types.length) { body.append(h("div", { class: "empty-chart" }, "No hero damage recorded.")); return { sub, body, noZoomHint: true }; }
    const cum = pc.mode === "cum";
    const tx = a => cum ? cumsum(a) : a;
    const ser = [];
    for (const t of types) {
      const c = typeColor(t);
      ser.push({ key: t + "|landed", label: `${t} landed`, color: c, values: tx(landed[t] || zeros()), noDesc: true });
      ser.push({ key: t + "|mit", label: `${t} mitigated`, color: c, hatch: true, values: tx(mit[t] || zeros()), noDesc: true });
    }
    const totL = sum(types.map(t => sum(landed[t] || []))), totM = sum(types.map(t => sum(mit[t] || [])));
    const pctTxt = (m_, l_) => (m_ + l_ > 0 ? (100 * m_ / (m_ + l_)).toFixed(1) : "0.0") + "%";
    const leg = h("div", { class: "legend" });
    for (const t of types) {
      const c = typeColor(t), L = sum(landed[t] || []), M = sum(mit[t] || []);
      leg.append(h("span", {}, h("i", { style: `background:${c}` }), `${t} landed`, h("span", { class: "tot" }, " " + fmtFull(L))));
      if (M > 0) leg.append(h("span", {}, h("i", { class: "hatch", style: `--c:${c}` }), `mitigated`, h("span", { class: "tot" }, ` ${fmtFull(M)} (${pctTxt(M, L)})`)));
    }
    body.append(leg);
    const tipHTML = i => {
      let rows = "", L = 0, M = 0;
      for (const t of types) {
        const l = ser.find(s => s.key === t + "|landed").values[i], m_ = ser.find(s => s.key === t + "|mit").values[i];
        if (!(l + m_)) continue; L += l; M += m_;
        rows += `<div class="row"><i style="background:${typeColor(t)}"></i><span></span><span>${t}: ${fmtFull(l + m_)} aimed</span><b>${fmtFull(l)} landed</b></div>
                 <div class="row"><i style="background:repeating-linear-gradient(45deg,${typeColor(t)} 0 2px,transparent 2px 5px)"></i><span></span><span>mitigated ${pctTxt(m_, l)}</span><b>${fmtFull(m_)}</b></div>`;
      }
      if (!rows) return `<div class="muted">no hero damage in this window</div>`;
      return `<div class="row"><span></span><span></span><span>Total before mitigation</span><b>${fmtFull(L + M)}</b></div>` +
        `<div class="row"><span></span><span></span><span>Mitigated</span><b>${fmtFull(M)} (${pctTxt(M, L)})</b></div>` + rows;
    };
    body.append(timeChart(tcArgs(pc, cum, { series: ser, height: pc.height(.62) || 240, events, tipHTML })));
    // % mitigated: its own chart (one y-axis per chart)
    const pct = [];
    let cl = 0, cmm = 0;
    for (let i = 0; i < nb(); i++) {
      let L = 0, M = 0;
      for (const t of types) { L += (landed[t] || zeros())[i]; M += (mit[t] || zeros())[i]; }
      cl += L; cmm += M;
      pct.push(cum ? (cl + cmm > 0 ? 100 * cmm / (cl + cmm) : null) : (L + M > 0 ? 100 * M / (L + M) : null));
    }
    body.append(h("div", { class: "sub", style: "margin-top:10px" }, cum ? "Share mitigated so far (running)" : "Share of each 10 s window's damage that was mitigated (gaps = no damage)"));
    body.append(timeChart({ kind: "line", x: cum ? binEnds() : binStarts().map(t => t + BIN() / 2), xMax: S.match.match.duration_s, xr: pc.xr, onZoom: pc.onZoom, width: pc.width,
      height: pc.height(.25) || 120, yMax: 100, yFmt: v => v + "%", tipFmt: v => v.toFixed(1) + "%", series: [{ key: "pct", label: "Mitigated", color: css("--ink-2"), values: pct }] }));
    return { sub: `${sub} ${fmtFull(totL + totM)} total before mitigation; ${fmtFull(totM)} mitigated (${pctTxt(totM, totL)}).`, body };
  });
}
/* Average per hit, by weapon / ability: landed vs mitigated. In the zoomed window when zoomed. */
function perShotPanel(title, sub, landedGroup, mitGroup, hitsGroup) {
  return livePanel(S.tab + ":" + hitsGroup, title, { wide: true, badge: ESTIMATE, modes: false }, pc => {
    const sid = S.focus, landed = seriesFor(landedGroup, sid), mit = seriesFor(mitGroup, sid), hitsBins = ((S.match.series[hitsGroup + "_bins"] || {})[sid]),
      hits = roundWin() && hitsBins ? Object.fromEntries(Object.entries(hitsBins).map(([k, a]) => [k, sum(mask(a))])) : ((S.match.series[hitsGroup] || {})[sid] || {});
    const keys = [...new Set([...Object.keys(landed), ...Object.keys(mit)])].filter(k => (hits[k] || 0) > 0)
      .map(k => ({ k, L: sum(landed[k] || []), M: sum(mit[k] || []), n: hits[k] }))
      .filter(r => r.L + r.M > 0).sort((a, b) => (b.L + b.M) - (a.L + a.M)).slice(0, pc.big ? 40 : 14);
    const body = h("div");
    if (!keys.length) { body.append(h("div", { class: "empty-chart" }, "No hits recorded.")); return { sub, body, noZoomHint: true }; }
    const maxAvg = Math.max(...keys.map(r => (r.L + r.M) / r.n));
    const grid = h("div", { class: "shots" + (pc.big ? " big" : "") }, h("div", { class: "hd" }, "Weapon / ability"), h("div", { class: "hd num" }, "Hits"), h("div", { class: "hd" }, "Average per hit: landed + mitigated (hatched)"), h("div", { class: "hd num" }, "Avg per hit · % mitigated"));
    for (const r of keys) {
      const L = labelOf(r.k), c = css(r.k.includes("weapon") ? "--s4" : (S.assets.abilities[r.k.split("|").pop()]?.kind === "item" ? "--s3" : "--s7"));
      const aL = r.L / r.n, aM = r.M / r.n, pc_ = 100 * r.M / (r.L + r.M);
      const nm = h("div", { class: "nm" }, ...L.icons.map(src => h("img", { src, alt: "" })), h("span", {}, L.text));
      nm.addEventListener("mousemove", e => showTip(keyTip(r.k, null, S.focus), e, { t: null, owner: S.focus })); nm.addEventListener("mouseleave", hideTip);
      const bar = h("div", { class: "bar", style: `--c:${c}` }, h("b", { style: `width:${(aL / maxAvg * 100).toFixed(2)}%;background:${c}` }), aM > 0 ? h("b", { class: "m", style: `width:${(aM / maxAvg * 100).toFixed(2)}%` }) : null);
      bar.addEventListener("mousemove", e => showTip(`<div class="th">${esc(L.text)}</div><div class="row"><span></span><span></span><span>Hits</span><b>${r.n}</b></div><div class="row"><span></span><span></span><span>Avg aimed per hit</span><b>${fmt(aL + aM)}</b></div><div class="row"><span></span><span></span><span>Avg landed</span><b>${fmt(aL)}</b></div><div class="row"><span></span><span></span><span>Avg mitigated</span><b>${fmt(aM)} (${pc_.toFixed(1)}%)</b></div><div class="row"><span></span><span></span><span>Total landed / mitigated</span><b>${fmtFull(r.L)} / ${fmtFull(r.M)}</b></div>`, e));
      bar.addEventListener("mouseleave", hideTip);
      grid.append(nm, h("div", { class: "num" }, String(r.n)), bar, h("div", { class: "num" }, `${fmt(aL + aM)} · ${pc_.toFixed(0)}%`));
    }
    body.append(grid);
    body.append(h("div", { class: "sub", style: "margin-top:8px" }, "Bar colour: yellow = weapon, purple = ability, aqua = item. A \"hit\" is one damage event; damage-over-time effects count each tick. " + (S.round ? `Round ${S.round} only.` : "Whole match.")));
    return { sub, body, noZoomHint: true };
  });
}
function playerLines(field, { transform, emphFocus = true } = {}) {
  return S.match.players.map(p => {
    let vals = (S.match.cumulative[p.sid] || {})[field] || new Array(nb()).fill(0);
    if (transform) vals = transform(vals, p);
    return { key: p.sid, label: `${p.hero} (${p.name})`, color: teamColor(p.team),
      values: vals, emph: emphFocus && p.sid === S.focus, dim: emphFocus && p.sid !== S.focus, endIcon: heroIcon(p.sid), icon: heroIcon(p.sid) };
  });
}
/* Overview line chart of a per-player counter. counter=true adds a "Per 10 s" (change per window) view. */
function playerLinePanel(title, sub, field, opts = {}) {
  const counter = opts.counter !== false;
  return livePanel("ov:" + title, title, { ...opts, modes: counter, defaultMode: "cum", modeLabels: ["Per 10 s", "Running total"] }, pc => {
    const cum = !counter || pc.mode === "cum";
    const w = roundWin(), ends = binEnds();
    const base = vals => { if (!w || !counter) return 0; let b = 0; vals.forEach((v, i) => { if (ends[i] <= w[0] + 0.01) b = v; }); return b; };
    const ser = playerLines(field, opts).map(s => { const b = base(s.values); return { ...s, values: cum ? s.values.map(v => v - b) : diff(s.values) }; });
    const body = h("div");
    body.append(h("div", { class: "legend" }, h("span", {}, h("i", { style: `background:${teamColor(2)}` }), "The Hidden King"), h("span", {}, h("i", { style: `background:${teamColor(3)}` }), "The Archmother"), h("span", { class: "muted" }, "Thick line is the selected player. Portraits mark each hero's value at the right edge.")));
    body.append(timeChart({ kind: "line", x: cum ? binEnds() : binStarts().map(t => t + BIN() / 2), xMax: S.match.match.duration_s, xr: pc.xr, onZoom: pc.onZoom, width: pc.width,
      series: ser, height: pc.height(1) || opts.height || 220, rightPad: 28, events: opts.events, yFmt: opts.yFmt,
      tooltipTitle: cum ? (i => clock(binEnds()[i])) : binTitle(false) }));
    return { sub: !cum ? (sub ? sub + " " : "") + "Showing the change in each 10 s window." : (w && counter ? (sub ? sub + " " : "") + `Counted from the start of round ${S.round}.` : sub), body };
  });
}
function killEvents(sid) {
  const out = [];
  for (const k of S.match.kills) {
    if (k.victim === sid) out.push({ t: k.t, label: `Died (killed by ${S.players[k.killer]?.hero || "NPC"})`, color: css("--bad") });
    else if (k.killer === sid) out.push({ t: k.t, label: `Killed ${S.players[k.victim]?.hero}`, color: css("--good") });
  }
  for (const r of S.match.rounds || []) out.push({ t: r.t, label: `Round ${r.round} won by ${teamName(r.team)}`, color: css("--ink-2") });
  return out;
}

// ------------------------------------------------------------------ views
const TABS = [["overview", "Overview"], ["damage", "Damage"], ["mitigation", "Mitigation"], ["healing", "Healing"], ["cc", "Crowd control"], ["items", "Items"], ["about", "How it works"]];
function marquee(m) {
  const meta = m.match, me = S.players[meta.me];
  const rl = roundList();
  const score = { 2: 0, 3: 0 };
  if (rl.length) for (const r of rl) score[r.team] = (score[r.team] || 0) + 1;
  const side = (t, right) => h("div", { class: `mq-team ${TEAM[t].cls}${right ? " right" : ""}` },
    right && rl.length ? h("span", { class: "mq-score" }, String(score[t])) : null,
    h("div", {}, h("div", { class: "mq-name" }, TEAM[t].name), h("div", { class: "won" }, meta.winner === t ? "Won the match" : "")),
    !right && rl.length ? h("span", { class: "mq-score" }, String(score[t])) : null);
  const lamps = h("div", { class: "lamps", "aria-label": "Rounds" }, ...rl.map(r => h("span", { class: `lamp ${TEAM[r.team]?.cls || ""}`, title: `Round ${r.n}: ${teamName(r.team)}, ${clock(r.lo)}–${clock(r.hi)}` })));
  const rec = S.rec || {};
  const meHero = me ? S.assets.heroes[me.hero_id] || {} : {};
  const res = me ? (me.team === meta.winner ? "win" : "loss") : "unknown";
  return h("header", { class: "marquee" },
    h("div", { class: "mq-row" }, side(2, false),
      h("div", { class: "mq-mid" }, rl.length ? lamps : null, h("div", { class: "clock" }, `${modeName(meta.mode)}, ${meta.clock}`)),
      side(3, true)),
    h("div", { class: "mq-meta" },
      me ? h("div", { class: "you" }, h("img", { src: meHero.card || meHero.icon || "", alt: "" }), h("span", {}, `You played ${me.hero}`), h("span", { class: "res " + res }, res === "win" ? "Win" : "Loss"))
         : h("button", { class: "link", onclick: () => askMe(m) }, "Which player are you?"),
      h("span", {}, `Match ${meta.id}`),
      h("span", {}, rec.played_at ? `Played ${new Date(rec.played_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""),
      h("span", { class: "spacer" }),
      h("button", { class: "link danger", onclick: async () => { if (confirm(`Remove match ${meta.id} from this browser? The replay file is not touched.`)) { await store.deleteMatch(S.mid); S.mid = null; S.match = null; await loadIndex(); } } }, "Remove from library")));
}
function roster(m) {
  const meta = m.match;
  const wrap = h("div", { class: "roster", role: "group", "aria-label": "Choose a player" });
  for (const t of [2, 3]) {
    const side = h("div", { class: `side ${TEAM[t].cls}` }, h("span", { class: "lbl" }, TEAM[t].name));
    for (const p of m.players.filter(x => x.team === t)) {
      side.append(h("button", { class: "hero-btn", "aria-pressed": String(p.sid === S.focus), title: `${p.hero}, ${p.name}`, onclick: () => { S.focus = p.sid; renderMatch(); } },
        h("img", { src: heroIcon(p.sid) || "", alt: "" }), h("span", {}, p.hero), p.sid === meta.me ? h("span", { class: "me" }, "you") : h("span", { class: "muted" }, p.name.slice(0, 10))));
    }
    wrap.append(side);
  }
  return wrap;
}
/* Soul lead: Hidden King minus Archmother; amber above zero, sapphire below. */
function soulLeadPanel(m) {
  return livePanel("ov:lead", "Soul lead", { wide: true, modes: false }, pc => {
    const lead = new Array(nb()).fill(0), tot = { 2: new Array(nb()).fill(0), 3: new Array(nb()).fill(0) };
    for (const p of m.players) m.cumulative[p.sid].net_worth.forEach((v, i) => { lead[i] += p.team === 2 ? v : -v; if (tot[p.team]) tot[p.team][i] += v; });
    let peak2 = { v: 0, t: 0 }, peak3 = { v: 0, t: 0 }, swings = 0, prev = 0;
    lead.forEach((v, i) => { const t = binEnds()[i]; if (v > peak2.v) peak2 = { v, t }; if (-v > peak3.v) peak3 = { v: -v, t }; const s = Math.sign(v); if (s && prev && s !== prev) swings++; if (s) prev = s; });
    const fin = lead[lead.length - 1], mins = m.match.duration_s / 60;
    const fin2 = tot[2][tot[2].length - 1], fin3 = tot[3][tot[3].length - 1];
    const head = h("div", { class: "headline" },
      h("div", {}, h("b", { class: fin >= 0 ? "t2" : "t3" }, `${fin >= 0 ? "+" : "−"}${fmt(Math.abs(fin))}`), `Final lead, ${teamName(fin >= 0 ? 2 : 3)}`),
      h("div", {}, h("b", { class: "t2" }, `+${fmt(peak2.v)}`), `Hidden King's biggest lead, at ${clock(peak2.t)}`),
      h("div", {}, h("b", { class: "t3" }, `+${fmt(peak3.v)}`), `Archmother's biggest lead, at ${clock(peak3.t)}`),
      h("div", {}, h("b", {}, String(swings)), swings === 1 ? "Lead change" : "Lead changes"),
      h("div", {}, h("b", { class: "t2" }, fmt(fin2 / mins)), "Souls per minute, Hidden King"),
      h("div", {}, h("b", { class: "t3" }, fmt(fin3 / mins)), "Souls per minute, Archmother"));
    const tug = h("div", { class: "tug", title: `Total souls: Hidden King ${fmtFull(fin2)}, Archmother ${fmtFull(fin3)}` },
      h("i", { style: `width:${(100 * fin2 / (fin2 + fin3 || 1)).toFixed(1)}%;background:${teamColor(2)}` }), h("i", { style: `flex:1;background:${teamColor(3)}` }));
    const chart = timeChart({ kind: "lead", x: binEnds(), xMax: m.match.duration_s, xr: pc.xr, onZoom: pc.onZoom, width: pc.width, symmetric: true, height: pc.height(1) || 210,
      series: [{ key: "lead", label: "Soul lead", color: css("--ink"), values: lead }],
      tipFmt: v => `${v >= 0 ? "Hidden King +" : "Archmother +"}${fmtFull(Math.abs(v))}`,
      events: (m.rounds || []).map(r => ({ t: r.t, label: `Round ${r.round} won by ${teamName(r.team)}`, color: teamColor(r.team) })) });
    return { sub: "Total souls of The Hidden King minus The Archmother, every 10 s. Above the line the Hidden King is ahead.", body: h("div", {}, head, tug, chart) };
  });
}
/* Ranked bars across all players with metric toggles, or split by team. */
const COMPARE = [
  ["Hero damage", p => tot("dealt_by_type", p.sid)], ["Damage taken", p => tot("taken_by_type", p.sid)], ["Mitigated", p => tot("mit_by_type", p.sid)],
  ["Healing", p => cumEnd(p.sid, "hero_healing")], ["Objective damage", p => cumEnd(p.sid, "objective_damage")], ["Souls", p => cumEnd(p.sid, "net_worth")],
  ["Last hits", p => cumEnd(p.sid, "last_hits")], ["Healing prevented", p => tot("heal_i_prevented_by_item", p.sid)]];
function tot(g, sid) { return Object.values(seriesFor(g, sid)).reduce((a, arr) => a + arr.reduce((x, y) => x + y, 0), 0); }
function cumEnd(sid, f) { const w = roundWin(); const a = S.match.cumulative[sid]?.[f] || []; return w ? cumAt(sid, f, w[1]) - cumAt(sid, f, w[0]) : (a[a.length - 1] || 0); }
function comparePanel(m) {
  S.cmp ||= { metric: 0, split: false };
  return livePanel("ov:compare", "Team comparison", { wide: true, modes: false }, () => {
    const [label, fn] = COMPARE[S.cmp.metric];
    const rows = m.players.map(p => ({ p, v: fn(p) })).sort((a, b) => b.v - a.v);
    const max = Math.max(1, ...rows.map(r => r.v));
    const ctl = h("div", { class: "pctl", style: "margin-bottom:10px" },
      h("div", { class: "seg", role: "group", "aria-label": "Metric" }, ...COMPARE.map(([l], i) => h("button", { "aria-pressed": String(S.cmp.metric === i), onclick: () => { S.cmp.metric = i; renderMatch(); } }, l))),
      h("div", { class: "seg", role: "group", "aria-label": "Layout" },
        h("button", { "aria-pressed": String(!S.cmp.split), onclick: () => { S.cmp.split = false; renderMatch(); } }, "Ranked"),
        h("button", { "aria-pressed": String(S.cmp.split), onclick: () => { S.cmp.split = true; renderMatch(); } }, "Team vs team")));
    const list = rs => { const g = h("div", { class: "rank" }); rs.forEach((r, i) => g.append(h("span", { class: "n" }, String(i + 1)),
      h("div", { class: "who" }, h("img", { src: heroIcon(r.p.sid) || "", alt: "" }), h("span", {}, r.p.hero, " ", h("span", { class: r.p.sid === m.match.me ? "me" : "muted" }, r.p.sid === m.match.me ? "(you)" : r.p.name))),
      h("div", { class: "bar", style: `width:${(100 * r.v / max).toFixed(1)}%;background:${teamColor(r.p.team)}` }), h("span", { class: "v" }, fmt(r.v)))); return g; };
    const totals = [2, 3].map(t => rows.filter(r => r.p.team === t).reduce((a, r) => a + r.v, 0));
    const body = h("div", {}, ctl, h("div", { class: "headline" },
      h("div", {}, h("b", { class: "t2" }, fmt(totals[0])), `${label}, Hidden King`), h("div", {}, h("b", { class: "t3" }, fmt(totals[1])), `${label}, Archmother`)),
      S.cmp.split ? h("div", { class: "duel" }, list(rows.filter(r => r.p.team === 2)), list(rows.filter(r => r.p.team === 3))) : list(rows));
    return { sub: S.round ? `Round ${S.round} only.` : "Whole match. Pick a round above to compare one round.", body, noZoomHint: true };
  });
}
/* Doorman: every Hotel Guest stay, coloured by how it ended. */
function hotelPanel(m) {
  const stays = (m.hotel || []).filter(s => { const w = roundWin(); return !w || (s.t0 >= w[0] && s.t0 < w[1]); });
  if (!(m.hotel || []).length) return null;
  return livePanel("ov:hotel", "Doorman: Hotel Guest", { wide: true, modes: false }, () => {
    const dur = m.match.duration_s, [lo, hi] = roundWin() || [0, dur], span = hi - lo;
    const OUT = { escaped: ["Escaped", "--good"], late: ["Late check-out", "--bad"], died: ["Died in the hotel", "--other"], ended: ["Ended early", "--brass"] };
    const esc_ = stays.filter(s => s.outcome === "escaped");
    const body = h("div", {},
      h("div", { class: "chips" },
        h("div", {}, h("b", {}, String(stays.length)), stays.length === 1 ? "Guest" : "Guests"),
        h("div", {}, h("b", {}, stays.length ? `${Math.round(100 * esc_.length / stays.length)}%` : "—"), "Escaped in time"),
        h("div", {}, h("b", {}, esc_.length ? `${(esc_.reduce((a, s) => a + s.dur, 0) / esc_.length).toFixed(1)} s` : "—"), "Average time to escape"),
        h("div", {}, h("b", {}, fmtFull(stays.reduce((a, s) => a + s.dmg, 0))), "Hotel Guest damage")),
      h("div", { class: "key" }, ...Object.entries(OUT).map(([k, [l, c]]) => h("span", {}, h("i", { style: `background:${css(c)}` }), l)), h("span", {}, h("i", { style: `background:${css("--ink")};width:2px` }), "Check-out time")));
    const tl = h("div", { class: "hotel" });
    const victims = [...new Set(stays.map(s => s.victim))];
    for (const v of victims) {
      const p = S.players[v]; const lane = h("div", { class: "lane" });
      for (const s of stays.filter(x => x.victim === v)) {
        const left = (s.t0 - lo) / span * 100, w = Math.max(0.4, (s.t1 - s.t0) / span * 100), co = Math.min(100, (s.checkout / (s.t1 - s.t0 || 1)) * 100);
        const bar = h("div", { class: `stay ${s.outcome}`, style: `left:${left.toFixed(2)}%;width:${w.toFixed(2)}%` }, h("span", { class: "co", style: `left:${co.toFixed(1)}%` }));
        bar.addEventListener("mousemove", e => showTip(`<div class="th">${esc(p?.hero || "")} in the Baroness Hotel</div>
          <div class="row"><span></span><span></span><span>Sent in by</span><b>${esc(S.players[s.doorman]?.hero || "Doorman")}</b></div>
          <div class="row"><span></span><span></span><span>Checked in</span><b>${clock(s.t0)}</b></div>
          <div class="row"><span></span><span></span><span>Time inside</span><b>${s.dur.toFixed(1)} s of ${s.checkout} s</b></div>
          <div class="row"><span></span><span></span><span>Outcome</span><b>${OUT[s.outcome][0]}</b></div>
          <div class="row"><span></span><span></span><span>Hotel damage taken</span><b>${fmtFull(s.dmg)}</b></div>`, e));
        bar.addEventListener("mouseleave", hideTip);
        lane.append(bar);
      }
      tl.append(h("div", { class: "ht-row" }, h("div", { class: "who" }, h("img", { src: heroIcon(v) || "", alt: "" }), h("span", {}, p?.hero || v)), lane));
    }
    const axis = h("div", { class: "ht-row", style: "border:none;height:20px" }, h("div"), h("div", { class: "lane small muted" }));
    const step = span > 1500 ? 300 : span > 400 ? 120 : 30;
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) axis.lastChild.append(h("span", { style: `position:absolute;left:${(t - lo) / span * 100}%;transform:translateX(-50%)` }, clock(t)));
    tl.append(axis);
    body.append(stays.length ? tl : h("div", { class: "empty-chart" }, "No Hotel Guest casts in this round."));
    return { sub: "Each bar is one stay in the Baroness Hotel, from check-in to exit. Escaping before check-out time avoids the late fee.", body, noZoomHint: true };
  });
}
/* Shot distance: hero damage by distance between shooter and hit point, with what falloff took away. */
function shotPanel(m) {
  const sh = m.shots; if (!sh || !sh.rows.length) return null;
  S.shot ||= { dir: "dealt", type: "bullet" };
  return livePanel("dmg:shots", `Damage by distance — ${S.players[S.focus]?.hero || ""}`, { wide: true, modes: false }, () => {
    const me = m.players.findIndex(p => p.sid === S.focus), w = roundWin();
    const rows = sh.rows.filter(r => (S.shot.dir === "dealt" ? r[1] === me : r[2] === me) && (S.shot.type === "all" || r[6] === 1) && (!w || (r[0] >= w[0] && r[0] < w[1])));
    const BAND = 2, maxD = Math.max(40, Math.min(80, Math.ceil(Math.max(0, ...rows.map(r => r[3])) / BAND) * BAND));
    const nb = maxD / BAND, land = new Array(nb).fill(0), lost = new Array(nb).fill(0), hits = new Array(nb).fill(0);
    for (const r of rows) { const i = Math.min(nb - 1, Math.floor(r[3] / BAND)); land[i] += r[4]; lost[i] += r[5]; hits[i]++; }
    const wpn = S.shot.dir === "dealt" ? m.shots.weapons?.[S.focus] : null;
    const totL = land.reduce((a, b) => a + b, 0), totF = lost.reduce((a, b) => a + b, 0);
    const sorted = rows.map(r => [r[3], r[4]]).sort((a, b) => a[0] - b[0]); let acc = 0, med = null;
    for (const [d, v] of sorted) { acc += v; if (acc >= totL / 2) { med = d; break; } }
    const beyond = wpn ? rows.filter(r => r[3] > wpn.start_m).reduce((a, r) => a + r[4], 0) : null;
    const ctl = h("div", { class: "pctl", style: "margin-bottom:10px" },
      h("div", { class: "seg", role: "group", "aria-label": "Direction" },
        h("button", { "aria-pressed": String(S.shot.dir === "dealt"), onclick: () => { S.shot.dir = "dealt"; renderMatch(); } }, "Damage dealt"),
        h("button", { "aria-pressed": String(S.shot.dir === "taken"), onclick: () => { S.shot.dir = "taken"; renderMatch(); } }, "Damage taken")),
      h("div", { class: "seg", role: "group", "aria-label": "Damage type" },
        h("button", { "aria-pressed": String(S.shot.type === "bullet"), onclick: () => { S.shot.type = "bullet"; renderMatch(); } }, "Bullets"),
        h("button", { "aria-pressed": String(S.shot.type === "all"), onclick: () => { S.shot.type = "all"; renderMatch(); } }, "All damage")));
    const chips = h("div", { class: "chips" },
      h("div", {}, h("b", {}, med == null ? "—" : `${med.toFixed(0)} m`), "Median distance (by damage)"),
      h("div", {}, h("b", {}, fmtFull(totF)), S.shot.dir === "dealt" ? "Lost to falloff" : "Enemies lost to falloff"),
      h("div", {}, h("b", {}, totL + totF ? `${Math.round(100 * totF / (totL + totF))}%` : "—"), "Share lost to falloff"),
      wpn ? h("div", {}, h("b", {}, totL ? `${Math.round(100 * beyond / totL)}%` : "—"), `Landed beyond ${wpn.start_m.toFixed(0)} m`) : h("div", {}, h("b", {}, String(rows.length)), "Hits"));
    const W = 900, H = 240, L = 48, R = 12, T = 10, B = 26, pw = W - L - R, ph = H - T - B;
    const top = Math.max(1, ...land.map((v, i) => v + lost[i])), bw = pw / nb;
    const x = d => L + d / maxD * pw, y = v => T + ph - v / top * ph;
    const cLand = S.shot.type === "bullet" ? typeColor("Bullet") : css("--brass"), cLost = css("--axis");
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Damage by distance">`;
    for (let k = 0; k <= 4; k++) { const v = top * k / 4, yy = y(v); svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="${css("--grid")}"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" font-size="11" fill="${css("--ink-2")}">${fmt(v)}</text>`; }
    for (let i = 0; i < nb; i++) {
      const x0 = L + i * bw + 1, ww = Math.max(1, bw - 2);
      svg += `<g data-i="${i}"><rect x="${x0}" y="${T}" width="${ww}" height="${ph}" fill="transparent"/>`;
      if (land[i]) svg += `<rect x="${x0}" y="${y(land[i])}" width="${ww}" height="${y(0) - y(land[i])}" fill="${cLand}"/>`;
      if (lost[i]) svg += `<rect x="${x0}" y="${y(land[i] + lost[i])}" width="${ww}" height="${y(land[i]) - y(land[i] + lost[i])}" fill="none" stroke="${cLost}" stroke-dasharray="3 2"/>`;
      svg += `</g>`;
    }
    for (let d = 0; d <= maxD; d += 10) svg += `<text x="${x(d)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="${css("--ink-2")}">${d} m</text>`;
    if (wpn) for (const [d, l] of [[wpn.start_m, "Falloff starts"], [wpn.end_m, `${Math.round(wpn.end_scale * 100)}% damage`]]) if (d <= maxD)
      svg += `<line x1="${x(d)}" x2="${x(d)}" y1="${T}" y2="${T + ph}" stroke="${css("--ink")}" stroke-dasharray="4 3"/><text x="${x(d) + 4}" y="${T + 12}" font-size="11" fill="${css("--ink")}">${l} (${d.toFixed(0)} m)</text>`;
    svg += `</svg>`;
    const chart = h("div", { class: "shot-chart" }); chart.innerHTML = svg;
    chart.addEventListener("mousemove", e => {
      const g = e.target.closest("g[data-i]"); if (!g) { hideTip(); return; } const i = +g.dataset.i;
      showTip(`<div class="th">${i * BAND}–${(i + 1) * BAND} m</div>
        <div class="row"><span></span><span></span><span>Hits</span><b>${hits[i]}</b></div>
        <div class="row"><span></span><span></span><span>Landed</span><b>${fmtFull(land[i])}</b></div>
        <div class="row"><span></span><span></span><span>Lost to falloff</span><b>${fmtFull(lost[i])}</b></div>`, e);
    });
    chart.addEventListener("mouseleave", hideTip);
    const key = h("div", { class: "key" }, h("span", {}, h("i", { style: `background:${cLand}` }), "Landed"), h("span", {}, h("i", { style: `border:1px dashed ${cLost};background:none` }), "Lost to falloff"));
    const body = h("div", {}, ctl, chips, key, rows.length ? chart : h("div", { class: "empty-chart" }, "No hits in this selection."));
    const wName = wpn ? (S.assets.abilities[wpn.weapon]?.name || wpn.weapon) : null;
    return { sub: `Distance from the shooter to where each hit landed, in 2 m bands. ${wName ? `${wName}: full damage to ${wpn.start_m.toFixed(0)} m, down to ${Math.round(wpn.end_scale * 100)}% at ${wpn.end_m.toFixed(0)} m; range items push this out. ` : ""}${S.round ? `Round ${S.round} only.` : "Whole match."}`, body, noZoomHint: true };
  });
}
function renderMatch() {
  hideTip();
  const m = S.match, meta = m.match;
  const main = $("#main"); main.innerHTML = "";
  main.append(marquee(m));
  const tabs = h("div", { class: "tabs", role: "tablist" });
  for (const [id, label] of TABS) tabs.append(h("button", { role: "tab", "aria-selected": String(S.tab === id), onclick: () => { S.tab = id; renderMatch(); } }, label));
  main.append(tabs);
  if (S.tab !== "about") main.append(roster(m));
  const setAll = md => { S.modeOverride = md; for (const k in S.panelState) S.panelState[k].mode = null; renderMatch(); };
  const allMode = S.modeOverride;
  const ctl = h("div", { class: "controls" });
  if (S.tab !== "items" && S.tab !== "about") ctl.append(h("div", { class: "pctl" }, h("span", { class: "muted small" }, "All charts"), h("div", { class: "seg", role: "group", "aria-label": "Set every chart" },
    h("button", { "aria-pressed": String(allMode === "bin"), onclick: () => setAll("bin") }, "Per 10 s"),
    h("button", { "aria-pressed": String(allMode === "cum"), onclick: () => setAll("cum") }, "Running total")),
    Object.values(S.panelState).some(s => s.xr) ? h("button", { class: "ib", onclick: () => { for (const k in S.panelState) S.panelState[k].xr = null; renderMatch(); } }, "Reset all zoom") : null));
  const rl = roundList();
  if (rl.length && S.tab !== "about") {
    const rs = h("div", { class: "seg rounds", role: "group", "aria-label": "Round" },
      h("button", { "aria-pressed": String(!S.round), onclick: () => { S.round = null; renderMatch(); } }, "Whole match"));
    for (const r of rl) rs.append(h("button", { "aria-pressed": String(S.round === r.n), title: `Round ${r.n}: ${clock(r.lo)}–${clock(r.hi)}, won by ${teamName(r.team)}`, onclick: () => { S.round = r.n; renderMatch(); } },
      h("i", { class: "rdot", style: `background:${teamColor(r.team)}` }), `Round ${r.n}`));
    const cur = rl.find(r => r.n === S.round);
    ctl.append(h("div", { class: "pctl" }, h("span", { class: "muted small" }, "Round"), rs,
      cur ? h("span", { class: "small" }, `${clock(cur.lo)} to ${clock(cur.hi)}, won by `, h("b", { style: `color:${teamColor(cur.team)}` }, teamName(cur.team)), ". Every chart and table shows this round only, starting with its buy phase.") : null));
  }
  main.append(ctl);
  const view = h("div", { id: "view" }); main.append(view);
  const fp = S.players[S.focus];
  const ev = killEvents(S.focus);
  const add = el => { if (el) view.append(el); };
  if (S.tab === "overview") {
    add(soulLeadPanel(m));
    add(comparePanel(m));
    add(hotelPanel(m));
    add(playerLinePanel("Net worth", "Souls earned (net worth) per player.", "net_worth"));
    add(playerLinePanel("Hero damage dealt", "Damage to enemy heroes.", "hero_damage"));
    add(playerLinePanel("Damage taken", "Hero damage taken (from hit events).", null, { transform: (v, p) => cumsum(sumGroup("taken_by_type", p.sid)) }));
    add(playerLinePanel("Healing done", "Hero healing given (self + allies).", "hero_healing"));
    add(playerLinePanel("Objective damage", "", "objective_damage"));
    add(playerLinePanel("Last hits", "", "last_hits"));
    add(playerLinePanel("Denies", "", "denies"));
    add(playerLinePanel("Level", "", "level", { counter: false }));
    add(playerLinePanel("Kills + assists", "", "kills", { transform: (v, p) => v.map((k, i) => k + m.cumulative[p.sid].assists[i]) }));
    if (meta.mode !== "street_brawl") add(playerLinePanel("Unspent souls", "Souls in the bank (not yet spent on items).", "souls_unspent", { counter: false }));
    add(livePanel("ov:health", `Health of ${fp.hero}`, { wide: true, modes: false }, pc => {
      const hpd = m.health[S.focus] || [];
      const body = h("div");
      if (hpd.length) body.append(timeChart({ kind: "line", x: hpd.map(r => r[0]), xMax: meta.duration_s, xr: pc.xr, onZoom: pc.onZoom, width: pc.width, height: pc.height(1) || 200, events: ev,
        series: [{ key: "mh", label: "Max health", color: css("--axis"), values: hpd.map(r => r[2]), dash: "4 4" }, { key: "hp", label: "Health", color: css("--good"), values: hpd.map(r => r[1]) }] }));
      return { sub: "Sampled every 2 s. Green dashed lines mark kills, red mark deaths.", body };
    }));
    add(staticPanel(S.round ? `Round ${S.round} scoreboard` : "Scoreboard", S.round ? "This round only, from the replay's hits and counters." : "Valve's final numbers for the match.", () => statsTable(), { wide: true }));
  }
  if (S.tab === "damage") {
    add(breakdownPanel(`Damage dealt by type — ${fp.hero}`, "Hero damage by damage type.", "dealt_by_type", { colorFor: typeColor, events: ev }));
    add(breakdownPanel(`Damage dealt by ability / item — ${fp.hero}`, "Hover a legend entry for the item or ability description.", "dealt_by_source", { events: ev }));
    add(shotPanel(m));
    add(breakdownPanel(`Damage dealt to each enemy — ${fp.hero}`, "", "dealt_to_player", { events: ev }));
    add(breakdownPanel(`Damage to non-heroes by type — ${fp.hero}`, "Troopers, objectives, neutrals, bosses.", "dealt_nonhero_by_type", { colorFor: typeColor }));
    add(breakdownPanel(`Damage taken by type — ${fp.hero}`, "", "taken_by_type", { colorFor: typeColor, events: ev }));
    add(breakdownPanel(`Damage taken from each enemy — ${fp.hero}`, "", "taken_from_player", { events: ev }));
    add(breakdownPanel(`Damage taken by enemy + ability / item — ${fp.hero}`, "Who hit you, and with what.", "taken_by_player_source", { events: ev, wide: true }));
  }
  if (S.tab === "mitigation") {
    add(overlayPanel(`Incoming damage: landed vs mitigated — ${fp.hero}`, "Damage enemies aimed at this player. Solid = got through to health; hatched = stopped by resist, barrier or immunity.", "taken_by_type", "mit_taken_by_dtype", { events: ev }));
    add(overlayPanel(`This player's damage: landed vs mitigated by enemies — ${fp.hero}`, "Solid = landed on enemy heroes; hatched = blocked by their resist, barrier or immunity.", "dealt_by_type", "my_dmg_mitigated_by_dtype", { events: ev }));
    add(perShotPanel(`Per hit: this player's weapons & abilities — ${fp.hero}`, "How much of each hit got through on average, and how much enemies mitigated.", "dealt_by_source", "my_dmg_mitigated_by_my_source", "hits_dealt_by_source"));
    add(perShotPanel(`Per hit: enemy weapons & abilities hitting this player — ${fp.hero}`, "How much of each enemy hit this player mitigated.", "taken_by_player_source", "mit_by_attacker_source", "hits_taken_by_player_source"));
    add(breakdownPanel(`Damage mitigated by type — ${fp.hero}`, "Damage this player didn't take because of resist, barrier or immunity.", "mit_by_type", { colorFor: mitColor, badge: ESTIMATE, events: ev }));
    add(breakdownPanel(`Mitigated by this player's items — ${fp.hero}`, "Which of the player's own items and abilities did the mitigating (resist split by each item's share of that resist; barrier linked to the item or ability that granted it).", "mit_by_victim_item", { badge: ESTIMATE }));
    add(breakdownPanel(`Mitigated, by attacker — ${fp.hero}`, "Whose damage was mitigated.", "mit_by_attacker", { badge: ESTIMATE }));
    add(breakdownPanel(`Enemy debuffs Valve still counts as mitigated — ${fp.hero}`, "Valve counts this player's mitigation at their resist from before enemy debuffs lowered it. Damage that got through because of a debuff is counted as taken and also as mitigated. Estimated from each debuff's listed value.", "mit_shred_counted_by_debuff", { badge: ESTIMATE, emptyText: "No enemy resist debuffs hit this player." }));
    add(breakdownPanel(`Mitigated, by attacker + their ability / item — ${fp.hero}`, "Which enemy ability or item's damage got mitigated.", "mit_by_attacker_source", { badge: ESTIMATE, wide: true }));
    add(breakdownPanel(`This player's damage lost to enemy mitigation, by type — ${fp.hero}`, "The other side: how much of this player's damage enemies blocked.", "my_dmg_mitigated_by_type", { colorFor: mitColor, badge: ESTIMATE }));
    add(breakdownPanel(`This player's damage lost, by enemy — ${fp.hero}`, "", "my_dmg_mitigated_by_enemy", { badge: ESTIMATE }));
    add(breakdownPanel(`This player's damage lost, by enemy + their item — ${fp.hero}`, "Which enemy item blocked this player's damage.", "my_dmg_mitigated_by_enemy_item", { badge: ESTIMATE, wide: true }));
    add(breakdownPanel(`This player's debuffs, counted as enemy mitigation — ${fp.hero}`, "Damage this player's resist debuffs let through. Valve counts it both as damage dealt and as mitigated by the enemy. Estimated from each debuff's listed value.", "my_shred_counted_as_enemy_mit", { badge: ESTIMATE, emptyText: "This player applied no resist debuffs to enemy heroes." }));
  }
  if (S.tab === "healing") {
    add(breakdownPanel(`Healing received by source — ${fp.hero}`, "Items, abilities and regen that healed this player.", "healing_received_by_source", { badge: ESTIMATE, events: ev }));
    add(breakdownPanel(`Healing received by type — ${fp.hero}`, "Active healing vs passive regeneration.", "healing_received_by_kind", { badge: ESTIMATE }));
    add(breakdownPanel(`Healing received from each player — ${fp.hero}`, "", "healing_received_by_healer", { badge: ESTIMATE }));
    add(breakdownPanel(`Healing given to each player — ${fp.hero}`, "", "healing_given_by_target", { badge: ESTIMATE }));
    add(breakdownPanel(`Healing prevented on this player, by anti-heal item — ${fp.hero}`, "Healing this player lost to anti-heal effects, by effect type.", "heal_prevented_on_me_by_item", { badge: ESTIMATE, emptyText: "No healing was prevented on this player." }));
    add(breakdownPanel(`Healing prevented, by enemy — ${fp.hero}`, "", "heal_prevented_on_me_by_player", { badge: ESTIMATE, emptyText: "No healing was prevented on this player." }));
    add(breakdownPanel(`Healing prevented, by enemy + their item — ${fp.hero}`, "", "heal_prevented_on_me_by_player_item", { badge: ESTIMATE, emptyText: "No healing was prevented on this player." }));
    add(breakdownPanel(`Healing prevented, by this player's heal source — ${fp.hero}`, "Which of the player's own heals got cut (split by each source's share of healing in that interval).", "heal_prevented_on_me_by_my_heal_source", { badge: ESTIMATE, emptyText: "No healing was prevented on this player." }));
    add(breakdownPanel(`Healing this player prevented, by item — ${fp.hero}`, "", "heal_i_prevented_by_item", { badge: ESTIMATE, emptyText: "This player prevented no healing." }));
    add(breakdownPanel(`Healing this player prevented, by enemy — ${fp.hero}`, "", "heal_i_prevented_by_victim", { badge: ESTIMATE, emptyText: "This player prevented no healing." }));
  }
  if (S.tab === "cc") {
    const cc3 = { text: "3-min resolution", title: "Valve records crowd control only per reporting interval (about 3 minutes); each interval is spread evenly." };
    const sfx = { tipFmt: v => v.toFixed(1) + " s", yFmt: v => fmt(v) + "s", badge: cc3 };
    add(breakdownPanel(`Crowd control received by type — ${fp.hero}`, "Seconds of each crowd-control effect on this player.", "cc_received_by_type", sfx));
    add(breakdownPanel(`Crowd control received, by enemy — ${fp.hero}`, "", "cc_received_by_player", sfx));
    add(breakdownPanel(`Crowd control applied by type — ${fp.hero}`, "", "cc_applied_by_type", sfx));
    add(breakdownPanel(`Crowd control applied, to each enemy — ${fp.hero}`, "", "cc_applied_to_player", sfx));
  }
  if (S.tab === "items") add(staticPanel("Item timeline", "Every purchase over the match. Faded = sold; blue arrow corner = the moment the item was enhanced (Street Brawl). Hover an icon for its stats at that moment.", () => itemTimeline(), { wide: true }));
  if (S.tab === "about") add(staticPanel("How these numbers are made", "", () => aboutBody(), { wide: true }));
}

function sumGroup(group, sid) { const d = seriesFor(group, sid); const out = new Array(nb()).fill(0); for (const arr of Object.values(d)) arr.forEach((v, i) => out[i] += v); return out; }
const TYPE_COL = { Bullet: "--s4", Spirit: "--s7", Melee: "--s2", Other: "--other" };
const typeColor = k => css(TYPE_COL[k] || "--other");
const MIT_COL = { "Bullet resist": "--s4", "Spirit resist": "--s7", "Melee resist": "--s2", "Barrier": "--s1", "Immunity": "--s3" };
const mitColor = (k, i) => css(MIT_COL[k] || SLOTS[i]);

function roundStatsTable() {
  const m = S.match, w = roundWin(), rows = m.players.slice().sort((a, b) => (a.team === myTeam() ? 0 : 1) - (b.team === myTeam() ? 0 : 1));
  const inR = t => t > w[0] && t <= w[1] + 0.01;
  const tot = (g, sid) => sum(Object.values(seriesFor(g, sid)).map(sum));
  const d = (sid, f) => cumAt(sid, f, w[1]) - cumAt(sid, f, w[0]);
  const cols = [
    ["K/D/A", p => `${m.kills.filter(k => inR(k.t) && k.killer === p.sid).length}/${m.kills.filter(k => inR(k.t) && k.victim === p.sid).length}/${m.kills.filter(k => inR(k.t) && (k.assist || []).includes(p.sid)).length}`],
    ["Souls gained", p => fmtFull(d(p.sid, "net_worth"))], ["Hero dmg", p => fmtFull(tot("dealt_by_type", p.sid))], ["Dmg taken", p => fmtFull(tot("taken_by_type", p.sid))],
    ["Mitigated", p => fmtFull(tot("mit_by_type", p.sid))], ["Healing done", p => fmtFull(d(p.sid, "hero_healing"))], ["Heal prevented", p => fmtFull(tot("heal_i_prevented_by_item", p.sid))],
    ["Heal lost", p => fmtFull(tot("heal_prevented_on_me_by_item", p.sid))], ["Objective dmg", p => fmtFull(d(p.sid, "objective_damage"))], ["Last hits", p => d(p.sid, "last_hits")], ["Level at end", p => cumAt(p.sid, "level", w[1])]];
  const t = h("table", { class: "stats" }, h("tr", {}, h("th", {}, "Player"), ...cols.map(c => h("th", {}, c[0]))));
  for (const p of rows) t.append(h("tr", { class: `${(TEAM[p.team] || {}).cls || ""}${p.sid === m.match.me ? " me" : ""}` }, h("td", {}, h("div", { class: "who-cell" }, h("span", { class: "tm", style: `background:${teamColor(p.team)}` }), h("img", { src: heroIcon(p.sid) || "", alt: "" }), `${p.hero} — ${p.name}`)), ...cols.map(c => h("td", {}, c[1](p)))));
  return h("div", { style: "overflow:auto" }, t);
}
function statsTable() {
  if (roundWin()) return roundStatsTable();
  const m = S.match, rows = m.players.slice().sort((a, b) => (a.team === myTeam() ? 0 : 1) - (b.team === myTeam() ? 0 : 1));
  const cols = [["K/D/A", f => `${f.kills}/${f.deaths}/${f.assists}`], ["Net worth", f => fmtFull(f.net_worth)], ["Hero dmg", f => fmtFull(f.player_damage)], ["Dmg taken", f => fmtFull(f.player_damage_taken)],
    ["Mitigated", f => fmtFull(f.damage_mitigated)], ["Barrier absorbed", f => fmtFull(f.damage_absorbed)], ["Healing", f => fmtFull(f.player_healing)], ["Heal prevented", f => fmtFull(f.heal_prevented)], ["Heal lost", f => fmtFull(f.heal_lost)],
    ["Creep dmg", f => fmtFull(f.creep_damage)], ["Boss dmg", f => fmtFull(f.boss_damage)], ["Denies", f => f.denies], ["Level", f => f.level]];
  const t = h("table", { class: "stats" }, h("tr", {}, h("th", {}, "Player"), ...cols.map(c => h("th", {}, c[0]))));
  for (const p of rows) {
    const f = m.final[p.sid]; if (!f) continue;
    t.append(h("tr", { class: `${(TEAM[p.team] || {}).cls || ""}${p.sid === m.match.me ? " me" : ""}` }, h("td", {}, h("div", { class: "who-cell" }, h("span", { class: "tm", style: `background:${teamColor(p.team)}` }), h("img", { src: heroIcon(p.sid) || "", alt: "" }), `${p.hero} — ${p.name}`)), ...cols.map(c => h("td", {}, c[1](f)))));
  }
  return h("div", { style: "overflow:auto" }, t);
}
function itemTimeline() {
  const m = S.match, wrap = h("div", { class: "timeline" });
  const [lo, hi] = roundWin() || [0, m.match.duration_s], dur = hi - lo;
  const rows = m.players.slice().sort((a, b) => (a.team === myTeam() ? 0 : 1) - (b.team === myTeam() ? 0 : 1));
  for (const p of rows) {
    const lane = h("div", { class: "lane" });
    const its = m.items.filter(it => it.sid === p.sid && it.t >= lo - 0.01 && it.t <= hi + 0.01);
    for (const it of its) {
      const a = S.assets.abilities[it.item] || {};
      if (!a.icon) continue;
      const sold = /sold|sell|removed/i.test(it.event);
      const img = h("span", { class: "eico" + (sold ? " sold" : "") + (it.event === "upgraded" ? " enh" : ""), style: `left:${((it.t - lo) / dur * 100).toFixed(2)}%` }, h("img", { src: a.icon, alt: a.name || it.item }));
      img.addEventListener("mousemove", e => showTip(`<div class="small muted">${clock(it.t)} · ${esc(it.event || "")}</div>` + keyTip(it.item, it.t, p.sid), e, { t: it.t + 0.5, owner: p.sid }));
      img.addEventListener("mouseleave", hideTip);
      lane.append(img);
    }
    const who = h("div", { class: "who" }, h("img", { src: heroIcon(p.sid) || "", alt: "" }), h("span", {}, p.hero, h("span", { class: "muted" }, " " + p.name)));
    who.addEventListener("mousemove", e => showTip(keyTip(p.sid, null), e, { t: null }));
    who.addEventListener("mouseleave", hideTip);
    wrap.append(h("div", { class: "tl-row" }, who, lane));
  }
  const axis = h("div", { class: "tl-row", style: "border:none;height:20px" }, h("div"), h("div", { class: "lane small muted" }));
  const tstep = dur > 1500 ? 300 : dur > 400 ? 120 : 30;
  for (let t = Math.ceil(lo / tstep) * tstep; t <= hi; t += tstep) axis.lastChild.append(h("span", { style: `position:absolute;left:${(t - lo) / dur * 100}%;transform:translateX(-50%)` }, clock(t)));
  wrap.append(axis);
  return wrap;
}
function aboutBody() {
  const q = S.match?.quality || {};
  const pct = v => (100 * (v || 0)).toFixed(0) + "%";
  const rows = Object.entries(q).filter(([, v]) => v && v.valve_total !== undefined).map(([k, v]) =>
    `<tr><td>${esc(k.replaceAll("_", " "))}</td><td>${fmtFull(v.valve_total)}</td><td>${pct(v.timing_exact_key)}</td><td>${pct(v.timing_coarse_key)}</td><td>${pct(v.timing_proxy)}</td><td>${pct(v.timing_uniform)}</td></tr>`).join("");
  return h("div", { class: "about", html: `
  <p><b>Your replay never leaves your computer.</b> This page reads the .dem file in your browser with the open-source <b>@deademx/deadlock</b> parser, inside a background worker. There is no server: the site is a set of static files, and its security policy blocks it from sending data anywhere. Analyzed matches are saved in this browser's own storage (IndexedDB). "Delete all my data" removes them.</p>
  <p>You can check this yourself: open your browser's developer tools, go to the Network tab, and analyze a replay. The only requests are the page's own files.</p>
  <p><b>Where the numbers come from</b></p>
  <ul>
    <li><b>Exact, every tick:</b> net worth, levels, kills, last hits, healing counters, health, items (including when an item was enhanced), and every damage hit with its attacker, ability or item, type and barrier absorbed.</li>
    <li><b>Exact, about every 3 minutes:</b> Valve's own post-match tables stored inside the replay. These cover mitigation by type and by the attacker's ability or item, healing by source, healing prevented by anti-heal items, and crowd control. Each 3-minute window is lined up with the replay using the game's own clock, so its edges are exact. As a check, Valve's damage table in the same post-match data matches the replay's hits to within about 1% in each window.</li>
    <li><b>Exact, every hit:</b> shot distance (from the shooter's position to where the hit landed) and how much damage falloff took (each hit records its falloff multiplier).</li>
    <li><b>Measured, every hit:</b> how much each hit was mitigated. The replay records each hit's damage before the target's resists and what actually landed. That difference decides where Valve's total for each attacker, ability and window goes within the window. Headshots and damage over time are matched to Valve's separate entries for them. Valve counts mitigation at the target's resist from before enemy debuffs lowered it (Spirit Shredder, Mystic Vulnerability and the like). So each hit also carries what those debuffs let through, at each debuff's listed value. Damage Shiv's Bloodletting holds back to take later isn't mitigation, so it's taken off his hits. Totals always come from Valve.</li>
    <li><b>Estimated:</b> which of the target's items or buffs provided the resist. Valve doesn't record this, so it is split by each source's listed resist (hero base, owned items, active buffs such as Fury Trance or Discord). Resist the model can't name shows as unattributed.</li>
  </ul>
  <p>Charts marked <span class="badge">10 s timing estimated</span> use Valve's totals, which are exact for each reporting interval. They are split into 10-second points in proportion to the matching hits, debuff uptime or observed healing in each window. Totals are right; timing inside an interval is the best estimate the replay allows.</p>
  ${rows ? `<table class="stats"><tr><th>Series</th><th>Valve total</th><th>Timed by matching hits</th><th>Timed by same players</th><th>Timed by related activity</th><th>Spread evenly</th></tr>${rows}</table>` : ""}
  <p class="small">Resist split by item uses each item's share of that resist. Barrier is credited to the item or ability that granted it. Healing lost per heal source assumes anti-heal cut each heal source equally. Played time is the replay file's date, so it is when the game ended or when you downloaded the replay. Item names, icons and stats come from game data version ${esc(S.match?.match?.data_version || S.G?.version || "")}; older replays show current names.</p>
  <p class="small">Doorman's Hotel Guest: a stay counts as escaped when the guest left before check-out time. A late check-out is when the timer ran out, which is also when the hotel's Spirit damage lands.</p>
  <p class="small">Open source under the MIT license. Game art, names and text belong to Valve. Not affiliated with Valve.</p>` });
}

// ------------------------------------------------------------------ start
(async () => {
  await gamedata();
  await loadMe();
  await loadIndex();
})();

// dev only: lets the local test harness queue replays without a file picker
if (location.hostname === "127.0.0.1") window.__lab = { enqueue, store, openMatch };
