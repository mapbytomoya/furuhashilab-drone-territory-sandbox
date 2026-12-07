// Block Race のゲームエンジン（純粋な関数だけ）。
//
// 既存の陣取りエンジン（src/game/engine.ts）と同じく「出来事の列を頭から再生して今の状態を作る」方式。
//   入力：ステージ、設定、ポイントが入った出来事（飛行ログ）、ブロックを壊した出来事
//   出力：盤面の状態、チーム・個人の集計、勝敗
// 同じ入力からは必ず同じ結果になる。画面・保存先には依存しない。
import type { BlockRaceConfig, Player, TeamId } from "./config";
import { TEAM_IDS } from "./config";
import type { CellKey, Stage, Tile } from "./stage";
import { allKeys, neighbors4, tileAt } from "./stage";

/** ポイントが入った出来事（飛行ログ1件）。earned は既存エンジンで計算済みの値（points.ts） */
export type EarnEvent = {
  id: string;
  player_id: string;
  team_id: TeamId;
  created_at: string;
  earned: number;
  minutes: number; // 実際の飛行分数（表示用。ポイントの計算には使わない）
  demo?: boolean;
};

/** ブロックを壊した出来事 */
export type BreakEvent = {
  id: string;
  player_id: string;
  team_id: TeamId;
  cell_key: CellKey;
  created_at: string;
};

/** 開拓済みのマス（壊したブロックの跡）。誰が・いつ開けたかを残す */
export type OpenedCell = { team: TeamId; player_id: string; at: string };

export type BreakFailReason =
  | "not_found"
  | "game_over"
  | "wall"
  | "not_block"
  | "already_open"
  | "not_connected"
  | "insufficient_points";

export type BreakCheck = {
  ok: boolean;
  reason?: BreakFailReason;
  cost: number;
  shortfall: number; // 不足ポイント（0 なら足りている）
};

export type TimelineEntry =
  | { type: "earn"; id: string; player_id: string; team: TeamId; at: string; delta: number; minutes: number; demo?: boolean }
  | { type: "break"; id: string; player_id: string; team: TeamId; at: string; delta: number; cell: CellKey; tile: Tile["kind"] }
  | { type: "goal"; team: TeamId; at: string; player_id: string };

export type PlayerStats = {
  flights: number;
  flightMinutes: number; // 実際の飛行分数の合計
  earned: number;        // 稼いだポイント（チームへの貢献）
  spent: number;         // ブロックを壊すのに使ったポイント
  broken: number;        // 壊したブロック数
};

export type TeamStats = {
  points: number;  // 保有ポイント
  earned: number;  // 累計獲得
  spent: number;
  broken: number;
  opened: number;  // 開拓済みマス数（安全地帯を除く）
};

export type RaceState = {
  opened: Record<CellKey, OpenedCell>;
  teams: Record<TeamId, TeamStats>;
  players: Record<string, PlayerStats>;
  winner: TeamId | null;
  wonAt: string | null;
  winningPlayer: string | null;
  timeline: TimelineEntry[];
  invalid: { id: string; reason: BreakFailReason }[];
};

// ---------------------------------------------------------------------------
// 通れるマス・自陣の広がり

/** そのチームにとって「通れる」マスか（壊す必要がない） */
export function isPassable(
  stage: Stage,
  config: BlockRaceConfig,
  opened: Record<CellKey, OpenedCell>,
  team: TeamId,
  k: CellKey,
): boolean {
  const t = tileAt(stage, k);
  if (!t) return false;
  if (t.kind === "base" || t.kind === "safe") return t.team === team;
  if (t.kind === "grass") return true;
  const o = opened[k];
  if (o) return config.allowOpponentPath || o.team === team;
  return false; // 壁・未破壊ブロック・ゴール
}

