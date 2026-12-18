// Deadlock post-match details decoder.
//
// Decodes the bytes of CCitadelUserMsg_PostMatchDetails.match_details (field 1),
// a serialized CMsgMatchMetaDataContents, into plain row objects matching the
// six tables of boon's `Demo.summary()` (boon 0.19, crates/boon-python/src/datasets.rs):
// snapshots, gold_sources, last_hits, objectives, damage, healing.
//
// Proto source: Valve's citadel_gcmessages_common.proto, as vendored in boon-proto
// (github.com/pnxenopoulos/boon, crates/boon-proto/proto, tag boon-python-v0.19.0;
// same as SteamDatabase/GameTracking-Deadlock). Field numbers used:
//
//   CMsgMatchMetaDataContents      2 match_info
//   .MatchInfo                     1 duration_s, 2 match_outcome (enum), 3 winning_team (enum),
//                                  4 players, 5 start_time, 6 match_id (uint64), 9 game_mode (enum),
//                                  10 match_mode (enum), 11 objectives, 13 damage_matrix
//   .Players                       1 account_id, 2 player_slot, 5 stats, 6 team (enum), 8 kills,
//                                  9 deaths, 10 assists, 11 net_worth, 12 hero_id, 13 last_hits,
//                                  14 denies, 17 assigned_lane, 18 level, 23 abandon_match_time_s
//   .PlayerStats                   1 time_stamp_s, 2 net_worth, 14 kills, 15 deaths, 16 assists,
//                                  17 creep_kills, 18 neutral_kills, 20 creep_damage, 21 player_damage,
//                                  22 neutral_damage, 23 boss_damage, 24 denies, 25 player_healing,
//                                  27 self_healing, 28 player_damage_taken, 34 damage_absorbed,
//                                  35 absorption_provided, 38 heal_prevented, 39 heal_lost,
//                                  40 gold_sources, 42 damage_mitigated, 43 level,
//                                  44 player_barriering, 45 teammate_healing, 47 self_damage
//   .GoldSource                    1 source (EGoldSource), 2 kills, 3 damage, 4 gold, 5 gold_orbs
//   .Objective                     2 destroyed_time_s, 4 creep_damage, 6 player_damage,
//                                  8 first_damage_time_s, 9 team_objective_id (enum), 10 team (enum),
//                                  11 player_spirit_damage
//   CMsgMatchPlayerDamageMatrix    1 damage_dealers, 2 sample_time_s (packed), 3 source_details
//   .DamageDealer                  1 dealer_player_slot, 2 damage_sources
//   .DamageSource                  2 damage_to_players, 4 source_details_index
//   .DamageToPlayer                1 target_player_slot, 2 damage (packed, cumulative)
//   .SourceDetails                 1 stat_type (packed EStatType), 2 source_name
//
// Enums: EStatType 0 damage, 1 healing, 2 heal_prevented, 3 mitigated, 4 lethal, 5 regen,
// 6 crowd control (labelled "unknown_6" like boon), 7 mitigated by source ("unknown_7").
// EGoldSource 1..13 (k_ePlayers .. k_eItemGooseEgg). ECitadelLobbyTeam 0, 1, 16.
// ECitadelTeamObjective 0..15.
//
// Value conventions (match boon's DataFrames):
//   - Steam IDs are decimal strings (64-bit values do not fit a JS number); null when unknown.
//   - Counters boon leaves nullable are null when the field is absent; the rest default to 0.
//   - match_id is a decimal string.
//   - Rows are in boon's order; healing and gold_sources are sorted as boon sorts them.

const STEAM_ID_BASE = 76561197960265728n;

const STAT_TYPE_LABELS = ['damage', 'healing', 'heal_prevented', 'mitigated', 'lethal', 'regen'];

