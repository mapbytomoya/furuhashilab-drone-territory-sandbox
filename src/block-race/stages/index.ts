// ステージの一覧。新しい盤面（B棟・キャンパス・GIS 由来など）はここに足す。
import type { Stage } from "../stage";
import { classicStage } from "./classic";

export const STAGES: Record<string, Stage> = {
  [classicStage.id]: classicStage,
};

export function getStage(id: string): Stage {
  const s = STAGES[id];
  if (!s) throw new Error(`ステージ ${id} がありません`);
  return s;
}
