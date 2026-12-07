// Block Race のステージ（盤面データ）。
//
// 盤面は「文字の地図」で書く。デザイン担当が見たまま直せるようにするため。
// エンジン（engine.ts）と描画（ui/screens/block-race.ts）はこの Stage 型だけを見るので、
// 将来 B棟・キャンパス・GIS 由来の盤面を足すときも、Stage を作る関数を足せばよい。
//
// 凡例（1文字＝1マス）
//   A / B : 基地（ドローンの離着陸地点）。Team A は左上、Team B は右下
//   a / b : 基地まわりの安全地帯（最初から自チームの開拓済み）
//   G     : ゴール（両チーム共通）
//   #     : 壊せない壁
//   .     : 通常ブロック（レンガ）
//   H     : 強化ブロック（鉄板）
//   _     : 草地（最初から通れる中立のマス）
import type { TeamId } from "./config";

export type CellKey = string; // "行,列"（既存の src/boards/types.ts と同じ書き方）

export type TileKind = "base" | "safe" | "goal" | "wall" | "brick" | "hard" | "grass";

export type Tile = { kind: TileKind; team?: TeamId };

export type Stage = {
  id: string;
  name: string;
  rows: number;
  cols: number;
  tiles: Tile[][];
  bases: Record<TeamId, CellKey>;
  goal: CellKey;
};

export function key(r: number, c: number): CellKey {
  return `${r},${c}`;
}

export function parseKey(k: CellKey): [number, number] {
  const [r, c] = k.split(",").map(Number);
  return [r, c];
}

const LEGEND: Record<string, Tile> = {
  A: { kind: "base", team: "A" },
  B: { kind: "base", team: "B" },
  a: { kind: "safe", team: "A" },
  b: { kind: "safe", team: "B" },
  G: { kind: "goal" },
  "#": { kind: "wall" },
  ".": { kind: "brick" },
  H: { kind: "hard" },
  _: { kind: "grass" },
};

/**
 * 文字の地図から Stage を作る。空白は読み飛ばす（見やすく1文字ずつ空けて書けるように）。
 * required：必ずある基地（省略時は A・B 両方）。
 */
export function parseStage(id: string, name: string, map: string[], required: TeamId[] = ["A", "B"]): Stage {
  const rowsText = map.map((line) => line.replace(/\s+/g, ""));
  const rows = rowsText.length;
  const cols = rowsText[0]?.length ?? 0;
  const tiles: Tile[][] = [];
  const bases: Partial<Record<TeamId, CellKey>> = {};
  let goal: CellKey | null = null;

  rowsText.forEach((line, r) => {
    if (line.length !== cols) throw new Error(`ステージ ${id}: ${r} 行目の長さが ${line.length}（${cols} のはず）`);
    const row: Tile[] = [];
    [...line].forEach((ch, c) => {
      const t = LEGEND[ch];
      if (!t) throw new Error(`ステージ ${id}: 知らない文字 "${ch}"（${r},${c}）`);
      row.push({ ...t });
      if (t.kind === "base" && t.team) {
        if (bases[t.team]) throw new Error(`ステージ ${id}: 基地 ${t.team} が2つあります`);
        bases[t.team] = key(r, c);
      }
      if (t.kind === "goal") {
        if (goal) throw new Error(`ステージ ${id}: ゴールが2つあります`);
        goal = key(r, c);
      }
    });
    tiles.push(row);
  });

  // 共通盤面（従来）は A・B 両方、チームごとの盤面（戦略版）は自チームの基地だけが必要
  for (const t of required) if (!bases[t]) throw new Error(`ステージ ${id}: 基地 ${t} がありません`);
  if (!goal) throw new Error(`ステージ ${id}: ゴールがありません`);
  return { id, name, rows, cols, tiles, bases: bases as Record<TeamId, CellKey>, goal };
}

export function tileAt(stage: Stage, k: CellKey): Tile | null {
  const [r, c] = parseKey(k);
  return stage.tiles[r]?.[c] ?? null;
}

export function allKeys(stage: Stage): CellKey[] {
  const out: CellKey[] = [];
  for (let r = 0; r < stage.rows; r++) for (let c = 0; c < stage.cols; c++) out.push(key(r, c));
  return out;
}

/** 上下左右の隣（盤面の外は除く） */
export function neighbors4(stage: Stage, k: CellKey): CellKey[] {
  const [r, c] = parseKey(k);
  const out: CellKey[] = [];
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < stage.rows && nc >= 0 && nc < stage.cols) out.push(key(nr, nc));
  }
  return out;
}

/**
 * 180度回転対称かを調べる（公平性のチェック用）。
 * (r,c) と (rows-1-r, cols-1-c) が同じ種類で、チームは A↔B が入れ替わっていること。
 */
export function isPointSymmetric(stage: Stage): boolean {
  const swap = (t?: TeamId) => (t === "A" ? "B" : t === "B" ? "A" : undefined);
  for (let r = 0; r < stage.rows; r++) {
    for (let c = 0; c < stage.cols; c++) {
      const t1 = stage.tiles[r][c];
      const t2 = stage.tiles[stage.rows - 1 - r][stage.cols - 1 - c];
      if (t1.kind !== t2.kind || t1.team !== swap(t2.team)) return false;
    }
  }
  return true;
}
