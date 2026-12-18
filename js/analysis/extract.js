// One streaming pass over a Deadlock replay with @deademx/deadlock.
// Produces raw tables for analyze.js. Runs inside the Web Worker; nothing leaves the browser.

const SAMPLE_TICKS = 64;      // controller counters once per second
const HEALTH_SAMPLE_TICKS = 128; // health chart every 2 s
const ITEM_SCAN_TICKS = 32;    // owned items + enhanced flag twice per second

const CTRL = {
  net_worth: 'm_PlayerDataGlobal.m_iGoldNetWorth',
  ap_net_worth: 'm_PlayerDataGlobal.m_iAPNetWorth',
  souls_unspent: 'm_PlayerDataGlobal.m_iGold',
  level: 'm_PlayerDataGlobal.m_iLevel',
  kills: 'm_PlayerDataGlobal.m_iPlayerKills',
  deaths: 'm_PlayerDataGlobal.m_iDeaths',
  assists: 'm_PlayerDataGlobal.m_iPlayerAssists',
  last_hits: 'm_PlayerDataGlobal.m_iLastHits',
  denies: 'm_PlayerDataGlobal.m_iDenies',
  hero_damage: 'm_PlayerDataGlobal.m_iHeroDamage',
  hero_healing: 'm_PlayerDataGlobal.m_iHeroHealing',
  self_healing: 'm_PlayerDataGlobal.m_iSelfHealing',
  objective_damage: 'm_PlayerDataGlobal.m_iObjectiveDamage',
  max_health: 'm_PlayerDataGlobal.m_iHealthMax',
};
const ABIL_FIELD = i => `m_CCitadelAbilityComponent.m_vecAbilities.${String(i).padStart(4, '0')}`;

/**
 * @param {ReadableStream<Uint8Array>} stream replay bytes
 * @param {{size:number, gamedata:object, onProgress:(p:{phase:string, frac:number})=>void, signal?:AbortSignal}} opt
 */
