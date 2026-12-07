// 戦略版のルール（純粋な関数だけ）。
//
// 1枚の盤面（1チーム分）を、出来事の列から再生して今の状態を作る。
// 爆弾・爆風・ドロップ・最安ルートなどの判定は従来版の engine（../engine.ts）をそのまま呼ぶ。
// ここで足しているのは次の3つだけ：
//   - 使用枠：ステージ内で使ったポイントの累計が spendCap を超えないようにする
//   - 期間：ステージの終了時刻を過ぎた操作は無効。ゴールしたらその盤面の攻略は終了
//   - ゴールの選択：道が開いても自動では終わらない。「ゴール」の操作で Speed が確定する（rules.goalChoice）
//   - 得点：Speed Score ＋ Destruction Score と、勝敗の判定
import type { Player, TeamId } from "../config";
import { TEAM_IDS } from "../config";
import type {
  BombCheck, BreakEvent, BreakFailReason, EarnEvent, OpenedCell, PlayerStats, RaceState, TeamStats, TimelineEntry,
} from "../engine";
import { checkBomb, checkBreak, dropFor, hasReachedGoal, reachableRegion } from "../engine";
import type { CellKey, Stage, Tile } from "../stage";
import { tileAt } from "../stage";
import type { StrategyConfig } from "./config";
import type { BoardOwner } from "./stage";
import { breakableTotal } from "./stage";

export type StrategyFailReason = BreakFailReason | "stage_over" | "cap_reached" | "goal_closed";

/** 盤面への操作：爆弾・ブロック1個・ゴールの宣言 */
export type StrategyAction = Omit<BreakEvent, "kind"> & { kind?: "break" | "bomb" | "goal" };

export const STRATEGY_FAIL_TEXT: Partial<Record<StrategyFailReason, string>> = {
  game_over: "この盤面はゴール済みです（ゴール後は壊せません）",
  stage_over: "ステージの期間が終わりました",
  cap_reached: "このステージの使用上限に達しました",
  goal_closed: "まだゴールへの道が開いていません",
};

/** ステージの期間（開始・終了の時刻） */
export type StageWindow = { started_at: string; ends_at: string };

export type BoardState = {
  owner: BoardOwner;
  stage: Stage;
  opened: Record<CellKey, OpenedCell>;
  /** 今持っているポイント（飛行で獲得＋拾った − 使った） */
  points: number;
  /** このステージで飛行によって獲得したポイント */
  earned: number;
  /** 壊したブロックから拾ったポイント */
  dropped: number;
  /** このステージで使ったポイントの累計 */
  spent: number;
  /** ステージの使用上限 */
  cap: number;
  /** 使用上限までの残り（cap − spent） */
  capLeft: number;
  /** いま実際に使えるポイント（保有と残り枠の小さい方） */
  spendable: number;
  /** 壊したブロック数（同じマスは1回だけ） */
  broken: number;
  /** 初期盤面の壊せるブロックの総数 */
  breakable: number;
  /** ゴールへの道が開いているか（開いてもゴールするかはプレイヤーが選ぶ） */
  goalOpen: boolean;
  goalOpenAt: string | null;
  goalAt: string | null;
  goalBy: string | null;
  players: Record<string, PlayerStats>;
  timeline: TimelineEntry[];
  invalid: { id: string; reason: StrategyFailReason }[];
};

function emptyPlayer(): PlayerStats {
  return { flights: 0, flightMinutes: 0, earned: 0, spent: 0, broken: 0, picked: 0 };
}

function playerOf(players: Record<string, PlayerStats>, id: string): PlayerStats {
  if (!players[id]) players[id] = emptyPlayer();
  return players[id];
}

/**
 * 従来版の判定関数（checkBomb・checkBreak・breakableCells）にそのまま渡せる形にする。
 * 「使えるポイント」を保有ではなく min(保有, 残り枠) にすることで、使用枠を判定に反映する。
 * ended（ゴール済み・期間終了）のときは winner を入れて、操作を止める。
 */
export function asRaceState(b: BoardState, ended: boolean): RaceState {
  const t = b.owner.team;
  const stats: TeamStats = { points: b.spendable, earned: b.earned, spent: b.spent, broken: b.broken, opened: b.broken, dropped: b.dropped };
  const teams = { A: { ...stats }, B: { ...stats } };
  return {
    opened: b.opened, teams, players: b.players,
    winner: ended ? t : null, wonAt: b.goalAt, winningPlayer: b.goalBy, timeline: b.timeline, invalid: [],
  };
}

