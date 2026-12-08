// Block Race 戦略版の「遊び方」のページ。
// 絵（ドット絵の小さな場面）と部品は従来版（block-race-intro.ts）のものをそのまま使い、
// 文章だけ戦略版のルールに合わせる。数字は設定から取る。
import { SPRITES } from "../../block-race/sprites";
import type { StrategyConfig } from "../../block-race/strategy/config";
import { STRATEGY_CONFIG } from "../../block-race/strategy/config";
import type { Page } from "./block-race-intro";
import { introPages, scene } from "./block-race-intro";

export const STRATEGY_INTRO_SEEN_KEY = "drone-territory-block-race-strategy-intro-v1";

export function strategyIntroPages(cfg: StrategyConfig = STRATEGY_CONFIG): Page[] {
  const base = introPages(cfg);
  const n = (v: number) => `<b class="num">${v}</b>`;
  const days = Math.round((cfg.stageHours / 24) * 10) / 10;
  const target = cfg.score.destructionTarget;
  return [
    base[0],
    {
      title: "チームごとに同じ盤面",
      body: `Team A も Team B も、まったく同じ盤面を1枚ずつ持ち、どちらも左上から中央の旗をめざします。相手の爆弾は自分の盤面に影響しません。1ステージは${n(days)}日間。`,
      scene: base[1].scene,
    },
    {
      title: "タップして、確かめてから爆弾",
      body: `点線で光るブロックをタップすると、ドローンがその隣へ移動し、そこに爆弾を置いたときの<b>使うポイント</b>と<b>増える得点</b>が出ます。「置く」で爆弾（同じブロックをもう一度タップしても置けます）。爆風は上下左右に${n(cfg.bombRange)}マス広がり、当たったブロックが壊れます。使うポイントはレンガ${n(cfg.blockCost.brick)}pt・鉄板${n(cfg.blockCost.hard)}pt。石の壁は壊せません。`,
      scene: base[2].scene,
    },
    {
      title: "使えるのは1ステージ " + cfg.spendCap + "pt まで",
      body: `飛んで稼いだポイントは何点でもためられますが、1ステージで爆弾に使える合計は${n(cfg.spendCap)}ptまで。ブロックから出たポイントを拾っても、この上限は増えません。爆弾は隣のブロックも巻き込むので、置く場所で使う量が変わります。`,
      scene: scene(["aoo.."], [
        { r: 0, c: 0, img: SPRITES.drone.A, cls: "s1-drone" },
        { r: 0, c: 1, img: SPRITES.coin, cls: "s1-coin d1", html: "<b>+1</b>" },
        { r: 0, c: 2, img: SPRITES.coin, cls: "s1-coin d2", html: "<b>+1</b>" },
        { r: 0, c: 3, img: SPRITES.coin, cls: "s1-coin d3", html: "<b>MAX</b>" },
      ], "s1"),
    },
    {
      title: "速さ＋壊した数で勝負",
      body: `得点は ${n(cfg.score.speedMax + cfg.score.destructionMax)} 点満点。Speed（早くゴールするほど高い・最大${n(cfg.score.speedMax)}点）と Destruction（壊したブロックが多いほど高い・${target ? `${n(target)}個で` : "全部壊すと"}${n(cfg.score.destructionMax)}点）の合計です。ゴールへの道が開いても自動では終わりません。「今ゴールして Speed を確定する」か「残りのポイントでさらに壊す」かを選べます。ゴールするとその盤面は終了し、もう壊せません。`,
      scene: base[4].scene,
    },
    {
      title: "結果は両チームが終わったら",
      body: `両チームがゴールするか、${n(days)}日たったら、合計点の高いチームの勝ち（同点は引き分け）。期間内にゴールしないと（道が開いていても「ゴールする」を押さないと）Speed は0点です。飛行の記録と個人の通算は、ゴール後も上限に達した後も残ります。`,
      scene: base[4].scene,
    },
  ];
}