export async function extractReplay(stream, { size, gamedata, onProgress, signal }) {
  const D = self.deadem.deadlock;
  const G = gamedata;
  const abilityName = id => (id == null ? null : (G.ability_ids[String(id)] || `ability_${id}`));
  const modInfo = id => G.modifiers[String(id)] || null;

  const parser = new D.Parser(new D.ParserConfiguration({ breakInterval: 200 }), D.Logger.NOOP);
  const raw = {
    tickRate: 64, endTick: 0, matchId: null, gameMode: null, winner: null, pausedTicks: 0,
    players: [], samples: { ticks: [] }, health: {}, healPerSec: {}, damage: [], kills: [], rounds: [],
    items: [], modifiers: [], postMatch: null, gameOverTick: null, purchases: [],
    clock: [], // game-rules clock/state changes: [tick, field, value] (Valve's post-match clock is built from these)
  };
  const P = new Map();          // sid -> player record
  const pawnIdx = new Map();    // pawn entity index -> sid
  const pawnHandle = new Map(); // pawn handle -> sid
  const pawnBySid = new Map();  // sid -> pawn entity
  const lastHp = new Map();     // sid -> [hp, max, alive]
  const owned = new Map();      // sid -> Map(subclassId -> upgradeInfo)
  const activeMods = new Map(); // string-table key -> open interval
  const scanned = new Set();    // players whose items were scanned once (first scan = starting items)
  let lastTick = 0;
  let nextSample = 0, nextHealth = 0, nextItems = 0; // tick schedules (some ticks carry no packet)

  const sidOfIdx = idx => (idx == null || idx < 0 ? null : pawnIdx.get(idx) ?? null);
  // World position of an entity: cell * 512 + offset - 32768 (game units, 1 unit = 1 inch).
  const ORG = 'CBodyComponent.m_skeletonInstance.m_vecOrigin.';
  function worldPos(e) {
    if (!e || !e.hasField(ORG + 'm_cellX')) return null;
    const g = k => e.getField(ORG + k);
    return [g('m_cellX') * 512 + g('m_vecX') - 32768, g('m_cellY') * 512 + g('m_vecY') - 32768, g('m_cellZ') * 512 + g('m_vecZ') - 32768];
  }

  function refreshPlayers(demo) {
    for (const c of demo.getEntitiesByClassName('CCitadelPlayerController')) {
      const sid = String(c.getField('m_steamID') ?? '');
      if (!sid || sid === '0') continue;
      let p = P.get(sid);
      const hero = c.getField('m_PlayerDataGlobal.m_nHeroID');
      if (!p) {
        p = { sid, name: c.getField('m_iszPlayerName') || sid, hero_id: hero, team: c.getField('m_iTeamNum') };
        P.set(sid, p); raw.players.push(p);
        raw.health[sid] = []; raw.healPerSec[sid] = []; owned.set(sid, new Map());
        for (const k of Object.keys(CTRL)) (raw.samples[sid] ||= {})[k] = [];
      }
      if (hero) p.hero_id = hero;
      p.team = c.getField('m_iTeamNum') ?? p.team;
      p.ctrl = c;
      const h = c.getField('m_hHeroPawn');
      const pw = h != null ? demo.getEntityByHandle(h) : null;
      if (pw) { pawnIdx.set(pw.index, sid); pawnHandle.set(pw.handle, sid); pawnBySid.set(sid, pw); }
    }
  }

  // ---------------------------------------------------------------- messages
  const MT = D.MessagePacketType;
  parser.registerPostInterceptor(D.InterceptorStage.MESSAGE_PACKET, (dp, mp) => {
    const t = dp.tick;
    if (mp.is(MT.CITADEL_USER_MESSAGE_DAMAGE)) {
      const d = mp.data;
      const att = sidOfIdx(d.entindexAttacker), vic = sidOfIdx(d.entindexVictim);
      // Shot distance: attacker's position now to the hit point (only for hero-involved hits).
      let dist = null;
      if ((att || vic) && d.origin) {
        let a = null;
        try { a = worldPos(parser.getDemo().getEntity(d.entindexAttacker)); } catch { a = null; }
        if (a) dist = Math.round(Math.hypot(a[0] - d.origin.x, a[1] - d.origin.y, a[2] - d.origin.z));
      }
      raw.damage.push({
        tick: t,
        att,
        vic,
        dmg: d.damage || 0,
        // Valve's own damage totals count health actually lost (no overkill on killing blows)
        hl: d.healthLost ?? d.damage ?? 0,
        pre: d.preDamage || 0,     // before the victim's resists, after falloff and crits
        abs: d.damageAbsorbed || 0,
        eff: d.effectiveness ?? 1, // falloff multiplier already applied to pre
        flags: d.flags != null ? String(d.flags) : '0',
        ctype: d.citadelType ?? 0,
        src: abilityName(d.abilityId) || 'unknown_source',
        crit: d.critDamage || 0,
        hp: d.victimHealthNew,
        dist,
        st: d.serverTick ?? null,
        sec: d.isSecondaryStat ? 1 : 0, // Valve books these under a sub-source (X_dot, X_bloodspill...)
        hg: d.hitgroupId ?? -1,
      });
    } else if (mp.is(MT.CITADEL_USER_MESSAGE_HERO_KILLED)) {
      const d = mp.data;
      raw.kills.push({ tick: t, victim: sidOfIdx(d.entindexVictim) || 'npc', killer: sidOfIdx(d.entindexAttacker) || 'npc',
        assist: (d.entindexAssisters || []).map(sidOfIdx).filter(Boolean), ability: abilityName(d.killerAbilityId) });
    } else if (mp.is(MT.CITADEL_USER_MESSAGE_STREET_BRAWL_SCORING)) {
      const d = mp.data;
      raw.rounds.push({ tick: t, team: d.scoringTeam, a: d.amberScore || 0, s: d.sapphireScore || 0 });
    } else if (mp.is(MT.CITADEL_USER_MESSAGE_GAME_OVER)) {
      raw.gameOverTick ??= t; raw.winner = mp.data.winningTeam ?? raw.winner;
    } else if (mp.is(MT.CITADEL_USER_MESSAGE_POST_MATCH_DETAILS)) {
      raw.postMatch = mp.data.matchDetails;
    } else if (mp.is(MT.CITADEL_USER_MESSAGE_ITEM_PURCHASE_NOTIFICATION)) {
      raw.purchases.push({ tick: t, userid: mp.data.userid, item: abilityName(mp.data.abilityId) });
    }
  });

  // ------------------------------------------------------- active modifiers
  parser.registerPostInterceptor(D.InterceptorStage.STRING_TABLE, (dp, _mp, events) => {
    for (const ev of events) {
      const tname = ev.table?.type?.name ?? ev.table?._type?._name;
      if (tname !== 'ActiveModifiers') continue;
      for (const en of ev.entries) {
        const v = en.value;
        if (!v || typeof v !== 'object') continue;
        const key = en.key;
        const open = activeMods.get(key);
        if (v.entryType === 2) { // removed
          if (open && open.serial === v.serialNumber) { open.t1 = dp.tick; activeMods.delete(key); }
          continue;
        }
        if (open && open.serial === v.serialNumber) { // update of a live modifier: track stacks
          const n = v.stackCount || 0;
          if (n !== open.lastStack) { open.stacks.push([dp.tick, n]); open.lastStack = n; }
          continue;
        }
        if (open) { open.t1 = dp.tick; activeMods.delete(key); }
        const victim = pawnHandle.get(v.parent);
        if (!victim) continue; // only modifiers on hero pawns
        const mi = modInfo(v.modifierSubclass);
        const rec = {
          v: victim, c: pawnHandle.get(v.caster) || 'npc', serial: v.serialNumber,
          mod: mi ? mi.n : String(v.modifierSubclass), modId: v.modifierSubclass,
          ab: abilityName(v.abilitySubclass) || (mi && mi.a) || null,
          t0: dp.tick, t1: null, dur: v.duration ?? null, stacks: [], lastStack: v.stackCount || 0,
        };
        if (rec.lastStack) rec.stacks.push([dp.tick, rec.lastStack]);
        activeMods.set(key, rec); raw.modifiers.push(rec);
      }
    }
  });

  // ------------------------------------------------------------ per tick
  // Per-tick reads run once a tick is complete: just before the first packet of the next tick
  // is applied (a tick's entity updates can span several packets).
  let curTick = null;
  parser.registerPreInterceptor(D.InterceptorStage.DEMO_PACKET, dp => {
    if (dp.tick === curTick) return;
    if (curTick != null && curTick >= 0) onTickEnd(curTick);
    curTick = dp.tick;
  });
  const CLOCK = { gameStart: 'm_pGameRules.m_flGameStartTime', paused: 'm_pGameRules.m_bGamePaused', pausedTicks: 'm_pGameRules.m_nTotalPausedTicks',
    state: 'm_pGameRules.m_eGameState', sbState: 'm_pGameRules.m_tStreetBrawl.m_eStreetBrawlState',
    sbStateStart: 'm_pGameRules.m_tStreetBrawl.m_flStreetBrawlStateStartTime', sbNonCombat: 'm_pGameRules.m_tStreetBrawl.m_flStreetBrawlTotalNonCombatTime',
    stateStart: 'm_pGameRules.m_flGameStateStartTime' };
  const clockLast = {};
  let grEnt = null;
  function onTickEnd(t) {
    lastTick = t;
    const demo = parser.getDemo();
    grEnt ||= demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0] || null;
    if (grEnt) for (const [k, f] of Object.entries(CLOCK)) {
      if (!grEnt.hasField(f)) continue;
      const v = grEnt.getField(f);
      if (v !== clockLast[k]) { clockLast[k] = v; raw.clock.push([t, k, typeof v === 'bigint' ? Number(v) : v]); }
    }
    const doSample = t >= nextSample;
    if (doSample || P.size === 0) refreshPlayers(demo);
    const doHealth = t >= nextHealth;
    // healing received from health deltas (every tick)
    for (const [sid, pw] of pawnBySid) {
      const hp = pw.getField('m_iHealth'), mx = pw.getField('m_iMaxHealth'), alive = pw.getField('m_lifeState') === 0;
      const prev = lastHp.get(sid);
      if (prev && alive && prev[2] && hp > prev[0]) {
        const heal = Math.max(0, (hp - prev[0]) - Math.max(0, mx - prev[1]));
        if (heal > 0) { const s = Math.floor(t / 64); const arr = raw.healPerSec[sid]; arr[s] = (arr[s] || 0) + heal; }
      }
      lastHp.set(sid, [hp, mx, alive]);
      if (doHealth) raw.health[sid].push([+((Math.floor(t / HEALTH_SAMPLE_TICKS) * HEALTH_SAMPLE_TICKS) / 64).toFixed(1), alive ? hp : 0, mx]);
    }
    if (doHealth) nextHealth = (Math.floor(t / HEALTH_SAMPLE_TICKS) + 1) * HEALTH_SAMPLE_TICKS;
    if (doSample) {
      nextSample = (Math.floor(t / SAMPLE_TICKS) + 1) * SAMPLE_TICKS;
      raw.samples.ticks.push(Math.floor(t / SAMPLE_TICKS) * SAMPLE_TICKS);
      for (const [sid, p] of P) {
        const s = raw.samples[sid];
        for (const [k, f] of Object.entries(CTRL)) s[k].push(p.ctrl ? (p.ctrl.getField(f) ?? 0) : 0);
      }
    }
    if (t >= nextItems) {
      nextItems = (Math.floor(t / ITEM_SCAN_TICKS) + 1) * ITEM_SCAN_TICKS;
      for (const [sid, pw] of pawnBySid) {
        const now = new Map();
        for (let i = 0; i < 64; i++) {
          const f = ABIL_FIELD(i);
          if (!pw.hasField(f)) break;
          const e = demo.getEntityByHandle(pw.getField(f));
          if (!e || !e.hasField('m_nSubclassID')) continue;
          const name = abilityName(e.getField('m_nSubclassID'));
          if (!name || !(G.abilities[name] && G.abilities[name].kind === 'item')) continue;
          now.set(name, e.getField('m_nUpgradeInfo') || 0);
        }
        const before = owned.get(sid);
        const first = !scanned.has(sid);
        scanned.add(sid);
        for (const [name, ui] of now) {
          const enh = ((ui >> 16) & 2) !== 0;
          if (!before.has(name)) raw.items.push({ tick: t, sid, item: name, event: first ? 'start' : 'purchased' });
          if (enh && !(((before.get(name) || 0) >> 16) & 2)) raw.items.push({ tick: t, sid, item: name, event: 'upgraded' });
        }
        for (const name of before.keys()) if (!now.has(name)) raw.items.push({ tick: t, sid, item: name, event: 'sold' });
        owned.set(sid, now);
      }
    }
  }

  // -------------------------------------------------------- stream + progress
  let read = 0;
  const counted = stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      if (signal?.aborted) { ctl.error(new DOMException('Cancelled', 'AbortError')); return; }
      read += chunk.byteLength;
      onProgress?.({ phase: 'parse', frac: size ? Math.min(1, read / size) : 0 });
      ctl.enqueue(chunk);
    },
  }));
  await parser.parse(counted);
  if (curTick != null && curTick >= 0 && curTick !== lastTick) onTickEnd(curTick);

  const demo = parser.getDemo();
  const gr = demo.getEntitiesByClassName('CCitadelGameRulesProxy')[0];
  if (gr) {
    raw.gameMode = gr.getField('m_pGameRules.m_eGameMode');
    raw.matchId = String(gr.getField('m_pGameRules.m_unMatchID') ?? '');
    raw.winner = raw.winner ?? gr.getField('m_pGameRules.m_iWinningTeam');
    raw.pausedTicks = gr.getField('m_pGameRules.m_nTotalPausedTicks') || 0;
  }
  raw.tickRate = demo.server?._tickRate || 64;
  raw.endTick = raw.gameOverTick || lastTick;
  for (const m of raw.modifiers) { if (m.t1 == null) m.t1 = lastTick; delete m.lastStack; delete m.serial; }
  for (const p of raw.players) delete p.ctrl;
  return raw;
}
