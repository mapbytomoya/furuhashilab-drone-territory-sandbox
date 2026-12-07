// 保存データ（出来事の列）から、画面に出すものをまとめて作る（純粋な関数）。
// - 今のステージの盤面・チームの集計（ポイントは「このステージで登録した飛行」だけが入る）
// - 個人の通算記録（ステージをまたいで残る）
// - 終わったステージの結果
import type { BlockRaceConfig, Player, TeamId } from "./config";
import { TEAM_IDS } from "./config";
import type { EarnEvent, PlayerStats, RaceState, RouteResult } from "./engine";
import { cheapestRoute, replayRace } from "./engine";
import { toEarnEvents } from "./points";
import type { Stage } from "./stage";
import { getStage } from "./stages";
import type { RaceData, StageRun } from "./store";

export type RunView = {
  run: StageRun;
  index: number; // 何番目のステージか（1始まり）
  stage: Stage;
  state: RaceState;
  routes: Record<TeamId, RouteResult>;      // 今の盤面でのゴールまでの最安ルート
  initialCost: Record<TeamId, number>;      // ステージ開始時の最小必要ポイント（進捗の分母）
};

export type SessionView = {
  current: RunView;
  past: RunView[];
  lifetime: Record<string, PlayerStats>; // 個人の通算（全ステージ）
  roster: Player[];
};

function inWindow(at: string, from: string, to: string | null): boolean {
  return at >= from && (to === null || at < to);
}

function buildRun(data: RaceData, earns: EarnEvent[], config: BlockRaceConfig, i: number): RunView {
  const run = data.runs[i];
  const next = data.runs[i + 1]?.started_at ?? null;
  const stage = getStage(run.stage_id);
  const runEarns = earns.filter((e) => inWindow(e.created_at, run.started_at, next));
  const runBreaks = data.breaks.filter((b) => b.run_id === run.id);
  // ドロップの出る場所はステージごとに変える（種＝ステージ ID）
  const state = replayRace(stage, config, runEarns, runBreaks, data.roster, run.id);
  const routes = {} as Record<TeamId, RouteResult>;
  const initialCost = {} as Record<TeamId, number>;
  for (const t of TEAM_IDS) {
    routes[t] = cheapestRoute(stage, config, state.opened, t);
    initialCost[t] = cheapestRoute(stage, config, {}, t).cost;
  }
  return { run, index: i + 1, stage, state, routes, initialCost };
}

export function buildSession(data: RaceData, config: BlockRaceConfig): SessionView {
  const earns = toEarnEvents(data.logs, data.roster, config);
  const runs = data.runs.map((_, i) => buildRun(data, earns, config, i));

  // 個人の通算：全ステージの破壊と、全部の飛行ログを足す
  const lifetime: Record<string, PlayerStats> = {};
  for (const p of data.roster) lifetime[p.id] = { flights: 0, flightMinutes: 0, earned: 0, spent: 0, broken: 0, picked: 0 };
  for (const e of earns) {
    const s = lifetime[e.player_id];
    if (!s) continue;
    s.flights += 1;
    s.flightMinutes += e.minutes;
    s.earned += e.earned;
  }
  for (const r of runs) {
    for (const [id, ps] of Object.entries(r.state.players)) {
      if (!lifetime[id]) continue;
      lifetime[id].spent += ps.spent;
      lifetime[id].broken += ps.broken;
      lifetime[id].picked += ps.picked;
    }
  }

  return {
    current: runs[runs.length - 1],
    past: runs.slice(0, -1).reverse(),
    lifetime,
    roster: data.roster,
  };
}

/** ゴールまでの進捗（0〜1）。最初に必要だったポイントのうち、どれだけ減らせたか */
export function progressOf(view: RunView, team: TeamId): number {
  if (view.state.winner === team) return 1;
  const init = view.initialCost[team];
  const now = view.routes[team].cost;
  if (!Number.isFinite(init) || init <= 0) return 0;
  if (!Number.isFinite(now)) return 0;
  return Math.max(0, Math.min(1, 1 - now / init));
}