/** 盤面が終わっているか（ゴール済み、またはステージの期間が過ぎた） */
export function boardEnded(b: BoardState, win: StageWindow, now: string, rules: StrategyConfig): boolean {
  return (!!b.goalAt && !rules.breakAfterGoal) || now >= win.ends_at;
}

export type StrategyBombCheck = Omit<BombCheck, "reason"> & { reason?: StrategyFailReason };

/** 爆弾の判定。足りない理由が「使用枠」なら cap_reached にする（画面の説明用） */
export function checkStrategyBomb(
  b: BoardState, rules: StrategyConfig, ended: boolean, at: CellKey,
): StrategyBombCheck {
  const c = checkBomb(b.stage, rules, asRaceState(b, ended), b.owner.team, at);
  if (!c.ok && c.reason === "insufficient_points" && b.capLeft < b.points) {
    const cheapest = Math.min(...c.hits.map((h) => h.cost));
    if (cheapest > b.capLeft) return { ...c, reason: "cap_reached" };
  }
  return c;
}

/**
 * 1枚の盤面を再生する。
 * - earns：この盤面に入るポイント（チーム戦ならそのチームの、ステージ期間内の飛行）
 * - actions：この盤面への操作（爆弾）
 * - seed：ドロップの出る場所を決める種。両チームで同じ値を使うので、同じマスなら同じだけ出る
 */
export function replayBoard(
  stage: Stage,
  owner: BoardOwner,
  rules: StrategyConfig,
  win: StageWindow,
  earns: EarnEvent[],
  actions: StrategyAction[],
  seed: string,
  roster: Player[] = [],
): BoardState {
  const team = owner.team;
  const b: BoardState = {
    owner, stage, opened: {}, points: 0, earned: 0, dropped: 0, spent: 0,
    cap: rules.spendCap, capLeft: rules.spendCap, spendable: 0, broken: 0, breakable: breakableTotal(stage),
    goalOpen: false, goalOpenAt: null, goalAt: null, goalBy: null, players: {}, timeline: [], invalid: [],
  };
  for (const p of roster) if (p.team === team) playerOf(b.players, p.id);
  const sync = () => {
    b.capLeft = Math.max(0, b.cap - b.spent);
    b.spendable = Math.max(0, Math.min(b.points, b.capLeft));
  };

  type Ev = { at: string; order: number; earn?: EarnEvent; act?: StrategyAction };
  const events: Ev[] = [
    ...earns.filter((e) => e.created_at >= win.started_at && e.created_at < win.ends_at).map((e) => ({ at: e.created_at, order: 0, earn: e })),
    ...actions.map((a) => ({ at: a.created_at, order: 1, act: a })),
  ];
  events.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.order - y.order));

  const open = (a: StrategyAction, k: CellKey, cost: number): Tile => {
    b.opened[k] = { team, player_id: a.player_id, at: a.created_at };
    b.points -= cost;
    b.spent += cost;
    b.broken += 1;
    const ps = playerOf(b.players, a.player_id);
    ps.spent += cost;
    ps.broken += 1;
    return tileAt(stage, k)!;
  };
  const pick = (a: StrategyAction, k: CellKey, kind: Tile["kind"]) => {
    const drop = dropFor(rules, seed, k, kind);
    if (drop <= 0) return;
    // 拾ったポイントは保有に入るだけ。使用枠（累計で使える量）は増えない
    b.points += drop;
    b.dropped += drop;
    playerOf(b.players, a.player_id).picked += drop;
    b.timeline.push({ type: "drop", id: `${a.id}:${k}`, player_id: a.player_id, team, at: a.created_at, delta: drop, cell: k });
  };

  for (const ev of events) {
    sync();
    if (ev.earn) {
      const e = ev.earn;
      b.points += e.earned;
      b.earned += e.earned;
      const ps = playerOf(b.players, e.player_id);
      ps.flights += 1;
      ps.flightMinutes += e.minutes;
      ps.earned += e.earned;
      b.timeline.push({ type: "earn", id: e.id, player_id: e.player_id, team, at: e.created_at, delta: e.earned, minutes: e.minutes, demo: e.demo });
      continue;
    }
    const a = ev.act!;
    if (a.created_at >= win.ends_at) { b.invalid.push({ id: a.id, reason: "stage_over" }); continue; }
    const ended = !!b.goalAt && !rules.breakAfterGoal;
    if (a.kind === "goal") {
      if (b.goalAt) { b.invalid.push({ id: a.id, reason: "game_over" }); continue; }
      if (!b.goalOpen) { b.invalid.push({ id: a.id, reason: "goal_closed" }); continue; }
      b.goalAt = a.created_at;
      b.goalBy = a.player_id;
      b.timeline.push({ type: "goal", team, at: a.created_at, player_id: a.player_id });
      continue;
    }
    if (a.kind === "bomb") {
      const c = checkStrategyBomb(b, rules, ended, a.cell_key);
      if (!c.ok) { b.invalid.push({ id: a.id, reason: c.reason! }); continue; }
      const kinds = c.targets.map((h) => open(a, h.key, h.cost).kind);
      b.timeline.push({ type: "bomb", id: a.id, player_id: a.player_id, team, at: a.created_at, delta: -c.cost, cell: a.cell_key, broken: c.targets.map((h) => h.key) });
      c.targets.forEach((h, i) => pick(a, h.key, kinds[i]));
    } else {
      const c = checkBreak(stage, rules, asRaceState(b, ended), team, a.cell_key);
      if (!c.ok) {
        const reason: StrategyFailReason = c.reason === "insufficient_points" && c.cost > b.capLeft && c.cost <= b.points ? "cap_reached" : c.reason!;
        b.invalid.push({ id: a.id, reason });
        continue;
      }
      const tile = open(a, a.cell_key, c.cost);
      b.timeline.push({ type: "break", id: a.id, player_id: a.player_id, team, at: a.created_at, delta: -c.cost, cell: a.cell_key, tile: tile.kind });
      pick(a, a.cell_key, tile.kind);
    }
    if (!b.goalOpen && hasReachedGoal(stage, reachableRegion(stage, rules, b.opened, team))) {
      b.goalOpen = true;
      b.goalOpenAt = a.created_at;
      // 選ぶ方式でなければ（以前のステージ）、道が開いた時点でゴール
      if (!rules.goalChoice && !b.goalAt) {
        b.goalAt = a.created_at;
        b.goalBy = a.player_id;
        b.timeline.push({ type: "goal", team, at: a.created_at, player_id: a.player_id });
      }
    }
  }
  sync();
  return b;
}

