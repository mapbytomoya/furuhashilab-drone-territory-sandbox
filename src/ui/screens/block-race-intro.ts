// Block Race の「ローディング」と「遊び方（ルール説明）」。
//
// - ローディング：画面を開いたときに短く出すタイトル画面（タップで飛ばせる）
// - 遊び方：5ページのカード。各ページに小さなドット絵のアニメーションと短い文章
//   初めて開いたときは自動で出し、あとは画面の「遊び方」ボタンからいつでも開ける
//
// 文章の数字（1分=1pt、ブロックの値段など）は設定から取り、ここに直接書かない
// （設定を変えると説明も変わる。ルールと説明が食い違わないように）。
import { BLOCK_RACE_CONFIG } from "../../block-race/config";
import type { BlockRaceConfig } from "../../block-race/config";
import { DAILY_CAP_MINUTES, POINTS_PER_MINUTE } from "../../block-race/points";
import { SPRITES } from "../../block-race/sprites";
import "./block-race-intro.css";

/** 「遊び方」を一度見たか。ゲームのデータとは別の、表示のための印 */
export const INTRO_SEEN_KEY = "drone-territory-block-race-intro-v1";

export function introSeen(seenKey = INTRO_SEEN_KEY): boolean {
  try {
    return localStorage.getItem(seenKey) === "1";
  } catch {
    return false;
  }
}

export function markIntroSeen(seenKey = INTRO_SEEN_KEY): void {
  try {
    localStorage.setItem(seenKey, "1");
  } catch {
    /* 保存できなくても遊べる */
  }
}

export function resetIntroSeen(seenKey = INTRO_SEEN_KEY): void {
  try {
    localStorage.removeItem(seenKey);
  } catch {
    /* 何もしない */
  }
}

// ---------------------------------------------------------------------------
// 小さな場面（ドット絵のマスを並べ、その上に動く絵を重ねる）

// 場面の地図の凡例（盤面と同じ文字＋開拓済みの "o"）
const TILE: Record<string, string> = {
  A: SPRITES.base.A,
  a: SPRITES.safe.A,
  o: SPRITES.path.A,
  ".": SPRITES.brick,
  H: SPRITES.hard,
  "#": SPRITES.wall,
  _: SPRITES.grass,
  G: SPRITES.goal,
};

export type Sprite = { r: number; c: number; img: string; cls: string; html?: string };

export function scene(map: string[], sprites: Sprite[], extraClass: string): string {
  const rows = map.length;
  const cols = map[0].length;
  const tiles = map.join("").split("").map((ch) => `<i style="background-image:${TILE[ch]}"></i>`).join("");
  const over = sprites.map((s) =>
    `<span class="bri-obj ${s.cls}" style="left:${(s.c / cols) * 100}%;top:${(s.r / rows) * 100}%;width:${100 / cols}%;height:${100 / rows}%;${s.img ? `background-image:${s.img}` : ""}">${s.html ?? ""}</span>`,
  ).join("");
  return `<div class="bri-scene ${extraClass}" style="grid-template-columns:repeat(${cols},1fr);aspect-ratio:${cols}/${rows}" aria-hidden="true">${tiles}${over}</div>`;
}

export type Page = { title: string; body: string; scene: string };

