// Block Race 戦略版（experiment/block-race-strategy）のルールの数値。
//
// 従来の Block Race（共通盤面・先にゴールしたら勝ち）との比較のための個人的な実験。
// 違いは4つだけ：
//   1. 各チームに「同じ初期盤面」を1枚ずつ配る（相手の操作は自分の盤面に影響しない）
//   2. 1ステージで使えるポイントの累計に上限（使用枠）がある
//   3. 勝敗は Speed Score（ゴールの早さ）＋ Destruction Score（壊したブロック数）の合計点
//   4. 1ステージは決まった期間（初期 7日）。ゴールへの道が開いても自動では終わらず、
//      「今ゴールする」か「残りのポイントでさらに壊す」かをプレイヤーが選ぶ。ゴールしたらそこで攻略終了
// ブロックの値段・爆風の広さ・ドロップ・ポイントの稼ぎ方は従来版の設定（../config.ts）をそのまま使う。
// 値はすべて仮。docs/experiments/block-race-strategy.md の検証結果を見て調整する。
import { BLOCK_RACE_CONFIG } from "../config";
import type { BlockRaceConfig } from "../config";

export type ScoreRules = {
  /** Speed Score の満点（ステージ開始と同時にゴールしたときの点） */
  speedMax: number;
  /** Destruction Score の満点 */
  destructionMax: number;
  /**
   * Destruction Score が満点になる破壊数。
   * null なら「初期盤面の壊せるブロックの総数」（提案どおりの式）。
   * 使用枠のせいで総数までは壊せないので、実質の配点を調整したいときに数を入れる（検証結果の資料を参照）。
   */
  destructionTarget: number | null;
};

export type StrategyConfig = BlockRaceConfig & {
  /** ステージの期間（時間）。初期 7日 = 168時間 */
  stageHours: number;
  /** 1ステージで使えるポイントの累計の上限（保有の上限ではない） */
  spendCap: number;
  score: ScoreRules;
  /** ゴールしたあともブロックを壊せるか（初期：壊せない） */
  breakAfterGoal: boolean;
  /**
   * ゴールをプレイヤーが選ぶか（初期：選ぶ）。
   * true：道が開いても攻略は続き、「ゴールする」操作（またはドローンをゴールへ動かす）で Speed が確定する。
   * false / 未設定：道が開いた時点で自動でゴール（この設定ができる前に始めたステージはこちらで再生する）。
   */
  goalChoice?: boolean;
  /** デモ用の「時間を進める」ボタン（時間）。空なら出さない。本番では空にする */
  demoSkipHours: number[];
};

export const STRATEGY_CONFIG: StrategyConfig = {
  ...BLOCK_RACE_CONFIG,
  stageId: "strategy-13",
  stageHours: 7 * 24,
  // 提案の初期値は 100pt だったが、爆弾は隣のブロックも巻き込んで壊すため、ゴールまでの実際の最小は 87pt（16個）。
  // 100pt だと寄り道できるのは2個ほどで、攻略のしかたによる差がほぼ出ない → 120pt を提案（検証結果は資料を参照）
  spendCap: 120,
  // 提案の式（初期盤面の壊せるブロック総数 113 個で満点）だと、使用枠の中で壊せるのは 20〜25 個で
  // Destruction は 100 点前後にしかならない → 50個で満点を提案。null にすると提案どおりの式に戻る
  score: { speedMax: 500, destructionMax: 500, destructionTarget: 50 },
  breakAfterGoal: false,
  goalChoice: true,
  demoSkipHours: [6, 24],
};
