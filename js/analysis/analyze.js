// Turn extracted replay tables + Valve's post-match tables into the match JSON the UI renders.
// Port of the original Python analyze.py. Valve totals are exact per reporting interval (~3 min);
// they are spread over 10-second bins using individual hits, debuff uptime and observed healing.

const BIN = 10;
const NPC = 'npc';
const TYPE_NAME = { 1: 'Bullet', 2: 'Spirit', 3: 'Melee' };
const MIT_TYPES = {
  Citadel_Graph_Mitigation_BulletResist: 'Bullet resist',
  Citadel_Graph_Mitigation_SpiritResist: 'Spirit resist',
  Citadel_Graph_Mitigation_MeleeResist: 'Melee resist',
  Citadel_Graph_Mitigation_Barrier: 'Barrier',
  Citadel_Graph_Mitigation_Immunity: 'Immunity',
  Citadel_Graph_Mitigation_DamageReduction: 'Damage reduction',
  Citadel_Graph_Mitigation_ItemsAndAbilities: 'Items & abilities',
};
// Valve also reports some abilities as their own mitigation category (e.g. ability_ratking_ratarmor).
// Those keep the ability's key as category and as the "item" that mitigated.
const mitCatOf = src => MIT_TYPES[src] ?? (src.startsWith('Citadel_Graph_Mitigation_') ? src.slice(25).replace(/([a-z])([A-Z])/g, '$1 $2') : src);
const CC_TYPES = {
  Citadel_Graph_CrowdControl_Slow: 'Slow', Citadel_Graph_CrowdControl_Stun: 'Stun', Citadel_Graph_CrowdControl_Root: 'Root',
  Citadel_Graph_CrowdControl_Silence: 'Silence', Citadel_Graph_CrowdControl_Sleep: 'Sleep',
};
const RES_KIND = { 1: 'bullet', 2: 'spirit', 3: 'melee' };
const CAT = { 1: 'Bullet resist', 2: 'Spirit resist', 3: 'Melee resist' };
const CAT_DTYPE = { 'Bullet resist': 'Bullet', 'Spirit resist': 'Spirit', 'Melee resist': 'Melee' };
const IMMUNE_HINT = /immun|invuln|metal_skin|unstoppable|untargetable|ethereal|fortress/i;
// Self buffs that switch on an item/ability's conditional resist (validated hit by hit on local replays).
const ACTIVE_RESIST_BUFF = /^modifier_(fury_trance|discord_aura|unstoppable|warden_riot_protocol_cast_delay)$/;

const zeros = n => new Array(n).fill(0);
const sum = a => a.reduce((x, y) => x + y, 0);
const round1 = x => Math.round(x * 10) / 10;

/** Nested accumulator: acc(key...) -> bins array */
function binMap(nb) {
  const m = new Map();
  return { m, get(key) { let a = m.get(key); if (!a) { a = zeros(nb); m.set(key, a); } return a; } };
}

/**
 * @param {object} raw  from extractReplay()
 * @param {object} pm   from decodePostMatch(): {snapshots, damage, healing, gold_sources, objectives, ...} rows
 * @param {object} G    data/gamedata.json
 * @param {(stage:string)=>void} [onStage]
 */