/** 基地からつながっている自陣（通れるマスの広がり）。ゴールは含めない */
export function reachableRegion(
  stage: Stage,
  config: BlockRaceConfig,
  opened: Record<CellKey, OpenedCell>,
  team: TeamId,
): Set<CellKey> {
  const start = stage.bases[team];
  const seen = new Set<CellKey>([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of neighbors4(stage, cur)) {
      if (!seen.has(n) && isPassable(stage, config, opened, team, n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return seen;
}

/** ゴールが自陣に隣接したか（＝ゴールまでの道が開通したか） */
export function hasReachedGoal(stage: Stage, region: Set<CellKey>): boolean {
  return neighbors4(stage, stage.goal).some((n) => region.has(n));
}

export function blockCost(config: BlockRaceConfig, tile: Tile | null): number | null {
  if (!tile) return null;
  if (tile.kind === "brick") return config.blockCost.brick;
  if (tile.kind === "hard") return config.blockCost.hard;
  return null;
}

// ---------------------------------------------------------------------------
// 壊せるかの判定（replay・画面の両方がここを呼ぶ。ルールを二重に書かない）

export function checkBreak(
  stage: Stage,
  config: BlockRaceConfig,
  state: Pick<RaceState, "opened" | "teams" | "winner">,
  team: TeamId,
  k: CellKey,
  region?: Set<CellKey>,
): BreakCheck {
  const tile = tileAt(stage, k);
  const cost = blockCost(config, tile) ?? 0;
  const base = { cost, shortfall: 0 };
  if (!tile) return { ok: false, reason: "not_found", ...base };
  if (state.winner) return { ok: false, reason: "game_over", ...base };
  if (tile.kind === "wall") return { ok: false, reason: "wall", ...base };
  if (tile.kind !== "brick" && tile.kind !== "hard") return { ok: false, reason: "not_block", ...base };
  if (state.opened[k]) return { ok: false, reason: "already_open", ...base };
  const reg = region ?? reachableRegion(stage, config, state.opened, team);
  if (!neighbors4(stage, k).some((n) => reg.has(n))) return { ok: false, reason: "not_connected", ...base };
  const shortfall = Math.max(0, cost - state.teams[team].points);
  if (shortfall > 0) return { ok: false, reason: "insufficient_points", ...base, shortfall };
  return { ok: true, ...base };
}

export const BREAK_FAIL_TEXT: Record<BreakFailReason, string> = {
  not_found: "盤面の外です",
  game_over: "このステージは決着しました",
  wall: "壊せない壁です",
  not_block: "ブロックではありません",
  already_open: "すでに開拓済みです",
  not_connected: "自陣（基地からつながった道）に隣接していません",
  insufficient_points: "ポイントが足りません",
};

// ---------------------------------------------------------------------------
// ゴールまでの最小コスト（「あと何ポイントでゴールか」の目安と、公平性の検証に使う）

export type RouteResult = {
  cost: number;          // 必要ポイントの合計（到達できなければ Infinity）
  blocks: CellKey[];     // 壊す必要があるブロック（自陣側から順に）
  steps: number;         // 自陣の端からゴールまでのマス数
};

/**
 * 自陣からゴールまで、壊すブロックのコストの合計が最小になる道を探す（ダイクストラ法）。
 * マスに「入る」ときのコスト：通れるマス=0、ブロック=破壊コスト、それ以外=通れない。
 * 同じコストなら歩数の少ない道を選ぶ。
 */
export function cheapestRoute(
  stage: Stage,
  config: BlockRaceConfig,
  opened: Record<CellKey, OpenedCell>,
  team: TeamId,
): RouteResult {
  return searchRoute(stage, config, opened, team, "cost");
}

/** 歩数（マス数）が最小の道。最短ルートと最安ルートの違いを見せるために使う */
export function shortestRoute(
  stage: Stage,
  config: BlockRaceConfig,
  opened: Record<CellKey, OpenedCell>,
  team: TeamId,
): RouteResult {
  return searchRoute(stage, config, opened, team, "steps");
}

function searchRoute(
  stage: Stage,
  config: BlockRaceConfig,
  opened: Record<CellKey, OpenedCell>,
  team: TeamId,
  priority: "cost" | "steps",
): RouteResult {
  const region = reachableRegion(stage, config, opened, team);
  const enterCost = (k: CellKey): number | null => {
    if (k === stage.goal) return 0;
    if (isPassable(stage, config, opened, team, k)) return 0;
    if (opened[k]) return null; // 相手の開拓路（通れない設定のとき）
    return blockCost(config, tileAt(stage, k));
  };
  // [cost, steps] を辞書順で比べる（priority で順番を入れ替える）
  const better = (a: [number, number], b: [number, number]) =>
    priority === "cost" ? a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) : a[1] < b[1] || (a[1] === b[1] && a[0] < b[0]);

  const dist = new Map<CellKey, [number, number]>();
  const prev = new Map<CellKey, CellKey>();
  const done = new Set<CellKey>();
  for (const k of region) dist.set(k, [0, 0]);

  // 盤面は高々数百マスなので、優先度付きキューを使わず単純に最小を探す
  for (;;) {
    let cur: CellKey | null = null;
    for (const [k, d] of dist) if (!done.has(k) && (cur === null || better(d, dist.get(cur)!))) cur = k;
    if (cur === null) break;
    if (cur === stage.goal) break;
    done.add(cur);
    const [cc, cs] = dist.get(cur)!;
    for (const n of neighbors4(stage, cur)) {
      if (done.has(n)) continue;
      const ec = enterCost(n);
      if (ec === null) continue;
      const cand: [number, number] = [cc + ec, region.has(n) ? 0 : cs + 1];
      const old = dist.get(n);
      if (!old || better(cand, old)) {
        dist.set(n, cand);
        prev.set(n, cur);
      }
    }
  }

  const g = dist.get(stage.goal);
  if (!g) return { cost: Infinity, blocks: [], steps: Infinity };
  const blocks: CellKey[] = [];
  let p = prev.get(stage.goal);
  while (p && !region.has(p)) {
    if (!isPassable(stage, config, opened, team, p)) blocks.unshift(p);
    p = prev.get(p);
  }
  return { cost: g[0], blocks, steps: g[1] };
}

// ---------------------------------------------------------------------------
// 再生

function emptyTeam(): TeamStats {
  return { points: 0, earned: 0, spent: 0, broken: 0, opened: 0 };
}

function playerOf(players: Record<string, PlayerStats>, id: string): PlayerStats {
  if (!players[id]) players[id] = { flights: 0, flightMinutes: 0, earned: 0, spent: 0, broken: 0 };
  return players[id];
}

/**
 * 出来事を時刻順に再生して、今の状態を作る。
 * - 飛行ログ：チームの保有ポイントに足す（稼いだ人を記録）
 * - ブロック破壊：checkBreak を通ったものだけ適用し、ポイントを引く（壊した人を記録）
 *   通らなかったもの（ポイント不足・二重破壊・つながっていない等）は invalid に残し、ポイントは減らない
 * - どちらかのチームの自陣がゴールに隣接した時点で勝利。以後の破壊は無効
 */
export function replayRace(
  stage: Stage,
  config: BlockRaceConfig,
  earns: EarnEvent[],
  breaks: BreakEvent[],
  roster: Player[] = [],
): RaceState {
  const state: RaceState = {
    opened: {},
    teams: { A: emptyTeam(), B: emptyTeam() },
    players: {},
    winner: null,
    wonAt: null,
    winningPlayer: null,
    timeline: [],
    invalid: [],
  };
  for (const p of roster) playerOf(state.players, p.id);

  type Ev = { at: string; order: number; earn?: EarnEvent; brk?: BreakEvent };
  const events: Ev[] = [
    ...earns.map((e) => ({ at: e.created_at, order: 0, earn: e })),
    ...breaks.map((b) => ({ at: b.created_at, order: 1, brk: b })),
  ];
  // 同時刻なら飛行ログを先に（ポイントが入ってから使う）
  events.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.order - y.order));

  for (const ev of events) {
    if (ev.earn) {
      const e = ev.earn;
      const t = state.teams[e.team_id];
      t.points += e.earned;
      t.earned += e.earned;
      const ps = playerOf(state.players, e.player_id);
      ps.flights += 1;
      ps.flightMinutes += e.minutes;
      ps.earned += e.earned;
      state.timeline.push({ type: "earn", id: e.id, player_id: e.player_id, team: e.team_id, at: e.created_at, delta: e.earned, minutes: e.minutes, demo: e.demo });
      continue;
    }
    const b = ev.brk!;
    const check = checkBreak(stage, config, state, b.team_id, b.cell_key);
    if (!check.ok) {
      state.invalid.push({ id: b.id, reason: check.reason! });
      continue;
    }
    const tile = tileAt(stage, b.cell_key)!;
    state.opened[b.cell_key] = { team: b.team_id, player_id: b.player_id, at: b.created_at };
    const t = state.teams[b.team_id];
    t.points -= check.cost;
    t.spent += check.cost;
    t.broken += 1;
    const ps = playerOf(state.players, b.player_id);
    ps.spent += check.cost;
    ps.broken += 1;
    state.timeline.push({ type: "break", id: b.id, player_id: b.player_id, team: b.team_id, at: b.created_at, delta: -check.cost, cell: b.cell_key, tile: tile.kind });

    const region = reachableRegion(stage, config, state.opened, b.team_id);
    if (hasReachedGoal(stage, region)) {
      state.winner = b.team_id;
      state.wonAt = b.created_at;
      state.winningPlayer = b.player_id;
      state.timeline.push({ type: "goal", team: b.team_id, at: b.created_at, player_id: b.player_id });
    }
  }

  for (const team of TEAM_IDS) {
    state.teams[team].opened = Object.values(state.opened).filter((o) => o.team === team).length;
  }
  return state;
}

/** 今そのチームが壊せるブロックの一覧（盤面の「壊せる」表示用） */
export function breakableCells(
  stage: Stage,
  config: BlockRaceConfig,
  state: RaceState,
  team: TeamId,
): { key: CellKey; affordable: boolean }[] {
  const region = reachableRegion(stage, config, state.opened, team);
  const out: { key: CellKey; affordable: boolean }[] = [];
  for (const k of allKeys(stage)) {
    const c = checkBreak(stage, config, state, team, k, region);
    if (c.ok) out.push({ key: k, affordable: true });
    else if (c.reason === "insufficient_points") out.push({ key: k, affordable: false });
  }
  return out;
}
