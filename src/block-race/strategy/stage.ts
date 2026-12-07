// 戦略版の盤面：両チームに同じ初期盤面を1枚ずつ配る。
//
// 盤面の元データ（地図）は1つだけ。チームごとの盤面は、そこから基地・安全地帯の色（チーム）だけを
// 差し替えて作る。マスの種類・位置は1マスも変えないので、両チームの条件は必ず同じになる
// （tests/block-race-strategy.test.ts で確かめている）。
//
// 将来の個人戦：盤面の持ち主を BoardOwner で表しておく。いまはチームだけを実装し、
// 個人の盤面（kind: "player"）は型だけ用意する。ポイントを個人戦とチーム戦で共有するかは未決定。
import type { TeamId } from "../config";
import type { CellKey, Stage } from "../stage";
import { parseStage } from "../stage";

export type BoardOwner = { kind: "team"; team: TeamId } | { kind: "player"; playerId: string; team: TeamId };

export function boardId(owner: BoardOwner): string {
  return owner.kind === "team" ? `team:${owner.team}` : `player:${owner.playerId}`;
}

// 従来の「クラシック 13×13」と同じ並び。右下の Team B の基地・安全地帯だった3マスはレンガにした
// （戦略版では全員が左上から出発するため）。
// 凡例は ../stage.ts と同じ。A / a は「この盤面の持ち主の」基地・安全地帯を表す。
export const STRATEGY_MAP = [
  "A a . . _ _ _ _ . . . . .",
  "a # . # . # . # . # . # .",
  ". . . . . . # . . . . . .",
  ". # . # . # . # . # . # .",
  ". . . . H . . . . . . . _",
  ". # . # . # . # . # . # _",
  ". . # . . . G . . . # . .",
  "_ # . # . # . # . # . # .",
  "_ . . . . . . . H . . . .",
  ". # . # . # . # . # . # .",
  ". . . . . . # . . . . . .",
  ". # . # . # . # . # . # .",
  ". . . . . _ _ _ _ . . . .",
];

export type StrategyStageDef = { id: string; name: string; map: string[] };

export const STRATEGY_STAGES: StrategyStageDef[] = [
  { id: "strategy-13", name: "クラシック 13×13（チーム別盤面）", map: STRATEGY_MAP },
];

export function getStrategyStage(id: string): StrategyStageDef {
  const s = STRATEGY_STAGES.find((x) => x.id === id);
  if (!s) throw new Error(`戦略版のステージ ${id} がありません`);
  return s;
}

/**
 * 持ち主の盤面を作る。地図の A / a を持ち主のチームの基地・安全地帯にするだけ。
 * engine の関数は stage.bases[team] を出発点にするので、両チームとも同じ出発点を入れておく。
 */
export function boardStage(def: StrategyStageDef, owner: BoardOwner): Stage {
  const t = owner.team;
  const map = def.map.map((line) => (t === "A" ? line : line.replace(/A/g, "B").replace(/a/g, "b")));
  const stage = parseStage(def.id, def.name, map, [t]);
  const start: CellKey = stage.bases[t];
  stage.bases = { A: start, B: start };
  return stage;
}

/** 初期盤面の壊せるブロック（レンガ・鉄板）の数 */
export function breakableTotal(stage: Stage): number {
  return stage.tiles.flat().filter((t) => t.kind === "brick" || t.kind === "hard").length;
}
