// 戦略版：保存データ（出来事）から、画面に出すものをまとめて作る（純粋な関数）。
//
// - ステージごとに、両チームの盤面を同じ初期盤面から別々に再生する
// - ポイントは「そのチームの、ステージ期間内に登録した飛行」だけが入る
// - 個人の通算（飛行の回数・時間・獲得、壊した数・使った量）はステージをまたいで残る
import type { Player, TeamId } from "../config";
import { TEAM_IDS } from "../config";
import type { EarnEvent, PlayerStats, RouteResult } from "../engine";
import { cheapestRoute } from "../engine";
import { toEarnEvents } from "../points";
import type { Stage } from "../stage";
import type { StrategyConfig } from "./config";
import type { BoardScore, BoardState, Outcome, StageWindow } from "./engine";
import { outcomeOf, replayBoard, scoreBoard } from "./engine";
import type { BoardOwner } from "./stage";
import { boardId, boardStage, getStrategyStage } from "./stage";
import type { StrategyData, StrategyRun } from "./store";

export type BoardView = {
  owner: BoardOwner;
  id: string;
  stage: Stage;
  state: BoardState;
  route: RouteResult;       // 今の盤面でのゴールまでの最安ルート
  initialCost: number;      // 初期盤面でのゴールまでの最小必要ポイント
  score: BoardScore;
};

export type StrategyRunView = {
  run: StrategyRun;
  index: number;
  rules: StrategyConfig;
  window: StageWindow;
  /** このステージを評価した時刻（今、または終わったステージなら終わった時刻） */
  at: string;
  boards: Record<TeamId, BoardView>;
  outcome: Outcome;
};

export type StrategySession = {
  current: StrategyRunView;
  past: StrategyRunView[];
  lifetime: Record<string, PlayerStats>;
  /** 個人の通算のうち、デモの飛行（実際の飛行記録と区別するため） */
  lifetimeDemo: Record<string, { flights: number; minutes: number }>;
  roster: Player[];
  now: string;
  /** デモで進めた時間の合計（時間） */
  skippedHours: number;
};

const emptyStats = (): PlayerStats => ({ flights: 0, flightMinutes: 0, earned: 0, spent: 0, broken: 0, picked: 0 });

function buildRun(data: StrategyData, i: number, now: string): StrategyRunView {
  const run = data.runs[i];
  const rules = run.rules;
  const next = data.runs[i + 1]?.started_at ?? null;
  // 次のステージを始めたら、その時点で打ち切り（期間の途中でも）
  const endsAt = next && next < run.ends_at ? next : run.ends_at;
  const window: StageWindow = { started_at: run.started_at, ends_at: endsAt };
  const at = next ? endsAt : now < endsAt ? now : endsAt;
  const def = getStrategyStage(run.stage_id);
  // 稼ぎ方の計算（1日の上限など）は全部のログを通して行い、そのステージのルール（倍率を使うか）で数える
  const earns = toEarnEvents(data.logs, data.roster, rules);
  const actions = data.actions.filter((a) => a.run_id === run.id);

  const boards = {} as Record<TeamId, BoardView>;
  const scores = {} as Record<TeamId, BoardScore>;
  for (const t of TEAM_IDS) {
    const owner: BoardOwner = { kind: "team", team: t };
    const id = boardId(owner);
    const stage = boardStage(def, owner);
    const pool: EarnEvent[] = earns.filter((e) => e.team_id === t);
    // ドロップの種はステージで共通（チームで変えない）→ 同じマスを壊せば同じだけ出る
    const state = replayBoard(stage, owner, rules, window, pool, actions.filter((a) => a.board_id === id), run.id, data.roster);
    const score = scoreBoard(state, rules, window, at);
    scores[t] = score;
    boards[t] = {
      owner, id, stage, state, score,
      route: cheapestRoute(stage, rules, state.opened, t),
      initialCost: cheapestRoute(stage, rules, {}, t).cost,
    };
  }
  // 期間の途中で打ち切ったステージは、その時点で終わったものとして扱う
  if (next) for (const t of TEAM_IDS) scores[t] = scoreBoard(boards[t].state, rules, window, endsAt);
  return { run, index: i + 1, rules, window, at, boards, outcome: outcomeOf(scores) };
}

export function buildStrategySession(data: StrategyData, now: string): StrategySession {
  const runs = data.runs.map((_, i) => buildRun(data, i, now));
  const lifetime: Record<string, PlayerStats> = {};
  const lifetimeDemo: Record<string, { flights: number; minutes: number }> = {};
  for (const p of data.roster) {
    lifetime[p.id] = emptyStats();
    lifetimeDemo[p.id] = { flights: 0, minutes: 0 };
  }
  // 飛行の記録は、ステージの期間に関係なく全部数える（上限に達した後・ゴール後の飛行も残る）
  const cfg = data.runs[data.runs.length - 1].rules;
  for (const e of toEarnEvents(data.logs, data.roster, cfg)) {
    const s = lifetime[e.player_id];
    if (!s) continue;
    s.flights += 1;
    s.flightMinutes += e.minutes;
    s.earned += e.earned;
    if (e.demo) {
      lifetimeDemo[e.player_id].flights += 1;
      lifetimeDemo[e.player_id].minutes += e.minutes;
    }
  }
  for (const r of runs) {
    for (const t of TEAM_IDS) {
      for (const [id, ps] of Object.entries(r.boards[t].state.players)) {
        if (!lifetime[id]) continue;
        lifetime[id].spent += ps.spent;
        lifetime[id].broken += ps.broken;
        lifetime[id].picked += ps.picked;
      }
    }
  }
  return {
    current: runs[runs.length - 1],
    past: runs.slice(0, -1).reverse(),
    lifetime,
    lifetimeDemo,
    roster: data.roster,
    now,
    skippedHours: data.clock_skips.reduce((s, k) => s + k.hours, 0),
  };
}
