// Block Race のマスの絵（16×16 のドット絵）。
//
// 既存ゲームの画像は使わず、ここで規則から1ドットずつ描いたオリジナル。
// 16bit 時代の家庭用ゲーム機の雰囲気（少ない色・はっきりした陰影）を目指している。
//
// 色について：既存画面の決まり（色は tokens.css からだけ）に対し、ドット絵の中の色だけは
// ここに置いた実験用のパレットを使う。チームの色は tokens.css と同じ青（#378ADD）・橙（#D85A30）。
// 色の違いが分かりにくい人のため、マスの種類は模様でも区別する
//   レンガ＝横長の積み目 / 強化＝鋲（びょう）付きの鉄板 / 壁＝大きな石 / 草地＝草の房
//   Team A の開拓路＝斜めの縞 / Team B の開拓路＝丸い点 / ゴール＝市松模様と旗
import type { TeamId } from "./config";

type Px = string | null; // 1ドットの色（null は透明）
type Painter = (x: number, y: number) => Px;

const N = 16;

/** 16×16 の絵を SVG の data URL にする。横に同じ色が続くところは1つの四角にまとめる */
function sprite(paint: Painter): string {
  let rects = "";
  for (let y = 0; y < N; y++) {
    let x = 0;
    while (x < N) {
      const c = paint(x, y);
      let w = 1;
      while (x + w < N && paint(x + w, y) === c) w++;
      if (c) rects += `<rect x="${x}" y="${y}" width="${w}" height="1" fill="${c}"/>`;
      x += w;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">${rects}</svg>`;
  // style 属性（二重引用符）の中に書くので、url() は一重引用符で囲む
  return `url('data:image/svg+xml,${encodeURIComponent(svg)}')`;
}

const TEAM = {
  A: { main: "#378ADD", light: "#CFE3F7", mid: "#8DBCEB", dark: "#1F5E9E" },
  B: { main: "#D85A30", light: "#F8DACB", mid: "#EDA27F", dark: "#99391A" },
} as const;

// --- 草地：緑の地面に草の房 -------------------------------------------------
const TUFTS: [number, number][] = [[2, 3], [10, 2], [6, 7], [13, 9], [3, 12], [9, 13]];
const grass = sprite((x, y) => {
  for (const [tx, ty] of TUFTS) {
    if (y === ty && (x === tx || x === tx + 2)) return "#3F7D28";
    if (y === ty + 1 && x >= tx && x <= tx + 2) return "#3F7D28";
    if (y === ty - 1 && x === tx + 1) return "#86C55A";
  }
  return (x * 7 + y * 3) % 11 === 0 ? "#6DB047" : "#5DA03A";
});

// --- 通常ブロック：レンガ -----------------------------------------------------
const brick = sprite((x, y) => {
  const row = Math.floor(y / 4);
  const off = row % 2 === 0 ? 0 : 4;
  // 1個ずつのブロックに見えるよう、外周に濃い縁と明るい縁を付ける（並ぶと1枚の壁に見えてしまうため）
  if (x === 15 || y === 15) return "#4A1E0C";
  if (x === 0 || y === 0) return "#E89A6C";
  if (y % 4 === 3) return "#C9B79C";             // 横の目地
  if ((x + off) % 8 === 7) return "#C9B79C";      // 縦の目地
  if (y % 4 === 0) return "#D6794A";              // 上の明るい縁
  if (y % 4 === 2) return "#7E3517";              // 下の影
  return "#B4532A";
});

// --- 強化ブロック：鋲の付いた鉄板 ---------------------------------------------
const RIVETS: [number, number][] = [[3, 3], [11, 3], [3, 11], [11, 11]];
const hard = sprite((x, y) => {
  if (x === 0 || y === 0) return "#D7DEE8";
  if (x === 15 || y === 15) return "#3E4654";
  if (x === 1 || y === 1) return "#B9C3D1";
  if (x === 14 || y === 14) return "#5A6474";
  for (const [rx, ry] of RIVETS) {
    if ((x === rx || x === rx + 1) && (y === ry || y === ry + 1)) return x === rx && y === ry ? "#FFFFFF" : "#E6ECF3";
  }
  if (x === y || x === 15 - y) return "#727E92"; // 斜めの補強
  return "#8E9AAD";
});

// --- 壊せない壁：大きな石 -----------------------------------------------------
const wall = sprite((x, y) => {
  const top = y < 8;
  const seam = top ? 8 : 4;
  if (y === 7 || y === 15) return "#1E2127";
  if (x === seam - 1 || (top && x === 15) || (!top && x === 12)) return "#1E2127";
  if (y === 0 || y === 8) return "#6A707C";
  if (x === 0 || x === seam || (!top && x === 13)) return "#555B66";
  return (x + y) % 5 === 0 ? "#454A54" : "#3B3F48";
});

// --- 開拓路：A は斜めの縞、B は丸い点 -----------------------------------------
function path(team: TeamId, safe: boolean): string {
  const t = TEAM[team];
  return sprite((x, y) => {
    if (safe && (x === 0 || y === 0 || x === 15 || y === 15)) return t.mid;
    if (team === "A") return (x + y) % 6 < 2 ? t.mid : t.light;
    const dx = x % 6;
    const dy = y % 6;
    return (dx === 2 || dx === 3) && (dy === 2 || dy === 3) ? t.mid : t.light;
  });
}

// --- 基地：ドローンの離着陸地点（ヘリパッド） ---------------------------------
const H_MARK = [
  "x...x",
  "x...x",
  "xxxxx",
  "x...x",
  "x...x",
];
function base(team: TeamId): string {
  const t = TEAM[team];
  return sprite((x, y) => {
    const dx = x - 7.5;
    const dy = y - 7.5;
    const d = Math.sqrt(dx * dx + dy * dy);
    const hx = x - 6;
    const hy = y - 5;
    if (hx >= 0 && hx < 5 && hy >= 0 && hy < 5 && H_MARK[hy][hx] === "x") return "#FFFFFF";
    if (d < 5.2) return t.main;
    if (d < 6.4) return "#FFFFFF";
    if (d < 7.6) return t.dark;
    return t.light;
  });
}

// --- ゴール：市松模様の床と旗 -------------------------------------------------
const goal = sprite((x, y) => {
  if (x === 4 && y >= 2 && y <= 14) return "#5A4632";           // 旗ざお
  if (y === 1 && (x === 4)) return "#F2C230";                   // 先端
  const wave = x >= 9 && x <= 10 ? 1 : 0;
  if (x >= 5 && x <= 13 && y >= 2 + wave && y <= 7 + wave) {
    return y === 7 + wave || x === 13 ? "#C9971B" : "#F2C230"; // 旗
  }
  if (y === 15 && x >= 2 && x <= 6) return "#5A4632";           // 台
  return (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? "#F4EDD2" : "#D9CBA0";
});

// --- 爆弾：ブロックを壊すときに置く。丸い本体に、チーム色の帯と導火線 -------------
function bomb(team: TeamId): string {
  const t = TEAM[team];
  return sprite((x, y) => {
    const dx = x - 7.5;
    const dy = y - 9;
    const d = Math.sqrt(dx * dx + dy * dy);
    // 導火線（右上へ曲がる）と口金
    if ((x === 10 && y === 2) || (x === 11 && y === 1) || (x === 9 && y === 3)) return "#8A6A3A";
    if (y >= 3 && y <= 4 && x >= 6 && x <= 9) return y === 3 ? "#B9C3D1" : "#727E92";
    if (d > 6.2) return null;
    if (d > 5.4) return "#101216";                        // 輪郭
    if (dx > -6 && dy > -1 && dy < 1.5) return t.main;    // チーム色の帯
    if (dx < -1 && dy < -2 && d < 4.2 && d > 2.6) return "#6B7385"; // てかり
    if (dx < -2 && dy < -3) return "#4A5060";
    return "#24262E";
  });
}

// --- 火花：導火線の先で点滅させる -------------------------------------------
const spark = sprite((x, y) => {
  const dx = Math.abs(x - 7.5);
  const dy = Math.abs(y - 7.5);
  if (dx < 1 && dy < 1) return "#FFFFFF";
  if ((dx < 1 && dy < 4) || (dy < 1 && dx < 4)) return "#FFE066";
  if (Math.abs(dx - dy) < 1 && dx < 3) return "#FF9A2E";
  return null;
});

// --- 爆発：ぎざぎざの火の玉（白→黄→橙→赤） -----------------------------------
const blast = sprite((x, y) => {
  const dx = x - 7.5;
  const dy = y - 7.5;
  const d = Math.sqrt(dx * dx + dy * dy);
  const edge = 6.4 + 1.3 * Math.sin(Math.atan2(dy, dx) * 7); // 角度で半径を揺らしてぎざぎざに
  if (d > edge) return null;
  const r = d / edge;
  if (r < 0.3) return "#FFFFFF";
  if (r < 0.55) return "#FFE066";
  if (r < 0.8) return "#FF9A2E";
  return "#E0452B";
});

// --- ドローン（真上から見たクアッドコプター）：プレイヤーの分身。爆弾を置く役 --------
const ROTORS: [number, number][] = [[3.5, 3.5], [12.5, 3.5], [3.5, 12.5], [12.5, 12.5]];
function drone(team: TeamId): string {
  const t = TEAM[team];
  return sprite((x, y) => {
    for (const [rx, ry] of ROTORS) {
      const d = Math.hypot(x - rx, y - ry);
      if (d < 1) return "#2B2F38";          // モーター
      if (d < 2.6) return "#C9D2DE";        // 回るプロペラ（半透明に見える明るい灰）
      if (d < 3.4) return "#8E9AAD";        // プロペラガード
    }
    const onArm = Math.abs(x - y) < 1.2 || Math.abs(x + y - 15) < 1.2;
    if (x >= 5 && x <= 10 && y >= 5 && y <= 10) {
      if (y === 5 && (x === 7 || x === 8)) return "#FFFFFF"; // 前のライト
      if (x === 5 || x === 10 || y === 10) return t.dark;
      return y <= 6 ? t.light : t.main;
    }
    if (onArm) return "#3A3F4A";
    return null;
  });
}

// --- ドロップしたポイント（金のコイン） ---------------------------------------
const coin = sprite((x, y) => {
  const d = Math.hypot(x - 7.5, y - 7.5);
  if (d > 6.5) return null;
  if (d > 5.6) return "#9A6B10";
  const inP = (x === 6 && y >= 4 && y <= 11) || ((y === 4 || y === 7) && x >= 6 && x <= 9) || (x === 10 && (y === 5 || y === 6));
  if (inP) return "#9A6B10";
  return x + y < 12 ? "#FFE58A" : "#F2C230";
});

export const SPRITES = {
  drone: { A: drone("A"), B: drone("B") },
  coin,
  bomb: { A: bomb("A"), B: bomb("B") },
  spark,
  blast,
  grass,
  brick,
  hard,
  wall,
  goal,
  path: { A: path("A", false), B: path("B", false) },
  safe: { A: path("A", true), B: path("B", true) },
  base: { A: base("A"), B: base("B") },
};
