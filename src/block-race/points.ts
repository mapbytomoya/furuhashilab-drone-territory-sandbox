// 飛行ログ → ポイント の計算は、既存の陣取りエンジン（src/game/engine.ts の replay）をそのまま使う。
//
// 「1分＝1pt」「1日の上限」「人数の少ないチームへの倍率」「シーズン期間外は数えない」といった
// 稼ぎ方のルールを Block Race 側で書き直すと、二重管理になって食い違うため（CLAUDE.md の方針）。
// 既存エンジンにはマスの操作を1つも渡さず、ログごとの獲得ポイント（perLog）だけを受け取る。
import { b9f } from "../boards/b9f";
import { calcTeamMultiplier, replay } from "../game/engine";
import type { LogEvent, MemberJoin, Season, Team } from "../game/engine";
import { DEFAULT_RULES } from "../game/rules";
import { SEASON_ENDS_AT, SEASON_STARTS_AT } from "../config/settings";
import type { BlockRaceConfig, Player, TeamId } from "./config";
import type { EarnEvent } from "./engine";

const TEAMS: Team[] = [
  { id: "A", name: "Team A", color: "#378ADD" },
  { id: "B", name: "Team B", color: "#D85A30" },
];

// 開始ポイント（陣取りの初期マス分）は Block Race では使わないので 0 にする。
// それ以外の稼ぎ方の値は既存の DEFAULT_RULES のまま。
const SEASON: Season = {
  id: 0,
  name: "Block Race",
  starts_at: SEASON_STARTS_AT,
  ends_at: SEASON_ENDS_AT,
  board_id: "b9f",
  rules: { ...DEFAULT_RULES, startPoints: 0 },
};

export const POINTS_PER_MINUTE = SEASON.rules.pointsPerMinute;
export const DAILY_CAP_MINUTES = SEASON.rules.dailyCapMinutes;

/** Block Race が保存する飛行ログ（既存の LogEvent に「デモで足したか」を足したもの） */
export type RaceLog = LogEvent & { demo?: boolean };

export function membersOf(roster: Player[]): MemberJoin[] {
  // デモの部員はシーズン開始時から参加していたことにする
  return roster.map((p) => ({ id: p.id, team_id: p.team, joined_at: SEASON_STARTS_AT }));
}

/** 飛行ログを、Block Race のエンジンが読む EarnEvent に変える */
export function toEarnEvents(logs: RaceLog[], roster: Player[], config: BlockRaceConfig): EarnEvent[] {
  // 倍率を使わない設定のときは人数情報を渡さない（既存エンジンは人数0なら倍率1にする）
  const members = config.useTeamMultiplier ? membersOf(roster) : [];
  const state = replay(b9f, SEASON, TEAMS, logs, [], members);
  return logs
    .filter((l) => !l.voided_at)
    .map((l) => ({
      id: l.id,
      player_id: l.user_id,
      team_id: l.team_id as TeamId,
      created_at: l.created_at,
      earned: state.perLog[l.id]?.earnedPoints ?? 0,
      minutes: Math.floor(l.duration_sec / 60),
      demo: l.demo,
    }));
}

/** 今の人数での倍率（「あと何分飛べば」の目安に使う） */
export function currentMultiplier(roster: Player[], team: TeamId, config: BlockRaceConfig): number {
  if (!config.useTeamMultiplier) return 1;
  const hc: Record<string, number> = { A: 0, B: 0 };
  for (const p of roster) hc[p.team] += 1;
  const [num, den] = calcTeamMultiplier(hc, team);
  return num / den;
}

/** 必要ポイントを、飛行時間（分）の目安に直す。切り上げ */
export function minutesForPoints(points: number, multiplier: number): number {
  if (points <= 0) return 0;
  return Math.ceil(points / (POINTS_PER_MINUTE * multiplier));
}