export function analyzeMatch(raw, pm, G, onStage = () => {}, debug = null) {
  const tr = raw.tickRate || 64;
  const endTick = raw.endTick;
  const endS = endTick / tr;
  const nb = Math.ceil(endS / BIN);
  const sb = raw.gameMode === 4;
  const sids = raw.players.map(p => p.sid);
  const pkey = s => s || NPC;
  const bOf = sec => Math.min(nb - 1, Math.max(0, Math.floor(sec / BIN)));
  const used = new Set();
  const quality = {};

  // -------------------------------------------------- Valve reporting intervals
  onStage('valve');
  const sdm = pm.damage || [];
  const samples = [...new Set(sdm.map(r => r.sample_time_s))].sort((a, b) => a - b);
  const bounds = samples.map(Number);
  const boundSrc = [];
  const sampleSecIndex = new Map(raw.samples.ticks.map((t, i) => [Math.round(t / tr), i]));
  // Valve's post-match clock, checked against its per-hit damage table on 9 local replays (Street Brawl and 6v6):
  // valve seconds = server game time - game start - 3 s. Server tick = replay tick + a constant offset (read from
  // each damage message); paused time is taken out. Older saved data without the clock uses damage counters.
  const clockRows = raw.clock || [];
  const tickOffs = raw.damage.filter(d => d.st != null).map(d => d.st - d.tick).sort((a, b) => a - b);
  const gameStart = clockRows.filter(c => c[1] === 'gameStart').pop()?.[2];
  const pauses = []; { let p0 = null; for (const [t, k, v] of clockRows) if (k === 'paused') { if (v && p0 == null) p0 = t; else if (!v && p0 != null) { pauses.push([p0, t]); p0 = null; } } if (p0 != null) pauses.push([p0, Infinity]); }
  const pausedBefore = t => sum(pauses.map(([a, b]) => Math.max(0, Math.min(t, b) - a)));
  const hasClock = tickOffs.length > 0 && gameStart != null;
  const tickOff = hasClock ? tickOffs[tickOffs.length >> 1] : 0;
  const valveSecOfTick = t => (t + tickOff - pausedBefore(t)) / tr - gameStart - 3;
  const tickOfValveSec = v => { let lo = 0, hi = endTick + tr * 60; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (valveSecOfTick(m) < v) lo = m; else hi = m; } return hi; };
  // Street Brawl: Valve's tables leave out the buy phase and the few seconds after a round is decided.
  const sbStates = clockRows.filter(c => c[1] === 'sbState');
  const inCombat = t => { if (!sb || !sbStates.length) return true; let s = null; for (const c of sbStates) { if (c[0] <= t) s = c[2]; else break; } return s == null || s === 3; };
  for (let i = 0; i < samples.length; i++) {
    if (i === samples.length - 1) { bounds[i] = Math.max(i ? bounds[i - 1] : 0, endS); boundSrc.push('end'); continue; }
    if (hasClock) { bounds[i] = Math.max(i ? bounds[i - 1] : 0, Math.min(endS, tickOfValveSec(samples[i]) / tr)); boundSrc.push('game clock'); continue; }
    const rows = (pm.snapshots || []).filter(r => r.snapshot_time_s === samples[i]);
    const firsts = [];
    for (const r of rows) {
      const target = r.player_damage || 0, sid = String(r.steam_id);
      const arr = raw.samples[sid]?.hero_damage;
      if (!target || !arr) continue;
      const k = arr.findIndex(v => v >= target);
      if (k >= 0) firsts.push(raw.samples.ticks[k] / tr);
    }
    if (firsts.length) { firsts.sort((a, b) => a - b); bounds[i] = Math.max(i ? bounds[i - 1] : 0, Math.min(endS, firsts[firsts.length >> 1])); boundSrc.push('damage counters'); }
    else boundSrc.push('valve clock');
  }
  const ivEdges = [0, ...bounds];
  const ivOf = sec => { for (let i = 0; i < bounds.length; i++) if (sec <= bounds[i]) return i; return Math.max(0, bounds.length - 1); };
  const valveIv = st => { let best = 0, bd = Infinity; samples.forEach((s, k) => { const d = Math.abs(s - st); if (d < bd) { bd = d; best = k; } }); return best; };
  const ivBins = i => { const lo = ivEdges[i], hi = Math.min(ivEdges[i + 1], endS); const out = []; for (let b = bOf(lo); b <= bOf(Math.max(lo, hi - 1e-6)); b++) out.push(b); return out.length ? out : [nb - 1]; };

  // -------------------------------------------------- per-player cumulative counters
  onStage('counters');
  const CUM = ['net_worth', 'ap_net_worth', 'souls_unspent', 'level', 'kills', 'deaths', 'assists', 'last_hits', 'denies', 'hero_damage', 'hero_healing', 'self_healing', 'objective_damage', 'max_health'];
  const cumulative = {};
  for (const sid of sids) {
    cumulative[sid] = {};
    for (const k of CUM) {
      const src = raw.samples[sid]?.[k] || [];
      const out = zeros(nb);
      let last = 0;
      for (let b = 0; b < nb; b++) {
        const sec = Math.min(Math.round(endS), (b + 1) * BIN);
        let i = sampleSecIndex.get(sec);
        for (let d = 1; i == null && d < 3; d++) i = sampleSecIndex.get(sec - d);
        if (i != null && src[i] != null) last = src[i];
        out[b] = last;
      }
      cumulative[sid][k] = out;
    }
  }
  const levelAt = (sid, sec) => { const i = Math.min(raw.samples.ticks.length - 1, Math.max(0, Math.round(sec) - Math.round(raw.samples.ticks[0] / tr))); return raw.samples[sid]?.level?.[i] || 1; };
  const maxHpAt = (sid, sec) => { const i = Math.min(raw.samples.ticks.length - 1, Math.max(0, Math.round(sec) - Math.round(raw.samples.ticks[0] / tr))); return raw.samples[sid]?.max_health?.[i] || 0; };

  // healing received (observed from health increases), per bin
  const healRecv = {};
  for (const sid of sids) {
    const a = zeros(nb);
    (raw.healPerSec[sid] || []).forEach((v, s) => { if (v) a[bOf(s)] += v; });
    healRecv[sid] = a;
  }

  // -------------------------------------------------- modifiers: intervals, stacks, sources
  const mods = raw.modifiers.map(m => ({ ...m, s0: m.t0 / tr, s1: m.t1 / tr }));
  const modsOn = new Map(); // victim -> modifiers
  for (const m of mods) { let l = modsOn.get(m.v); if (!l) modsOn.set(m.v, l = []); l.push(m); }
  for (const l of modsOn.values()) l.sort((a, b) => a.t0 - b.t0);
  const isBarrierAb = ab => !!(ab && G.abilities[ab]?.barrier);
  function barrierSrcAt(vic, tick) {
    let best = null;
    for (const m of modsOn.get(vic) || []) {
      if (m.t0 > tick) break;
      if (isBarrierAb(m.ab) && m.t1 >= tick - 64 * 2) best = m.ab;
    }
    return best || 'unknown_barrier';
  }
  function immuneSrcAt(vic, tick) {
    for (const m of modsOn.get(vic) || []) {
      if (m.t0 > tick) break;
      if (m.t1 >= tick && IMMUNE_HINT.test((m.mod || '') + (m.ab || ''))) return m.ab || m.mod;
    }
    return 'unknown_immunity';
  }
  const stacks = mods.filter(m => m.stacks.length && Math.max(...m.stacks.map(x => x[1])) > 1)
    .map(m => ({ v: m.v, c: m.c, a: m.ab || m.mod, p: [...m.stacks.map(([t, n]) => [round1(t / tr), n]), [round1(m.t1 / tr), 0]] }));

  // -------------------------------------------------- owned items over time (for resist)
  const itemEvents = raw.items.map(i => ({ ...i, sec: i.tick / tr })).sort((a, b) => a.tick - b.tick);
  const ownedTimeline = new Map(); // sid -> [{sec, items:Set}]
  for (const sid of sids) {
    const own = new Set(); const tl = [{ sec: 0, items: new Set() }];
    for (const e of itemEvents) if (e.sid === sid) {
      if (e.event === 'sold') own.delete(e.item); else own.add(e.item);
      tl.push({ sec: e.sec, items: new Set(own) });
    }
    ownedTimeline.set(sid, tl);
  }
  const ownedAt = (sid, sec) => { const tl = ownedTimeline.get(sid) || []; let s = tl[0]?.items || new Set(); for (const x of tl) { if (x.sec <= sec) s = x.items; else break; } return s; };

  /** Resist of `kind` for `vic` at `tick`: {r, parts:{source: share}} (browser model, see Data notes). */
  function resistAt(vic, kind, tick, hpAfter) {
    const sec = tick / tr;
    const pos = {}; let red = 0;
    const p = raw.players.find(x => x.sid === vic);
    const hero = p && G.heroes[String(p.hero_id)];
    const perBoon = hero?.resist_per_boon?.[kind];
    if (perBoon) pos.base_hero = perBoon * Math.max(0, levelAt(vic, sec) - 1);
    const mx = maxHpAt(vic, sec);
    const low = mx > 0 && hpAfter != null && hpAfter / mx < 0.5;
    for (const it of ownedAt(vic, sec)) {
      for (const r of G.abilities[it]?.resist || []) {
        if (r.k !== kind) continue;
        if (!r.intrinsic && !(r.cond && /Below/i.test(r.cond) && low)) continue;
        const v = sb && r.sb != null ? r.sb : r.v;
        if (v > 0) pos[it] = (pos[it] || 0) + v; else red += v;
      }
    }
    for (const m of modsOn.get(vic) || []) {
      if (m.t0 > tick) break;
      if (m.t1 < tick) continue;
      // an item's conditional resist while its own active buff is up (checked against per-hit damage:
      // Fury Trance spirit hits land at 0.57x pre while active vs 0.79x around it; Discord 0.60x)
      if (m.c === vic && m.ab && ACTIVE_RESIST_BUFF.test(m.mod || '')) {
        for (const r of G.abilities[m.ab]?.resist || []) {
          if (r.k !== kind || r.intrinsic || !(r.v > 0)) continue;
          const v = sb && r.sb != null ? r.sb : r.v;
          pos[m.ab] = Math.max(pos[m.ab] || 0, v);
        }
      }
      const mi = G.modifiers[String(m.modId)];
      if (!mi?.resist) continue;
      const cands = mi.resist.filter(r => r.k === kind);
      const r = cands.find(x => x.src === m.ab) || cands[0];
      if (!r) continue;
      if (r.v > 0) pos[m.ab || mi.n] = Math.max(pos[m.ab || mi.n] || 0, r.v); else red += r.v;
    }
    let keep = 1; for (const v of Object.values(pos)) keep *= 1 - Math.min(0.95, v / 100);
    const r = Math.max(-1, Math.min(0.95, (1 - keep) + red / 100));
    return { r, parts: pos, red };
  }
  if (debug) debug.resistAt = resistAt;

  // Enemy debuffs that lower a hero's resist (Spirit Shredder, Mystic Vulnerability, Crushing Fists...).
  // Valve counts mitigation at the resist from before these debuffs, so the damage a debuff lets through is
  // counted both as landed and as mitigated. Checked on 8 replays: each debuff's best fit is its listed
  // value, and adding it takes per-cell mitigation error vs Valve from 28% to 16%.
  const SHRED_MOD = /debuff|reduction|shred|armor|vulnerab|exposure/i, SHRED_SKIP = /proc|aura$|watcher/i;
  const SHRED_LABEL = { bullet: /^Bullet Resist$/i, spirit: /^Spirit Resist$/i };
  const shredCache = new Map();
  function shredOf(m, kind) { // listed resist reduction of one debuff: {f: fraction per stack, maxStacks}
    const key = `${m.modId}|${m.ab}|${kind}`;
    if (shredCache.has(key)) return shredCache.get(key);
    const stats = G.abilities[m.ab]?.stats || [];
    let v = 0;
    if (/headshots_debuff/.test(m.mod || '')) { // Spirit Rend's stacking part ("Spirit Resist on Headshot")
      const s = stats.find(x => x.label.toLowerCase() === `${kind} resist on headshot`);
      if (s && s.value < 0) v = -s.value;
    }
    if (!v) {
      const cands = (G.modifiers[String(m.modId)]?.resist || []).filter(r => r.k === kind && r.v < 0);
      const r = cands.find(x => x.src === m.ab) || cands[0];
      if (r) v = -r.v;
    }
    if (!v) for (const s of stats) if (s.sec !== 'Innate' && SHRED_LABEL[kind].test(s.label) && s.value < 0) v = Math.max(v, -s.value);
    const ms = stats.find(x => /^Max Stacks$/i.test(x.label));
    const out = { f: v / 100, maxStacks: ms ? ms.value : 0 };
    shredCache.set(key, out);
    return out;
  }
  /** Active enemy resist reductions on `vic` for a hit of resist `kind`: [{ab, c, f}] */
  function shredAt(vic, kind, tick) {
    const out = [], seen = new Set();
    for (const m of modsOn.get(vic) || []) {
      if (m.t0 > tick) break;
      if (m.t1 < tick || m.c === vic || !m.ab) continue;
      const mod = m.mod || '';
      if (!SHRED_MOD.test(mod) || SHRED_SKIP.test(mod)) continue;
      const k = `${mod}|${m.ab}`; if (seen.has(k)) continue; // a debuff doesn't stack with itself
      const s = shredOf(m, kind); if (!s.f) continue;
      seen.add(k);
      let st = 1;
      if (s.maxStacks) { for (const [t, n] of m.stacks) { if (t <= tick) st = n || 1; else break; } st = Math.min(s.maxStacks, st); }
      out.push({ ab: m.ab, c: m.c, f: s.f * st });
    }
    return out;
  }
  if (debug) debug.shredAt = shredAt;

  // -------------------------------------------------- Valve's source key for each hit
  // Valve books headshots (X_crit) and secondary parts such as damage over time (X_dot,
  // ability_blood_bomb_bloodspill) as sources of their own. Each hit says whether it was a crit and whether
  // it is a secondary part, which matches Valve's damage table cell by cell (about 1% per interval).
  const valveSrcs = new Set(sdm.map(r => r.source_name));
  const subsOf = new Map();
  for (const s of valveSrcs) for (const b of valveSrcs) if (s !== b && s.startsWith(b + '_')) (subsOf.get(b) || subsOf.set(b, []).get(b)).push(s);
  const vKeyOf = d => {
    const s = d.src, subs = subsOf.get(s);
    if (d.sec && subs) { const o = subs.filter(x => !x.endsWith('_crit')); if (o.includes(s + '_dot')) return s + '_dot'; if (o.length === 1) return o[0]; }
    if (d.crit > 0 && valveSrcs.has(s + '_crit')) return s + '_crit';
    if (!valveSrcs.has(s) && valveSrcs.has(s + '_crit')) return s + '_crit';
    return s;
  };
  const vKeys = raw.damage.map(vKeyOf);
  { // a secondary part Valve names differently (storm cloud strikes -> citadel_ability_gigawatt_lightning_strike):
    // when the attacker has exactly one Valve source with no hits, it is that one
    const hitSrc = new Map(), orphan = new Map();
    raw.damage.forEach((d, i) => { if (d.att) (hitSrc.get(d.att) || hitSrc.set(d.att, new Set()).get(d.att)).add(vKeys[i]); });
    for (const r of sdm) {
      if (r.stat_type !== 'damage' || r.is_category || !r.dealer_steam_id || !r.damage) continue;
      const a = String(r.dealer_steam_id);
      if (!hitSrc.get(a)?.has(r.source_name) && !subsOf.has(r.source_name)) (orphan.get(a) || orphan.set(a, new Set()).get(a)).add(r.source_name);
    }
    raw.damage.forEach((d, i) => {
      if (!d.sec || !d.att || vKeys[i] !== d.src) return;
      const o = orphan.get(d.att); if (o?.size === 1) vKeys[i] = [...o][0];
    });
  }
  const vKeyBase = new Map(); raw.damage.forEach((d, i) => { if (vKeys[i] !== d.src) vKeyBase.set(vKeys[i], d.src); });
  const baseOfVKey = k => vKeyBase.get(k) || k.replace(/_(crit|dot)$/, '');
  // Valve categories named after an ability (ability_ratking_ratarmor...): hits while that ability is up on the victim
  const abilityCats = new Set(sdm.filter(r => r.stat_type === 'unknown_7' && !r.source_name.startsWith('Citadel_Graph_')).map(r => r.source_name));
  const DR_HINT = /damage_reduction/i; // e.g. modifier_citadel_silence_proc_tech_damage_reduction
  const IA_HINT = /parry|riposte|spellbreaker|warp_stone/i;
  function reductionCatAt(vic, tick) {
    for (const m of modsOn.get(vic) || []) {
      if (m.t0 > tick) break;
      if (m.t1 < tick) continue;
      if (m.ab && abilityCats.has(m.ab)) return [m.ab, m.ab];
      if (DR_HINT.test(m.mod || '')) return ['Damage reduction', m.ab || m.mod];
      if (m.c === vic && IA_HINT.test((m.mod || '') + ' ' + (m.ab || ''))) return ['Items & abilities', m.ab || m.mod];
    }
    return null;
  }

  // -------------------------------------------------- damage events
  onStage('damage');
  const dealtType = {}, takenType = {}, dealtSrc = {}, takenSrc = {}, takenFrom = {}, dealtTo = {}, dealtNonhero = {};
  const dealtHits = {}, takenHits = {}, dealtHitsB = {}, takenHitsB = {};
  const nest2 = (obj, a, b) => ((obj[a] ||= {})[b] ||= zeros(nb));
  const mitRows = []; // {mitigator, attacker, src, iv, bin, cat, w, item, dtype}
  const shredCounted = new Map(); // 'victim|caster|ability' -> per-bin shred Valve counts as mitigated (estimate)
  // Shiv's Bloodletting holds back part of each hit and lands it later as its own hits
  // (citadel_ability_shiv_defer_damage, credited to the original attacker). That held-back part shows up as
  // pre - landed on the original hit but Valve doesn't count it as mitigated, so it comes off the weight.
  // Share held back per victim and Valve interval = deferred landed / (deferred + direct landed), measured
  // from the replay (no listed value needed). On 2 Shiv matches this takes his cells from 74% to 24% off.
  const DEFER_SRC = /^citadel_ability_shiv_defer_damage/;
  const deferQ = new Map(); // 'victim|iv' -> share of each hit held back
  {
    const acc = new Map();
    for (const d of raw.damage) {
      if (!d.vic || d.att === d.vic || d.tick > endTick) continue;
      const k = `${d.vic}|${ivOf(d.tick / tr)}`;
      let a = acc.get(k); if (!a) acc.set(k, a = [0, 0]);
      a[DEFER_SRC.test(d.src || '') ? 0 : 1] += d.dmg;
    }
    for (const [k, [def, direct]] of acc) if (def > 0) deferQ.set(k, Math.min(0.9, def / (def + direct)));
  }
  if (debug) debug.deferQ = deferQ;
  raw.damage.forEach((d, di) => {
    if (d.tick > endTick) return;
    const sec = d.tick / tr, b = bOf(sec);
    const att = pkey(d.att), vic = d.vic; // vic null = non-hero
    const typ = TYPE_NAME[d.ctype] || 'Other';
    const dmg = d.dmg, src = d.src;
    const counts = dmg > 0 || d.abs > 0 || d.pre > 0;
    if (att !== NPC && vic && att !== vic) {
      nest2(dealtType, att, typ)[b] += dmg; nest2(dealtSrc, att, src)[b] += dmg; nest2(dealtTo, att, vic)[b] += dmg;
      if (counts) { ((dealtHits[att] ||= {})[src] = (dealtHits[att][src] || 0) + 1); nest2(dealtHitsB, att, src)[b] += 1; }
      used.add(src);
    } else if (att !== NPC && !vic) {
      nest2(dealtNonhero, att, typ)[b] += dmg;
      // Valve also reports what troopers, bosses and objectives mitigated of a hero's damage
      if (inCombat(d.tick)) {
        const iv = ivOf(sec), post = dmg + d.abs, measured = Math.max(0, d.pre - dmg - d.abs);
        const w = measured + 0.02 * post;
        if (w > 0) mitRows.push({ mitigator: NPC, attacker: att, src: vKeys[di], iv, bin: b, cat: CAT[d.ctype] || 'Other', w, item: 'unattributed', dtype: typ });
        if (d.abs > 0) mitRows.push({ mitigator: NPC, attacker: att, src: vKeys[di], iv, bin: b, cat: 'Barrier', w: d.abs, item: 'unattributed', dtype: typ });
      }
    }
    if (vic && att !== vic) {
      nest2(takenType, vic, typ)[b] += dmg; nest2(takenFrom, vic, att)[b] += dmg; nest2(takenSrc, vic, `${att}|${src}`)[b] += dmg;
      if (counts) { const k = `${att}|${src}`; ((takenHits[vic] ||= {})[k] = (takenHits[vic][k] || 0) + 1); nest2(takenHitsB, vic, k)[b] += 1; }
      used.add(src);
      // Valve's tables skip Street Brawl's buy phase and the end of each round: those hits get no Valve share
      if (!inCombat(d.tick)) return;
      const iv = ivOf(sec), post = dmg + d.abs, vsrc = vKeys[di];
      const row = (cat, w, item) => mitRows.push({ mitigator: vic, attacker: att, src: vsrc, iv, bin: b, cat, w, item, dtype: typ });
      if (d.abs > 0) row('Barrier', d.abs, barrierSrcAt(vic, d.tick));
      if (post === 0 && d.pre > 0) { row('Immunity', d.pre, immuneSrcAt(vic, d.tick)); return; }
      const kind = RES_KIND[d.ctype];
      if (kind) {
        const { r, parts } = resistAt(vic, kind, d.tick, d.hp);
        // Weight = what this hit actually lost to the victim (pre - landed - barrier), plus what enemy resist
        // shred let through, which Valve also counts as mitigated (see shredAt). The weights only place Valve's
        // exact cell totals in time; against Valve's cells they are 13% off per cell (24% without shred and Shiv's
        // deferral).
        // NPC hits carry a trooper-vs-hero reduction Valve doesn't count, so they use the resist model.
        // A small landed share keeps every hit of a Valve cell eligible.
        let m;
        if (att !== NPC) {
          const measured = Math.max(0, d.pre - dmg - d.abs);
          let shred = 0;
          for (const x of shredAt(vic, kind === 'spirit' ? 'spirit' : 'bullet', d.tick)) {
            const v = d.pre * x.f; shred += v;
            const k = `${vic}|${x.c}|${x.ab}`; let a = shredCounted.get(k); if (!a) shredCounted.set(k, a = zeros(nb)); a[b] += v;
          }
          const q = DEFER_SRC.test(src || '') ? 0 : deferQ.get(`${vic}|${iv}`) || 0;
          const held = q ? dmg * q / (1 - q) : 0;
          m = (measured - held > 0.5 ? measured - held : 0) + shred + 0.002 * post;
        } else {
          m = (r > 0 && post > 0 ? post * r / (1 - r) : 0) + 0.02 * post;
        }
        if (m > 0) {
          const red = reductionCatAt(vic, d.tick);
          if (red) mitRows.push({ mitigator: vic, attacker: att, src: vsrc, iv, bin: b, cat: red[0], w: m, item: red[1], dtype: typ, extraCat: true });
          const tot = sum(Object.values(parts)) || 1;
          const entries = Object.entries(parts).length ? Object.entries(parts) : [['unattributed', 1]];
          for (const [item, v] of entries) row(CAT[d.ctype], m * v / tot, item);
        }
      }
    }
  });

  // -------------------------------------------------- Valve tables + calibration
  onStage('calibrate');
  function valve(statType, dRole, tRole, srcMap = null) {
    const out = [];
    for (const r of sdm) {
      if (r.stat_type !== statType || r.is_category || !r.damage) continue;
      let src = r.source_name;
      if (srcMap) { if (!(src in srcMap)) continue; src = srcMap[src]; }
      out.push({ [dRole]: r.dealer_steam_id ? String(r.dealer_steam_id) : NPC, [tRole]: r.target_steam_id ? String(r.target_steam_id) : NPC,
        src, iv: valveIv(r.sample_time_s), amt: Number(r.damage) });
    }
    return out;
  }
  function spread(valveRows, evRows, keys, outKeys, name, { weightBins, coarseKeys, by } = {}) {
    const res = binMap(nb);
    const index = ks => { const g = new Map(), w = new Map(); for (const e of evRows) { const k = ks.map(x => e[x]).join('\u0001') + '\u0001' + e.iv; (g.get(k) || g.set(k, []).get(k)).push(e); w.set(k, (w.get(k) || 0) + e.w); } return [g, w]; };
    const [eg, ew] = index(keys);
    const [cg, cw] = coarseKeys ? index(coarseKeys) : [new Map(), new Map()];
    let vt = 0, mt = 0, fbC = 0, fbW = 0, fbU = 0; const per = {};
    for (const r of valveRows) {
      const key = keys.map(x => r[x]).join('\u0001') + '\u0001' + r.iv;
      const amt = r.amt; vt += amt;
      const W = ew.get(key) || 0; mt += W;
      if (by) { const p = per[r[by]] ||= [0, 0]; p[0] += amt; p[1] += W; }
      if (W > 0) { for (const e of eg.get(key)) res.get(outKeys.map(x => e[x]).join('|'))[e.bin] += amt * e.w / W; continue; }
      const ok = outKeys.map(x => r[x] ?? 'unattributed').join('|');
      const ck = coarseKeys ? coarseKeys.map(x => r[x]).join('\u0001') + '\u0001' + r.iv : null;
      if (ck && (cw.get(ck) || 0) > 0) { fbC += amt; for (const e of cg.get(ck)) res.get(ok)[e.bin] += amt * e.w / cw.get(ck); continue; }
      const ws = weightBins ? weightBins(r) : null, bs = ivBins(r.iv);
      const tw = ws ? sum(bs.map(b => ws[b] || 0)) : 0;
      if (tw > 0) { fbW += amt; for (const b of bs) res.get(ok)[b] += amt * (ws[b] || 0) / tw; }
      else { fbU += amt; for (const b of bs) res.get(ok)[b] += amt / bs.length; }
    }
    const v = vt || 1;
    quality[name] = { valve_total: round1(vt), model_total_matched: round1(mt), timing_exact_key: +(1 - (fbC + fbW + fbU) / v).toFixed(3),
      timing_coarse_key: +(fbC / v).toFixed(3), timing_proxy: +(fbW / v).toFixed(3), timing_uniform: +(fbU / v).toFixed(3) };
    if (by) quality[name]['model_vs_valve_by_' + by] = Object.fromEntries(Object.entries(per).map(([k, p]) => [k, [Math.round(p[0]), Math.round(p[1])]]));
    return res.m; // Map 'a|b|c' -> bins
  }
  const takenW = {};
  for (const vic of Object.keys(takenFrom)) { const t = zeros(nb); for (const arr of Object.values(takenFrom[vic])) arr.forEach((v, i) => t[i] += v); takenW[vic] = t; }
  const wTaken = r => {
    if (r.mitigator === NPC) { const per = dealtNonhero[r.attacker]; if (per) { const t = zeros(nb); for (const a of Object.values(per)) a.forEach((v, i) => t[i] += v); return t; } }
    return takenW[r.mitigator];
  };
  // every Valve mitigation category, including ones the replay can't place per hit (damage reduction,
  // items & abilities, ability-named rows); those spread over the pair's mitigated hits
  const vType = valve('unknown_7', 'mitigator', 'attacker').map(r => {
    const cat = mitCatOf(r.src);
    return { ...r, cat, ...(cat === r.src ? { item: r.src } : {}) };
  });
  vType.forEach(r => { if (r.item) used.add(r.item); });
  const mitByTypeItem = spread(vType, mitRows, ['mitigator', 'attacker', 'cat'], ['mitigator', 'attacker', 'cat', 'item'], 'mitigation_by_type', { weightBins: wTaken, coarseKeys: ['mitigator', 'attacker'], by: 'cat' });
  const evSrcMap = new Map();
  for (const e of mitRows) { if (e.extraCat) continue; const k = [e.mitigator, e.attacker, e.src, e.iv, e.bin].join('\u0001'); const x = evSrcMap.get(k); if (x) x.w += e.w; else evSrcMap.set(k, { mitigator: e.mitigator, attacker: e.attacker, src: e.src, disp: baseOfVKey(e.src), iv: e.iv, bin: e.bin, w: e.w }); }
  // Valve lists some damage-over-time parts as their own source (X_dot, ability_blood_bomb_bloodspill) where the
  // replay labels the ticks with the parent ability: match those rows to the parent's hits.
  const evSrcKeys = new Set([...evSrcMap.values()].map(e => [e.mitigator, e.attacker, e.src, e.iv].join('\u0001')));
  const parentSrc = r => {
    let s = r.src;
    while (!evSrcKeys.has([r.mitigator, r.attacker, s, r.iv].join('\u0001')) && s.lastIndexOf('_') > 0) s = s.slice(0, s.lastIndexOf('_'));
    return evSrcKeys.has([r.mitigator, r.attacker, s, r.iv].join('\u0001')) ? s : r.src;
  };
  // Valve keys match the hits' own keys (crit / secondary parts included); shown under the parent ability
  const vSrc = valve('mitigated', 'mitigator', 'attacker').map(r => { const x = { ...r }; x.src = parentSrc(x); x.disp = baseOfVKey(x.src); return x; });
  vSrc.forEach(r => used.add(r.disp));
  if (debug) Object.assign(debug, { mitRows, vSrc, vType, evSrc: [...evSrcMap.values()] });
  const mitBySrc = spread(vSrc, [...evSrcMap.values()], ['mitigator', 'attacker', 'src'], ['mitigator', 'attacker', 'disp'], 'mitigation_by_attacker_source', { weightBins: wTaken, coarseKeys: ['mitigator', 'attacker'] });
  const mitDtRaw = spread(vType, mitRows, ['mitigator', 'attacker', 'cat'], ['mitigator', 'attacker', 'cat', 'dtype'], 'mitigation_by_damage_type', { weightBins: wTaken, coarseKeys: ['mitigator', 'attacker'] });
  const mitDt = new Map();
  for (const [k, arr] of mitDtRaw) {
    let [m, a, c, dt] = k.split('|');
    if (!dt || dt === 'unattributed') dt = CAT_DTYPE[c] || 'Other';
    const kk = [m, a, c, dt].join('|'); const t = mitDt.get(kk) || zeros(nb); arr.forEach((v, i) => t[i] += v); mitDt.set(kk, t);
  }

  // heal prevented: weight = anti-heal debuff uptime x (1 + healing received) in each bin
  onStage('healing');
  const vHp = valve('heal_prevented', 'preventer', 'victim');
  vHp.forEach(r => used.add(r.src));
  const hpEv = [];
  const uniq = new Map(); for (const r of vHp) uniq.set([r.preventer, r.victim, r.src].join('\u0001'), r);
  for (const r of uniq.values()) {
    const up = zeros(nb);
    for (const m of modsOn.get(r.victim) || []) {
      if (m.c !== r.preventer || m.ab !== r.src) continue;
      for (let b = bOf(m.s0); b < nb && b * BIN < m.s1; b++) { const lo = Math.max(m.s0, b * BIN), hi = Math.min(m.s1, (b + 1) * BIN); if (hi > lo) up[b] += hi - lo; }
    }
    up.forEach((u, b) => { if (u > 0) hpEv.push({ preventer: r.preventer, victim: r.victim, src: r.src, iv: ivOf(b * BIN + 0.01), bin: b, w: u * (1 + (healRecv[r.victim]?.[b] || 0)) }); });
  }
  const healPrev = spread(vHp, hpEv, ['preventer', 'victim', 'src'], ['preventer', 'victim', 'src'], 'heal_prevented', { weightBins: r => healRecv[r.victim], coarseKeys: ['victim'] });

  // healing by source: spread by observed healing received
  const vHeal = [];
  for (const r of pm.healing || []) {
    if (!r.amount) continue;
    vHeal.push({ healer: r.healer_steam_id ? String(r.healer_steam_id) : NPC, target: r.target_steam_id ? String(r.target_steam_id) : NPC,
      src: r.source_name, kind: r.stat_type, iv: valveIv(r.interval_end_s), amt: Number(r.amount) });
    used.add(r.source_name);
  }
  const evHeal = []; const hu = new Map();
  for (const r of vHeal) hu.set([r.healer, r.target, r.src, r.kind].join('\u0001'), r);
  for (const r of hu.values()) (healRecv[r.target] || []).forEach((w, b) => { if (w > 0) evHeal.push({ healer: r.healer, target: r.target, src: r.src, kind: r.kind, iv: ivOf(b * BIN + 0.01), bin: b, w }); });
  const healing = spread(vHeal, evHeal, ['healer', 'target', 'src', 'kind'], ['healer', 'target', 'src', 'kind'], 'healing_by_source', { coarseKeys: ['target'] });

  // heal lost split across the victim's own heal sources in the same interval (estimate)
  const healLostOwn = new Map();
  for (const [k, arr] of healPrev) {
    const [, vic] = k.split('|');
    for (let i = 0; i < samples.length; i++) {
      const bs = []; for (let b = 0; b < nb; b++) if (ivOf(b * BIN + BIN / 2) === i && arr[b] > 0) bs.push(b);
      if (!bs.length) continue;
      const srcs = {}; for (const r of vHeal) if (r.target === vic && r.iv === i) srcs[r.src] = (srcs[r.src] || 0) + r.amt;
      const tot = sum(Object.values(srcs));
      for (const b of bs) {
        if (tot > 0) for (const [s, a] of Object.entries(srcs)) { const kk = `${vic}|${s}`; const t = healLostOwn.get(kk) || zeros(nb); t[b] += arr[b] * a / tot; healLostOwn.set(kk, t); }
        else { const kk = `${vic}|unknown`; const t = healLostOwn.get(kk) || zeros(nb); t[b] += arr[b]; healLostOwn.set(kk, t); }
      }
    }
  }

  // crowd control (Valve only, ms -> s, spread evenly)
  const cc = new Map();
  for (const r of valve('unknown_6', 'applier', 'victim', CC_TYPES)) {
    const bs = ivBins(r.iv), k = `${r.applier}|${r.victim}|${r.src}`; const t = cc.get(k) || zeros(nb);
    for (const b of bs) t[b] += r.amt / 1000 / bs.length; cc.set(k, t);
  }

  // -------------------------------------------------- Doorman: Hotel Guest stays
  onStage('doorman');
  const hotelDef = G.abilities.ability_doorman_hotel?.hotel || {};
  const pickV = p => (p ? (sb && p.sb != null ? p.sb : p.v) : null);
  const checkout = pickV(hotelDef.AbilityDuration) || 6.5;
  const hotel = [];
  for (const m of mods) {
    if (m.ab !== 'ability_doorman_hotel' || !/damage_timer/.test(m.mod || '')) continue;
    const dur = m.s1 - m.s0;
    const died = raw.kills.some(k => k.victim === m.v && k.tick >= m.t0 && k.tick <= m.t1 + tr * 0.5);
    const hits = raw.damage.filter(d => d.vic === m.v && d.src === 'ability_doorman_hotel' && d.tick >= m.t0 - tr && d.tick <= m.t1 + tr * 1.5);
    const lateHit = hits.some(d => d.tick >= m.t1 - tr * 0.3);
    const doormanDied = raw.kills.some(k => k.victim === m.c && k.tick >= m.t0 && k.tick <= m.t1);
    let outcome = 'escaped';
    if (died) outcome = 'died';
    else if (dur >= checkout - 0.2 || lateHit) outcome = 'late';
    else if (doormanDied) outcome = 'ended';
    hotel.push({ t0: round1(m.s0), t1: round1(m.s1), dur: +dur.toFixed(2), checkout, victim: m.v, doorman: m.c, outcome, dmg: Math.round(sum(hits.map(h => h.dmg))) });
  }

  // -------------------------------------------------- items, kills, rounds, final numbers
  onStage('series');
  const items = itemEvents.map(e => ({ t: round1(e.sec), sid: e.sid, item: e.item, event: e.event, from: [] }));
  items.forEach(i => used.add(i.item));
  const kills = raw.kills.filter(k => k.tick <= endTick).map(k => ({ t: round1(k.tick / tr), victim: k.victim, killer: k.killer, assist: k.assist }));
  const rounds = [];
  if (sb) {
    raw.rounds.filter(r => r.tick <= endTick).forEach((r, i) => rounds.push({ t: round1(r.tick / tr), round: i + 1, team: r.team, a: r.a, s: r.s }));
    const win = raw.winner;
    if ((win === 2 || win === 3) && (!rounds.length || rounds[rounds.length - 1].t < endS - 1)) {
      const a = rounds.length ? rounds[rounds.length - 1].a : 0, s = rounds.length ? rounds[rounds.length - 1].s : 0;
      rounds.push({ t: round1(endS), round: rounds.length + 1, team: win, a: a + (win === 2 ? 1 : 0), s: s + (win === 3 ? 1 : 0), final: true });
    }
  }
  const snaps = pm.snapshots || [];
  const lastSnap = Math.max(-Infinity, ...snaps.map(r => r.snapshot_time_s));
  const FINAL = ['player_damage', 'player_damage_taken', 'damage_mitigated', 'damage_absorbed', 'absorption_provided', 'heal_prevented', 'heal_lost', 'player_healing', 'self_healing', 'teammate_healing', 'creep_damage', 'boss_damage', 'net_worth', 'kills', 'deaths', 'assists', 'denies', 'level', 'creep_kills'];
  const final = {};
  for (const r of snaps) if (r.snapshot_time_s === lastSnap) final[String(r.steam_id)] = Object.fromEntries(FINAL.map(k => [k, r[k] ?? 0]));
  const gs = pm.gold_sources || [];
  const lastG = Math.max(-Infinity, ...gs.map(r => r.snapshot_time_s));
  const gold = gs.filter(r => r.snapshot_time_s === lastG && r.gold).map(r => ({ sid: String(r.steam_id), src: r.source_name, gold: r.gold }));

  // -------------------------------------------------- output (same schema as the Python version)
  const pack = obj => Object.fromEntries(Object.entries(obj || {}).filter(([, v]) => v.some(x => x)).map(([k, v]) => [k, v.map(round1)]));
  const packAll = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, pack(v)]));
  function nest(map, outer, keyFn) {
    const o = {};
    for (const [k, arr] of map) {
      const parts = k.split('|'); const ok = parts[outer]; const kk = keyFn(parts);
      if (kk == null) continue;
      const t = ((o[ok] ||= {})[kk] ||= zeros(nb)); arr.forEach((v, i) => t[i] += v);
    }
    return packAll(o);
  }
  const series = {
    dealt_by_type: packAll(dealtType), dealt_by_source: packAll(dealtSrc), dealt_to_player: packAll(dealtTo), dealt_nonhero_by_type: packAll(dealtNonhero),
    taken_by_type: packAll(takenType), taken_from_player: packAll(takenFrom), taken_by_player_source: packAll(takenSrc),
    mit_by_type: nest(mitByTypeItem, 0, k => k[2]),
    mit_by_victim_item: nest(mitByTypeItem, 0, k => `${k[3]}|${k[2]}`),
    mit_by_attacker: nest(mitByTypeItem, 0, k => k[1]),
    mit_by_attacker_source: nest(mitBySrc, 0, k => `${k[1]}|${k[2]}`),
    mit_by_attacker_source_only: nest(mitBySrc, 0, k => k[2]),
    mit_taken_by_dtype: nest(mitDt, 0, k => k[3]),
    mit_taken_by_dtype_cat: nest(mitDt, 0, k => `${k[3]}|${k[2]}`),
    my_dmg_mitigated_by_dtype: nest(mitDt, 1, k => (k[0] !== NPC ? k[3] : null)),
    my_dmg_mitigated_by_dtype_cat: nest(mitDt, 1, k => (k[0] !== NPC ? `${k[3]}|${k[2]}` : null)),
    my_dmg_mitigated_by_my_source: nest(mitBySrc, 1, k => (k[0] !== NPC ? k[2] : null)),
    my_dmg_mitigated_by_type: nest(mitByTypeItem, 1, k => k[2]),
    my_dmg_mitigated_by_enemy: nest(mitByTypeItem, 1, k => k[0]),
    my_dmg_mitigated_by_enemy_item: nest(mitByTypeItem, 1, k => `${k[0]}|${k[3]}`),
    mit_shred_counted_by_debuff: nest(shredCounted, 0, k => `${k[1]}|${k[2]}`),
    my_shred_counted_as_enemy_mit: nest(shredCounted, 1, k => `${k[0]}|${k[2]}`),
    heal_prevented_on_me_by_item: nest(healPrev, 1, k => k[2]),
    heal_prevented_on_me_by_player: nest(healPrev, 1, k => k[0]),
    heal_prevented_on_me_by_player_item: nest(healPrev, 1, k => `${k[0]}|${k[2]}`),
    heal_prevented_on_me_by_my_heal_source: nest(healLostOwn, 0, k => k[1]),
    heal_i_prevented_by_item: nest(healPrev, 0, k => k[2]),
    heal_i_prevented_by_victim: nest(healPrev, 0, k => k[1]),
    healing_received_by_source: nest(healing, 1, k => k[2]),
    healing_received_by_kind: nest(healing, 1, k => k[3]),
    healing_received_by_healer: nest(healing, 1, k => k[0]),
    healing_given_by_target: nest(healing, 0, k => k[1]),
    cc_received_by_type: nest(cc, 1, k => k[2]),
    cc_received_by_player: nest(cc, 1, k => k[0]),
    cc_applied_by_type: nest(cc, 0, k => k[2]),
    cc_applied_to_player: nest(cc, 0, k => k[1]),
    hits_dealt_by_source: dealtHits, hits_taken_by_player_source: takenHits,
    hits_dealt_by_source_bins: packAll(dealtHitsB), hits_taken_by_player_source_bins: packAll(takenHitsB),
    heal_received_observed: Object.fromEntries(Object.entries(healRecv).map(([k, v]) => [k, v.map(round1)])),
  };
  for (const grp of Object.values(series)) for (const per of Object.values(grp)) if (per && typeof per === 'object' && !Array.isArray(per)) for (const k of Object.keys(per)) for (const part of k.split('|')) if (!/^\d{15,}$/.test(part)) used.add(part);
  // -------------------------------------------------- shots between heroes (distance + falloff)
  // [t s, attacker #, victim #, distance m, health lost, lost to falloff, citadel type, source #]
  const pIdx = new Map(raw.players.map((p, i) => [p.sid, i]));
  const shotSrc = [], shotSrcIdx = new Map();
  const shots = [];
  for (const d of raw.damage) {
    if (d.tick > endTick || !d.att || !d.vic || d.att === d.vic || d.dist == null) continue;
    if (!shotSrcIdx.has(d.src)) { shotSrcIdx.set(d.src, shotSrc.length); shotSrc.push(d.src); }
    const eff = d.eff > 0 && d.eff < 1 ? d.eff : 1;
    shots.push([round1(d.tick / tr), pIdx.get(d.att), pIdx.get(d.vic), round1(d.dist * 0.0254), d.hl ?? d.dmg, round1(d.pre / eff - d.pre), d.ctype, shotSrcIdx.get(d.src)]);
  }
  const weapons = {};
  for (const p of raw.players) {
    const n = {}; for (const s of shots) if (s[1] === pIdx.get(p.sid) && /weapon/.test(shotSrc[s[7]])) n[shotSrc[s[7]]] = (n[shotSrc[s[7]]] || 0) + 1;
    const w = Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0];
    const f = w && G.abilities[w]?.falloff;
    if (f) weapons[p.sid] = { weapon: w, start_m: round1(f.start * 0.0254), end_m: round1(f.end * 0.0254), end_scale: f.end_scale };
  }
  shotSrc.forEach(s => used.add(s));
  const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return {
    match: {
      id: raw.matchId, mode: sb ? 'street_brawl' : raw.gameMode === 1 ? '6v6' : String(raw.gameMode),
      duration_s: round1(endS), clock: clock(endS), winner: raw.winner, bin_s: BIN, bins: nb,
      valve_sample_times: samples, valve_interval_bounds_s: bounds.map(round1), interval_bound_source: boundSrc,
      me: null, data_version: G.version, analyzed_in: 'browser',
    },
    players: raw.players.map(p => ({ sid: p.sid, name: p.name, hero_id: p.hero_id, hero: G.heroes[String(p.hero_id)]?.name || String(p.hero_id), team: p.team, lane: null })),
    cumulative, health: raw.health, series, items, kills, stacks, rounds, hotel, gold_sources: gold, final,
    shots: { src: shotSrc, rows: shots, weapons },
    quality: { ...quality, resist_model: 'per-hit measured reduction (pre - landed) plus enemy resist shred at listed values, minus damage Shiv\'s Bloodletting deferred, placed in Valve cells; item shares from catalog model (hero base + owned items + active buffs/shreds)' },
    names: [...used].filter(Boolean).sort(),
  };
}