const GOLD_SOURCE_NAMES = {
  1: 'k_ePlayers',
  2: 'k_eLaneCreeps',
  3: 'k_eNeutrals',
  4: 'k_eBosses',
  5: 'k_eTreasure',
  6: 'k_eAssists',
  7: 'k_eDenies',
  8: 'k_eTeamBonus',
  9: 'k_eAbilityAssassinate',
  10: 'k_eItemTrophyCollector',
  11: 'k_eItemCultistSacrifice',
  12: 'k_eBreakable',
  13: 'k_eItemGooseEgg',
};

// ---------------------------------------------------------------------------
// Protobuf wire-format reader
// ---------------------------------------------------------------------------

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LEN = 2;
const WIRE_START_GROUP = 3;
const WIRE_END_GROUP = 4;
const WIRE_FIXED32 = 5;

class Reader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.buf = bytes;
    this.pos = start;
    this.end = end;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  fail(message) {
    throw new Error(`postmatch: ${message} at byte ${this.pos}`);
  }

  // Low 32 bits of a varint of up to 10 bytes, as an unsigned number.
  uint32() {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) this.fail('truncated varint');
      const b = this.buf[this.pos++];
      if (shift < 32) result |= (b & 0x7f) << shift;
      shift += 7;
      if (b < 0x80) return result >>> 0;
    }
    this.fail('varint too long');
  }

  int32() {
    return this.uint32() | 0;
  }

  uint64() {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) this.fail('truncated varint');
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      shift += 7n;
      if (b < 0x80) return BigInt.asUintN(64, result);
    }
    this.fail('varint too long');
  }

  int64() {
    return BigInt.asIntN(64, this.uint64());
  }

  sint32() {
    const n = this.uint32();
    return (n >>> 1) ^ -(n & 1);
  }

  bool() {
    return this.uint64() !== 0n;
  }

  fixed32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  float() {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  fixed64() {
    this.need(8);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  double() {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  need(n) {
    if (this.pos + n > this.end) this.fail('truncated field');
  }

  // Returns [start, end] of a length-delimited payload and advances past it.
  span() {
    const len = this.uint32();
    const start = this.pos;
    if (start + len > this.end) this.fail('length-delimited field overruns its message');
    this.pos = start + len;
    return [start, start + len];
  }

  skip(wire, fieldNo) {
    switch (wire) {
      case WIRE_VARINT:
        this.uint64();
        break;
      case WIRE_FIXED64:
        this.need(8);
        this.pos += 8;
        break;
      case WIRE_LEN:
        this.span();
        break;
      case WIRE_FIXED32:
        this.need(4);
        this.pos += 4;
        break;
      case WIRE_START_GROUP:
        for (;;) {
          const tag = this.uint32();
          const w = tag & 7;
          if (w === WIRE_END_GROUP) {
            if (tag >>> 3 !== fieldNo) this.fail('mismatched end group');
            return;
          }
          this.skip(w, tag >>> 3);
        }
      default:
        this.fail(`unsupported wire type ${wire}`);
    }
  }
}

// Scalar type -> [expected wire type, read function].
const SCALARS = {
  uint32: [WIRE_VARINT, (r) => r.uint32()],
  int32: [WIRE_VARINT, (r) => r.int32()],
  enum: [WIRE_VARINT, (r) => r.int32()],
  sint32: [WIRE_VARINT, (r) => r.sint32()],
  uint64: [WIRE_VARINT, (r) => r.uint64()],
  int64: [WIRE_VARINT, (r) => r.int64()],
  bool: [WIRE_VARINT, (r) => r.bool()],
  fixed32: [WIRE_FIXED32, (r) => r.fixed32()],
  float: [WIRE_FIXED32, (r) => r.float()],
  fixed64: [WIRE_FIXED64, (r) => r.fixed64()],
  double: [WIRE_FIXED64, (r) => r.double()],
};

const textDecoder = new TextDecoder('utf-8');

// Decode one message into `out` with protobuf merge semantics: singular scalars
// take the last value, repeated fields append (packed or unpacked), and a
// singular embedded message that appears again is merged into the first.
// Absent fields stay undefined. Unknown fields are skipped.
function decodeInto(reader, end, schema, out) {
  while (reader.pos < end) {
    const tag = reader.uint32();
    const fieldNo = tag >>> 3;
    const wire = tag & 7;
    if (fieldNo === 0) reader.fail('field number 0');
    const field = schema[fieldNo];
    if (!field) {
      reader.skip(wire, fieldNo);
      continue;
    }
    const [name, type, repeated] = field;
    if (typeof type === 'object') {
      if (wire !== WIRE_LEN) reader.fail(`field ${name}: expected a message`);
      const [start, stop] = reader.span();
      const sub = new Reader(reader.buf, start, stop);
      if (repeated) {
        const msg = {};
        decodeInto(sub, stop, type, msg);
        (out[name] ??= []).push(msg);
      } else {
        decodeInto(sub, stop, type, (out[name] ??= {}));
      }
      continue;
    }
    if (type === 'string' || type === 'bytes') {
      if (wire !== WIRE_LEN) reader.fail(`field ${name}: expected length-delimited`);
      const [start, stop] = reader.span();
      const raw = reader.buf.subarray(start, stop);
      const value = type === 'string' ? textDecoder.decode(raw) : raw.slice();
      if (repeated) (out[name] ??= []).push(value);
      else out[name] = value;
      continue;
    }
    const [scalarWire, read] = SCALARS[type];
    if (repeated && wire === WIRE_LEN) {
      const [start, stop] = reader.span();
      const packed = new Reader(reader.buf, start, stop);
      const list = (out[name] ??= []);
      while (packed.pos < stop) list.push(read(packed));
      continue;
    }
    if (wire !== scalarWire) reader.fail(`field ${name}: wire type ${wire} does not match ${type}`);
    const value = read(reader);
    if (repeated) (out[name] ??= []).push(value);
    else out[name] = value;
  }
  if (reader.pos !== end) reader.fail('message overran its length');
  return out;
}

function decodeMessage(bytes, schema) {
  const reader = new Reader(bytes);
  return decodeInto(reader, bytes.length, schema, {});
}

// ---------------------------------------------------------------------------
// Schema (field number -> [name, type, repeated])
// ---------------------------------------------------------------------------

const GoldSource = {
  1: ['source', 'enum'],
  2: ['kills', 'uint32'],
  3: ['damage', 'uint32'],
  4: ['gold', 'uint32'],
  5: ['gold_orbs', 'uint32'],
};

const PlayerStats = {
  1: ['time_stamp_s', 'uint32'],
  2: ['net_worth', 'uint32'],
  14: ['kills', 'uint32'],
  15: ['deaths', 'uint32'],
  16: ['assists', 'uint32'],
  17: ['creep_kills', 'uint32'],
  18: ['neutral_kills', 'uint32'],
  20: ['creep_damage', 'uint32'],
  21: ['player_damage', 'uint32'],
  22: ['neutral_damage', 'uint32'],
  23: ['boss_damage', 'uint32'],
  24: ['denies', 'uint32'],
  25: ['player_healing', 'uint32'],
  27: ['self_healing', 'uint32'],
  28: ['player_damage_taken', 'uint32'],
  34: ['damage_absorbed', 'uint32'],
  35: ['absorption_provided', 'uint32'],
  38: ['heal_prevented', 'uint32'],
  39: ['heal_lost', 'uint32'],
  40: ['gold_sources', GoldSource, true],
  42: ['damage_mitigated', 'uint32'],
  43: ['level', 'uint32'],
  44: ['player_barriering', 'uint32'],
  45: ['teammate_healing', 'uint32'],
  47: ['self_damage', 'uint32'],
};

const Players = {
  1: ['account_id', 'uint32'],
  2: ['player_slot', 'uint32'],
  5: ['stats', PlayerStats, true],
  6: ['team', 'enum'],
  8: ['kills', 'uint32'],
  9: ['deaths', 'uint32'],
  10: ['assists', 'uint32'],
  11: ['net_worth', 'uint32'],
  12: ['hero_id', 'uint32'],
  13: ['last_hits', 'uint32'],
  14: ['denies', 'uint32'],
  17: ['assigned_lane', 'uint32'],
  18: ['level', 'uint32'],
  23: ['abandon_match_time_s', 'uint32'],
};

const Objective = {
  2: ['destroyed_time_s', 'uint32'],
  4: ['creep_damage', 'uint32'],
  6: ['player_damage', 'uint32'],
  8: ['first_damage_time_s', 'uint32'],
  9: ['team_objective_id', 'enum'],
  10: ['team', 'enum'],
  11: ['player_spirit_damage', 'uint32'],
};

const DamageToPlayer = {
  1: ['target_player_slot', 'uint32'],
  2: ['damage', 'uint32', true],
};

const DamageSource = {
  2: ['damage_to_players', DamageToPlayer, true],
  4: ['source_details_index', 'uint32'],
};

const DamageDealer = {
  1: ['dealer_player_slot', 'uint32'],
  2: ['damage_sources', DamageSource, true],
};

const SourceDetails = {
  1: ['stat_type', 'enum', true],
  2: ['source_name', 'string', true],
};

const DamageMatrix = {
  1: ['damage_dealers', DamageDealer, true],
  2: ['sample_time_s', 'uint32', true],
  3: ['source_details', SourceDetails],
};

const MatchInfo = {
  1: ['duration_s', 'uint32'],
  2: ['match_outcome', 'enum'],
  3: ['winning_team', 'enum'],
  4: ['players', Players, true],
  5: ['start_time', 'uint32'],
  6: ['match_id', 'uint64'],
  9: ['game_mode', 'enum'],
  10: ['match_mode', 'enum'],
  11: ['objectives', Objective, true],
  13: ['damage_matrix', DamageMatrix],
};

const MatchMetaDataContents = {
  2: ['match_info', MatchInfo],
};

// ---------------------------------------------------------------------------
// Table builders (ports of boon's build_*_frame functions)
// ---------------------------------------------------------------------------

const opt = (v) => (v === undefined ? null : v);
const or0 = (v) => (v === undefined ? 0 : v);
// prost enum getters fall back to the declared default for unknown values.
const enumOr = (v, valid, fallback) => (v !== undefined && valid.has(v) ? v : fallback);
const LOBBY_TEAMS = new Set([0, 1, 16]);
const TEAM_OBJECTIVES = new Set(Array.from({ length: 16 }, (_, i) => i));

function steamLookup(steamIds) {
  if (steamIds == null) {
    return (accountId) =>
      accountId === undefined || accountId === 0 ? null : String(STEAM_ID_BASE + BigInt(accountId));
  }
  // Like boon: key the replay roster by the low 32 bits of each Steam ID.
  const byAccount = new Map();
  for (const id of steamIds) {
    const big = BigInt(id);
    const account = Number(BigInt.asUintN(32, big));
    if (account !== 0) byAccount.set(account, String(BigInt.asUintN(64, big)));
  }
  return (accountId) => (accountId === undefined ? null : byAccount.get(accountId) ?? null);
}

function buildSnapshots(info, steamOf) {
  const times = new Set();
  for (const player of info.players ?? []) {
    for (const stats of player.stats ?? []) times.add(or0(stats.time_stamp_s));
  }
  const sorted = [...times].sort((a, b) => a - b);
  const rows = [];
  for (const time of sorted) {
    for (const player of info.players ?? []) {
      const stats = (player.stats ?? []).find((s) => or0(s.time_stamp_s) === time);
      if (!stats) continue;
      const gold = new Map();
      for (const g of stats.gold_sources ?? []) {
        if (g.source !== undefined && !gold.has(g.source)) gold.set(g.source, g);
      }
      const goldOf = (id) => or0(gold.get(id)?.gold);
      const orbsOf = (id) => or0(gold.get(id)?.gold_orbs);
      rows.push({
        snapshot_time_s: time,
        steam_id: steamOf(player.account_id),
        hero_id: or0(player.hero_id),
        creep_damage: opt(stats.creep_damage),
        neutral_damage: opt(stats.neutral_damage),
        boss_damage: opt(stats.boss_damage),
        self_damage: opt(stats.self_damage),
        player_damage_taken: opt(stats.player_damage_taken),
        player_healing: opt(stats.player_healing),
        barrier_absorption: opt(stats.player_barriering),
        teammate_healing: opt(stats.teammate_healing),
        self_healing: opt(stats.self_healing),
        damage_mitigated: opt(stats.damage_mitigated),
        damage_absorbed: opt(stats.damage_absorbed),
        absorption_provided: opt(stats.absorption_provided),
        heal_prevented: opt(stats.heal_prevented),
        heal_lost: opt(stats.heal_lost),
        kills: or0(stats.kills),
        deaths: or0(stats.deaths),
        assists: or0(stats.assists),
        net_worth: or0(stats.net_worth),
        denies: or0(stats.denies),
        level: or0(stats.level),
        lane: or0(player.assigned_lane),
        creep_kills: or0(stats.creep_kills),
        neutral_kills: or0(stats.neutral_kills),
        player_damage: or0(stats.player_damage),
        player_gold: goldOf(1),
        player_orbs: orbsOf(1),
        lane_creep_gold: goldOf(2),
        lane_creep_orbs: orbsOf(2),
        neutral_creep: goldOf(3),
        neutral_creep_orbs: orbsOf(3),
        boss_gold: goldOf(4),
        boss_orbs: orbsOf(4),
        treasure_gold: goldOf(5),
        treasure_orbs: orbsOf(5),
        denies_gold: goldOf(7),
        denies_orbs: orbsOf(7),
        team_bonus_gold: goldOf(8),
        team_bonus_orbs: orbsOf(8),
        breakable_gold: goldOf(12),
        breakable_orbs: orbsOf(12),
        assassinate_gold: goldOf(9),
        assassinate_orbs: orbsOf(9),
        trophy_collector_gold: goldOf(10),
        trophy_collector_orbs: orbsOf(10),
        cultist_sacrifice_gold: goldOf(11),
        cultist_sacrifice_orbs: orbsOf(11),
        unknown_gold: goldOf(13),
        unknown_orbs: orbsOf(13),
        assists_gold: goldOf(6),
        assists_orbs: orbsOf(6),
      });
    }
  }
  return rows;
}

function buildLastHits(info, steamOf) {
  return (info.players ?? []).map((player) => ({
    steam_id: steamOf(player.account_id),
    hero_id: or0(player.hero_id),
    last_hits: or0(player.last_hits),
  }));
}

function buildObjectives(info) {
  return (info.objectives ?? []).map((obj) => ({
    team_objective_id: enumOr(obj.team_objective_id, TEAM_OBJECTIVES, 0),
    team: enumOr(obj.team, LOBBY_TEAMS, 0),
    destroyed_time_s: opt(obj.destroyed_time_s),
    first_damage_time_s: opt(obj.first_damage_time_s),
    creep_damage: or0(obj.creep_damage),
    player_damage: or0(obj.player_damage),
    player_spirit_damage: or0(obj.player_spirit_damage),
  }));
}

function statTypeLabel(statType) {
  return STAT_TYPE_LABELS[statType] ?? `unknown_${statType}`;
}

// Valve category sources (Bullet, Ability, Melee, Misc, UnknownAbility) are
// capitalized and have no underscore; specific sources are snake_case.
function isCategorySource(name) {
  if (name.length === 0) return false;
  const first = String.fromCodePoint(name.codePointAt(0));
  return first !== first.toLowerCase() && first === first.toUpperCase() && !name.includes('_');
}

function buildDamage(info, steamOf) {
  const slotToHero = new Map();
  const slotToSteam = new Map();
  for (const player of info.players ?? []) {
    if (player.player_slot === undefined) continue;
    slotToHero.set(player.player_slot, or0(player.hero_id));
    const steam = steamOf(player.account_id);
    if (steam !== null) slotToSteam.set(player.player_slot, steam);
  }
  const rows = [];
  const matrix = info.damage_matrix;
  if (!matrix) return rows;

  const times = matrix.sample_time_s ?? [];
  const n = times.length;
  for (let i = 1; i < n; i++) {
    if (!(times[i - 1] < times[i])) {
      throw new Error('postmatch: damage matrix sample times are not strictly increasing');
    }
  }
  const names = matrix.source_details?.source_name ?? [];
  const stats = matrix.source_details?.stat_type ?? [];

  for (const dealer of matrix.damage_dealers ?? []) {
    const dslot = or0(dealer.dealer_player_slot);
    const dealerHero = slotToHero.get(dslot) ?? null;
    const dealerSteam = slotToSteam.get(dslot) ?? null;
    for (const source of dealer.damage_sources ?? []) {
      const idx = or0(source.source_details_index);
      const name = names[idx] ?? '';
      const category = isCategorySource(name);
      const stat = statTypeLabel(stats[idx] ?? 0);
      for (const dtp of source.damage_to_players ?? []) {
        const tslot = or0(dtp.target_player_slot);
        const targetHero = slotToHero.get(tslot) ?? null;
        const targetSteam = slotToSteam.get(tslot) ?? null;
        const arr = dtp.damage ?? [];
        // Cumulative arrays cover the last arr.length samples.
        const start = n - arr.length;
        if (start < 0) throw new Error('postmatch: damage matrix has more values than sample times');
        let prev = 0;
        for (let k = 0; k < arr.length; k++) {
          const index = start + k;
          const cumulative = arr[k];
          rows.push({
            dealer_steam_id: dealerSteam,
            target_steam_id: targetSteam,
            dealer_hero_id: dealerHero,
            target_hero_id: targetHero,
            source_name: name,
            is_category: category,
            stat_type: stat,
            sample_time_s: times[index],
            damage: cumulative > prev ? cumulative - prev : 0,
            total: cumulative,
            interval_start_s: index === 0 ? 0 : times[index - 1],
          });
          prev = cumulative;
        }
      }
    }
  }
  return rows;
}

// Polars-style ascending order with nulls first.
function cmpNullable(a, b, cmp) {
  if (a === null) return b === null ? 0 : -1;
  if (b === null) return 1;
  return cmp(a, b);
}
const cmpNum = (a, b) => a - b;
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Decimal u64 strings: shorter is smaller, equal length compares lexically.
const cmpSteam = (a, b) => a.length - b.length || cmpStr(a, b);

function sortRows(rows, keys) {
  return rows.sort((x, y) => {
    for (const [key, cmp] of keys) {
      const c = cmpNullable(x[key], y[key], cmp);
      if (c !== 0) return c;
    }
    return 0;
  });
}

function buildHealing(damageRows) {
  const rows = [];
  for (const r of damageRows) {
    if (r.is_category || (r.stat_type !== 'healing' && r.stat_type !== 'regen')) continue;
    rows.push({
      interval_start_s: r.interval_start_s,
      interval_end_s: r.sample_time_s,
      healer_steam_id: r.dealer_steam_id,
      healer_hero_id: r.dealer_hero_id,
      target_steam_id: r.target_steam_id,
      target_hero_id: r.target_hero_id,
      source_name: r.source_name,
      stat_type: r.stat_type,
      amount: r.damage,
      total: r.total,
    });
  }
  return sortRows(rows, [
    ['interval_end_s', cmpNum],
    ['healer_steam_id', cmpSteam],
    ['target_steam_id', cmpSteam],
    ['source_name', cmpStr],
    ['stat_type', cmpStr],
  ]);
}

function buildGoldSources(info, steamOf) {
  const rows = [];
  for (const player of info.players ?? []) {
    for (const stats of player.stats ?? []) {
      for (const source of stats.gold_sources ?? []) {
        const id = source.source;
        rows.push({
          snapshot_time_s: or0(stats.time_stamp_s),
          steam_id: steamOf(player.account_id),
          hero_id: or0(player.hero_id),
          source_id: opt(id),
          source_name: id === undefined ? null : GOLD_SOURCE_NAMES[id] ?? `unknown_${id}`,
          gold: opt(source.gold),
          gold_orbs: opt(source.gold_orbs),
          kills: opt(source.kills),
          damage: opt(source.damage),
        });
      }
    }
  }
  return sortRows(rows, [
    ['snapshot_time_s', cmpNum],
    ['steam_id', cmpSteam],
    ['hero_id', cmpNum],
    ['source_id', cmpNum],
  ]);
}

function buildMatchInfo(info, steamOf) {
  return {
    match_id: info.match_id === undefined ? null : String(info.match_id),
    duration_s: opt(info.duration_s),
    start_time: opt(info.start_time),
    match_outcome: or0(info.match_outcome),
    winning_team: enumOr(info.winning_team, LOBBY_TEAMS, 0),
    game_mode: or0(info.game_mode),
    match_mode: or0(info.match_mode),
    players: (info.players ?? []).map((p) => ({
      account_id: opt(p.account_id),
      steam_id: steamOf(p.account_id),
      player_slot: opt(p.player_slot),
      hero_id: or0(p.hero_id),
      team: enumOr(p.team, LOBBY_TEAMS, 0),
      assigned_lane: or0(p.assigned_lane),
      kills: or0(p.kills),
      deaths: or0(p.deaths),
      assists: or0(p.assists),
      net_worth: or0(p.net_worth),
      last_hits: or0(p.last_hits),
      denies: or0(p.denies),
      level: or0(p.level),
      abandon_match_time_s: opt(p.abandon_match_time_s),
    })),
  };
}

/**
 * Decode CCitadelUserMsg_PostMatchDetails.match_details bytes.
 *
 * @param {Uint8Array} bytes serialized CMsgMatchMetaDataContents
 * @param {{steamIds?: Iterable<string|bigint>}} [options] optional replay roster
 *   Steam IDs. boon only resolves account IDs found in the replay's roster; pass
 *   the roster to reproduce that exactly. Without it every nonzero account ID
 *   becomes 76561197960265728 + account_id.
 * @returns {{snapshots: object[], damage: object[], healing: object[],
 *   gold_sources: object[], objectives: object[], last_hits: object[],
 *   sample_times: number[], match_info: object}}
 */
export function decodePostMatch(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('decodePostMatch expects a Uint8Array');
  const contents = decodeMessage(bytes, MatchMetaDataContents);
  const info = contents.match_info;
  if (!info) throw new Error('postmatch: match metadata has no match_info');
  const steamOf = steamLookup(options.steamIds);
  const damage = buildDamage(info, steamOf);
  return {
    snapshots: buildSnapshots(info, steamOf),
    damage,
    healing: buildHealing(damage),
    gold_sources: buildGoldSources(info, steamOf),
    objectives: buildObjectives(info),
    last_hits: buildLastHits(info, steamOf),
    sample_times: [...(info.damage_matrix?.sample_time_s ?? [])],
    match_info: buildMatchInfo(info, steamOf),
  };
}

export { STAT_TYPE_LABELS, GOLD_SOURCE_NAMES };