// ---------------------------------------------------------------------------
// 得点

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** その時刻にゴールしたときの Speed Score（期間外なら 0）。整数に丸める */
export function speedAt(rules: StrategyConfig, win: StageWindow, at: string): number {
  const start = Date.parse(win.started_at);
  const end = Date.parse(win.ends_at);
  const t = Date.parse(at);
  if (t >= end || end <= start) return 0;
  return Math.round(clamp(rules.score.speedMax * (1 - (t - start) / (end - start)), 0, rules.score.speedMax));
}

/** Destruction Score が満点になる破壊数 */
export function destructionTarget(rules: StrategyConfig, b: Pick<BoardState, "breakable">): number {
  return Math.max(1, rules.score.destructionTarget ?? b.breakable);
}

export function destructionScore(rules: StrategyConfig, b: Pick<BoardState, "broken" | "breakable">): number {
  return Math.round(clamp(rules.score.destructionMax * (b.broken / destructionTarget(rules, b)), 0, rules.score.destructionMax));
}

export type BoardScore = {
  /** 確定した Speed Score（ゴール済みならその値、期間が終わって未ゴールなら 0、攻略中は null） */
  speed: number | null;
  /** 攻略中のとき「いまゴールしたら」の Speed Score（見込み）。時間とともに減る */
  speedIfNow: number;
  destruction: number;
  /** 確定分の合計（攻略中は Speed を 0 として数える） */
  total: number;
  /** いまゴールしたときの合計（見込み） */
  totalIfNow: number;
  ended: boolean;
};

export function scoreBoard(b: BoardState, rules: StrategyConfig, win: StageWindow, now: string): BoardScore {
  const destruction = destructionScore(rules, b);
  const ended = boardEnded(b, win, now, rules);
  const speed = b.goalAt ? speedAt(rules, win, b.goalAt) : now >= win.ends_at ? 0 : null;
  const speedIfNow = speed ?? speedAt(rules, win, now);
  return { speed, speedIfNow, destruction, total: (speed ?? 0) + destruction, totalIfNow: speedIfNow + destruction, ended };
}

export type Outcome = {
  /** 勝敗が確定したか（両チームの攻略が終わった、または期間が終わった） */
  final: boolean;
  /** 勝ったチーム。確定していて null なら引き分け */
  winner: TeamId | null;
  totals: Record<TeamId, number>;
};

export function outcomeOf(scores: Record<TeamId, BoardScore>): Outcome {
  const final = TEAM_IDS.every((t) => scores[t].ended);
  const totals = { A: scores.A.total, B: scores.B.total };
  const winner = !final || totals.A === totals.B ? null : totals.A > totals.B ? "A" : "B";
  return { final, winner, totals };
}
