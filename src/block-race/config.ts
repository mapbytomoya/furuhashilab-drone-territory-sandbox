// Block Race（実験版）のゲームバランスに関わる数値を1か所にまとめる。
//
// これはチームで承認された仕様ではなく、比較・検討のための個人的な実験（experiment/block-race）。
// 既存の陣取り方式の設定（src/config/settings.ts・src/game/rules.ts）は変更せず、
// ポイントの稼ぎ方（1分=1pt、1日の上限、人数倍率）だけを既存ルールから借りる。
// 値はすべて仮。プレイテストで見直す前提。

export type TeamId = "A" | "B";
export const TEAM_IDS: TeamId[] = ["A", "B"];

export type BlockRaceConfig = {
  /** 使うステージの ID（src/block-race/stages/ にある盤面） */
  stageId: string;
  /** ブロックを壊すのに使うポイント */
  blockCost: {
    brick: number; // 通常ブロック（レンガ）
    hard: number;  // 強化ブロック（鉄板）
  };
  /**
   * 相手チームが開拓したマスを通れるか（未決定事項）。初期試作では false（通れない）。
   * true にすると、相手の開拓路に隣接するブロックも壊せ、相手の道を使ってゴールに向かえる。
   */
  allowOpponentPath: boolean;
  /** 人数の少ないチームの稼ぎを増やす倍率（既存エンジンの calcTeamMultiplier）を使うか */
  useTeamMultiplier: boolean;
  /** 爆弾の爆風が上下左右に届くマス数（火力）。将来「15分以上の飛行で火力アップ」などのアイテムで増やす想定 */
  bombRange: number;
  /** 壊したブロックからポイントが出る確率（0〜1） */
  dropChance: number;
  /** 出るポイント */
  dropPoints: { brick: number; hard: number };
  /**
   * デモ用「＋N分」ボタンを出すか。
   * ボタンは実際に飛ばなくてもポイントが入るので、本番（不正防止）では false にして
   * 飛行ログファイルからの登録だけにする。ミーティングのデモのあいだは true。
   */
  allowDemoFlights: boolean;
  /** デモ用「飛んだことにする」ボタンの分数 */
  demoFlightMinutes: number[];
};

export const BLOCK_RACE_CONFIG: BlockRaceConfig = {
  stageId: "classic-13",
  blockCost: { brick: 5, hard: 12 }, // 仮。強化は 10〜15pt の範囲で調整する想定
  allowOpponentPath: false,
  useTeamMultiplier: true,
  bombRange: 1,
  dropChance: 0.25,                // 仮：4個に1個くらい
  dropPoints: { brick: 2, hard: 5 }, // 仮：壊したコストの4割ほどが戻る
  allowDemoFlights: true,          // 本番では false（不正防止）
  demoFlightMinutes: [5, 15, 30],
};

/**
 * デモ用の部員（7人想定：4人対3人）。名前は仮。
 * 実運用では既存のメンバー情報（src/store/me.ts／Supabase）に置き換える想定。
 */
export type Player = { id: string; name: string; team: TeamId };

export const DEMO_ROSTER: Player[] = [
  { id: "a1", name: "A1", team: "A" },
  { id: "a2", name: "A2", team: "A" },
  { id: "a3", name: "A3", team: "A" },
  { id: "a4", name: "A4", team: "A" },
  { id: "b1", name: "B1", team: "B" },
  { id: "b2", name: "B2", team: "B" },
  { id: "b3", name: "B3", team: "B" },
];