export function introPages(cfg: BlockRaceConfig = BLOCK_RACE_CONFIG): Page[] {
  const n = (v: number) => `<b class="num">${v}</b>`;
  const dropEvery = cfg.dropChance > 0 ? Math.round(1 / cfg.dropChance) : 0;
  return [
    {
      title: "飛ぶとポイントがたまる",
      body: `ドローンの飛行ログを登録すると、${n(1)}分＝${n(POINTS_PER_MINUTE)}pt。1人1日${n(DAILY_CAP_MINUTES)}分まで数えます。人数の少ないチームには倍率がかかります。ポイントはチームみんなの共有財布。`,
      scene: scene(["_____"], [
        { r: 0, c: 0, img: SPRITES.drone.A, cls: "s1-drone" },
        { r: 0, c: 1, img: SPRITES.coin, cls: "s1-coin d1", html: "<b>+1</b>" },
        { r: 0, c: 2, img: SPRITES.coin, cls: "s1-coin d2", html: "<b>+1</b>" },
        { r: 0, c: 3, img: SPRITES.coin, cls: "s1-coin d3", html: "<b>+1</b>" },
      ], "s1"),
    },
    {
      title: "ドローンをブロックの隣へ",
      body: "光っているブロックをタップすると、自分のチームのドローンが隣まで飛んでいきます。動けるのは、基地からつながった自分たちの道の上だけ。",
      scene: scene(["Aaa.H"], [
        { r: 0, c: 3, img: "", cls: "s2-tap" },
        { r: 0, c: 0, img: SPRITES.drone.A, cls: "s2-drone" },
        { r: 0, c: 2, img: SPRITES.bomb.A, cls: "s2-bomb" },
      ], "s2"),
    },
    {
      title: "爆弾でブロックを壊す",
      body: `「爆弾を置く」で、爆風が上下左右に${n(cfg.bombRange)}マス広がり、当たったブロックが壊れます。使うポイントは、レンガ${n(cfg.blockCost.brick)}pt・鉄板${n(cfg.blockCost.hard)}pt。石の壁は壊せません。足りないときは安いブロックから足りる分だけ。`,
      scene: scene(["#o#", "oao", "#o#"], [
        { r: 1, c: 1, img: SPRITES.bomb.A, cls: "s3-bomb" },
        { r: 0, c: 1, img: SPRITES.brick, cls: "s3-brick" },
        { r: 1, c: 0, img: SPRITES.brick, cls: "s3-brick" },
        { r: 1, c: 2, img: SPRITES.brick, cls: "s3-brick" },
        { r: 2, c: 1, img: SPRITES.brick, cls: "s3-brick" },
        { r: 1, c: 1, img: SPRITES.blast, cls: "s3-flame is-center" },
        { r: 0, c: 1, img: SPRITES.blast, cls: "s3-flame" },
        { r: 1, c: 0, img: SPRITES.blast, cls: "s3-flame" },
        { r: 1, c: 2, img: SPRITES.blast, cls: "s3-flame" },
        { r: 2, c: 1, img: SPRITES.blast, cls: "s3-flame" },
        { r: 0, c: 1, img: "", cls: "s3-cost", html: `<b>−${cfg.blockCost.brick * 4}</b>` },
      ], "s3"),
    },
    {
      title: "たまにポイントが出る",
      body: dropEvery
        ? `壊したブロックから、だいたい${n(dropEvery)}個に1個の割合でポイントが出ます（レンガ${n(cfg.dropPoints.brick)}pt・鉄板${n(cfg.dropPoints.hard)}pt）。拾うのは爆弾を置いた人。`
        : "このステージでは、ブロックからポイントは出ません。",
      scene: scene(["aoa"], [
        { r: 0, c: 1, img: SPRITES.brick, cls: "s4-brick" },
        { r: 0, c: 1, img: SPRITES.blast, cls: "s4-flame" },
        { r: 0, c: 1, img: SPRITES.coin, cls: "s4-coin", html: `<b>+${cfg.dropPoints.brick}</b>` },
      ], "s4"),
    },
    {
      title: "先に旗まで道を開いたら勝ち",
      body: "左上の Team A と右下の Team B が、中央の旗をめざして競争。先に道を開いたチームの勝ちです。ゴールを開いた人と、ポイント獲得ランキングが出ます。壊した道と個人の記録は残ります。",
      scene: scene(["AaooG"], [
        { r: 0, c: 2, img: SPRITES.brick, cls: "s5-brick b1" },
        { r: 0, c: 3, img: SPRITES.hard, cls: "s5-brick b2" },
        { r: 0, c: 1, img: SPRITES.drone.A, cls: "s5-drone" },
        { r: 0, c: 4, img: "", cls: "s5-goal", html: "<b>GOAL!</b>" },
      ], "s5"),
    },
  ];
}

// ---------------------------------------------------------------------------
// ローディング

const TIPS = [
  "鉄板はレンガより高い。回り道の方が安いこともある",
  "白い点は、いちばん安くゴールに着く道の目安",
  "爆風は十字に広がる。置く場所でポイントの使い方が変わる",
  "負けても、開いた道と個人の記録は残る",
];

/** ローディング画面。ms 後（またはタップ）に消えて onDone を呼ぶ */
export function showLoading(parent: HTMLElement, ms: number, onDone: () => void): HTMLElement {
  const el = document.createElement("div");
  el.className = "bri-loading";
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", "読み込み中");
  const tip = TIPS[Math.floor(Date.now() / 1000) % TIPS.length];
  el.innerHTML = `
    <div class="bri-loading-inner">
      <div class="bri-loading-sky">
        <span class="bri-loading-drone" style="background-image:${SPRITES.drone.A}"></span>
        <span class="bri-loading-drone is-b" style="background-image:${SPRITES.drone.B}"></span>
      </div>
      <div class="bri-loading-title">BLOCK<br>RACE</div>
      <div class="bri-loading-bricks">${[0, 1, 2, 3, 4, 5].map((i) => `<i style="--i:${i};background-image:${SPRITES.brick}"></i>`).join("")}</div>
      <div class="bri-loading-bar"><span style="animation-duration:${ms}ms"></span></div>
      <div class="bri-loading-text">LOADING<span>...</span></div>
      <p class="bri-loading-tip">ヒント：${tip}</p>
    </div>`;
  parent.append(el);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    el.classList.add("is-done");
    window.setTimeout(() => el.remove(), 320);
    onDone();
  };
  el.addEventListener("click", finish);
  window.setTimeout(finish, ms);
  return el;
}

// ---------------------------------------------------------------------------
// 遊び方

/**
 * 遊び方のカードを開く。閉じたら onClose。
 * opts.pages・opts.seenKey で、別のモード（戦略版）のページと「見た」印を使える
 */
export function openIntro(
  parent: HTMLElement,
  onClose: () => void,
  cfg: BlockRaceConfig = BLOCK_RACE_CONFIG,
  opts: { pages?: Page[]; seenKey?: string; label?: string } = {},
): HTMLElement {
  const pages = opts.pages ?? introPages(cfg);
  let i = 0;
  const el = document.createElement("div");
  el.className = "bri-intro";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", opts.label ?? "Block Race の遊び方");
  parent.append(el);

  const close = () => {
    markIntroSeen(opts.seenKey);
    el.remove();
    onClose();
  };

  const draw = () => {
    const p = pages[i];
    const last = i === pages.length - 1;
    el.innerHTML = `
      <div class="bri-card">
        <div class="bri-head">
          <span class="bri-step">遊び方 ${i + 1} / ${pages.length}</span>
          <button class="bri-skip">${last ? "閉じる" : "とばす"}</button>
        </div>
        <div class="bri-stage" data-page="${i}">${p.scene}</div>
        <h2 class="bri-title">${p.title}</h2>
        <p class="bri-body">${p.body}</p>
        <div class="bri-dots">${pages.map((_, j) => `<i class="${j === i ? "is-on" : ""}"></i>`).join("")}</div>
        <div class="bri-nav">
          <button class="bri-prev"${i === 0 ? " disabled" : ""}>もどる</button>
          <button class="bri-next">${last ? "はじめる" : "つぎへ"}</button>
        </div>
      </div>`;
  };

  el.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (!b) return;
    if (b.matches(".bri-skip")) close();
    else if (b.matches(".bri-prev") && i > 0) { i -= 1; draw(); }
    else if (b.matches(".bri-next")) {
      if (i === pages.length - 1) close();
      else { i += 1; draw(); }
    }
  });
  draw();
  return el;
}
