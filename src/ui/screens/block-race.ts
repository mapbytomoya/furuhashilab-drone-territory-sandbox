// Block Race 画面（#/block-race）。個人提案の実験モード。
//
// 既存の陣取り（#/home）とは独立している。オンボーディング（チーム・名前の登録）がなくても開ける。
// 1台の端末で両チームを切り替えて操作し、対戦をシミュレーションする想定（ミーティングのデモ用）。
//
// 操作：自チームのドローンを自陣の道の上で動かし、爆弾を置く。爆風が上下左右のブロックを壊す。
// 画面は「出来事を保存 → 全部を再生して描き直す」だけ。ルールはすべて src/block-race/engine.ts にあり、
// この画面ではポイントや可否を計算し直さない（ドローンの位置だけは表示用に画面が持つ）。
import type { RouterContext } from "../router";
import { BLOCK_RACE_CONFIG, TEAM_IDS } from "../../block-race/config";
import type { Player, TeamId } from "../../block-race/config";
import {
  BREAK_FAIL_TEXT, blastPath, breakableCells, checkBomb, checkBreak, pointRanking, reachableRegion,
} from "../../block-race/engine";
import type { RunView, SessionView } from "../../block-race/session";
import { buildSession, progressOf } from "../../block-race/session";
import { currentMultiplier, minutesForPoints } from "../../block-race/points";
import { RaceStore } from "../../block-race/store";
import { SPRITES } from "../../block-race/sprites";
import { neighbors4, parseKey, tileAt } from "../../block-race/stage";
import type { CellKey, Tile } from "../../block-race/stage";
import { parseFlightLog } from "../../flightlog";
import { fmtHM, fmtTimeJa, fmtDateJa } from "../format";
import "../../block-race/block-race.css";
import { introSeen, openIntro, resetIntroSeen, showLoading } from "./block-race-intro";
import { recordIssue, startCapture, stopCapture } from "../../block-race/diagnostics";
import { isPagesDemo } from "../../block-race/env";
import { STORAGE_KEY } from "../../block-race/store";
import type { GameSnapshot } from "./block-race-check";
import { openCheckPanel } from "./block-race-check";

const cfg = BLOCK_RACE_CONFIG;

type RecordsTab = "team" | "people" | "log" | "past";

type UiState = {
  team: TeamId;
  player: Record<TeamId, string>;
  selected: CellKey | null;
  showRoute: boolean;
  tab: RecordsTab;
  confirm: "new" | "wipe" | null;
};

let root: HTMLElement | null = null;
let store: RaceStore;
let ui: UiState;
let view: SessionView;
let toastTimer: number | undefined;
let busy = false; // ドローンの移動中・爆弾の爆発待ちは、次の操作を受け付けない
const timers = new Set<number>();

// 導火線が燃える時間と、ドローンが1マス進む時間（ミリ秒）
const FUSE_MS = 900;
// 開いたときのローディング画面の長さ（タップで飛ばせる）
const LOADING_MS = 1400;
const STEP_MS = 90;

const TEAM_LABEL: Record<TeamId, string> = { A: "Team A", B: "Team B" };
const TEAM_SIDE: Record<TeamId, string> = { A: "左上スタート", B: "右下スタート" };

function later(fn: () => void, ms: number): void {
  const id = window.setTimeout(() => {
    timers.delete(id);
    if (root) fn();
  }, ms);
  timers.add(id);
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function nameOf(id: string): string {
  return view.roster.find((p) => p.id === id)?.name ?? "（不明）";
}

function cellLabel(k: CellKey): string {
  const [r, c] = parseKey(k);
  return `${r + 1}行${c + 1}列`;
}

function tileName(t: Tile): string {
  switch (t.kind) {
    case "brick": return "レンガ（通常ブロック）";
    case "hard": return "鉄板（強化ブロック）";
    case "wall": return "石の壁（壊せない）";
    case "grass": return "草地（最初から通れる）";
    case "goal": return "ゴール";
    case "base": return `${TEAM_LABEL[t.team!]} の基地（離着陸地点）`;
    case "safe": return `${TEAM_LABEL[t.team!]} の安全地帯`;
  }
}

function spriteFor(cur: RunView, k: CellKey): string {
  const t = tileAt(cur.stage, k)!;
  const o = cur.state.opened[k];
  if (o) return SPRITES.path[o.team];
  switch (t.kind) {
    case "brick": return SPRITES.brick;
    case "hard": return SPRITES.hard;
    case "wall": return SPRITES.wall;
    case "grass": return SPRITES.grass;
    case "goal": return SPRITES.goal;
    case "base": return SPRITES.base[t.team!];
    case "safe": return SPRITES.safe[t.team!];
  }
}

// ---------------------------------------------------------------------------
// ドローンの位置

function regionOf(team: TeamId): Set<CellKey> {
  return reachableRegion(view.current.stage, cfg, view.current.state.opened, team);
}

/** ドローンのいるマス。保存した位置が自陣でなくなっていたら基地に戻す */
function droneAt(team: TeamId): CellKey {
  const saved = view.current.run.drones?.[team];
  if (saved && regionOf(team).has(saved)) return saved;
  return view.current.stage.bases[team];
}

/** 自陣の中で from から to までの道順（幅優先探索）。たどれなければ null */
function walkPath(team: TeamId, from: CellKey, to: CellKey): CellKey[] | null {
  const region = regionOf(team);
  if (!region.has(to)) return null;
  const prev = new Map<CellKey, CellKey | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const n of neighbors4(view.current.stage, cur)) {
      if (region.has(n) && !prev.has(n)) {
        prev.set(n, cur);
        queue.push(n);
      }
    }
  }
  if (!prev.has(to)) return null;
  const path: CellKey[] = [];
  for (let k: CellKey | null = to; k && k !== from; k = prev.get(k) ?? null) path.unshift(k);
  return path;
}

/** ブロックを壊すために立つマス：そのブロックに隣り合う自陣のマスのうち、ドローンから近いもの */
function standingSpotFor(team: TeamId, block: CellKey): CellKey | null {
  const region = regionOf(team);
  const from = droneAt(team);
  let best: { k: CellKey; len: number } | null = null;
  for (const n of neighbors4(view.current.stage, block)) {
    if (!region.has(n)) continue;
    const len = n === from ? 0 : walkPath(team, from, n)?.length ?? Infinity;
    if (!best || len < best.len) best = { k: n, len };
  }
  return best?.k ?? null;
}

// ---------------------------------------------------------------------------
// 描画

function renderScore(cur: RunView): string {
  return TEAM_IDS.map((t) => {
    const ts = cur.state.teams[t];
    const won = cur.state.winner === t;
    const route = cur.routes[t];
    const prog = Math.round(progressOf(cur, t) * 100);
    const mult = currentMultiplier(view.roster, t, cfg);
    const members = view.roster.filter((p) => p.team === t).length;
    const remaining = Number.isFinite(route.cost) ? route.cost : null;
    const need = remaining === null ? null : Math.max(0, remaining - ts.points);
    const goalLine = won
      ? `<b>ゴール開通！</b>`
      : remaining === null
        ? `ゴールへの道がふさがれています`
        : `ゴールまで最低 <b class="num">${remaining}</b>pt` +
          (need! > 0 ? `<br><span class="br-sub">あと ${need}pt ≈ 約${minutesForPoints(need!, mult)}分の飛行</span>`
                     : `<br><span class="br-sub">保有ポイントで開通できます</span>`);
    return `
      <div class="br-team br-team-${t}${ui.team === t ? " is-active" : ""}${won ? " is-winner" : ""}">
        <div class="br-team-head">
          <span class="br-team-name">${TEAM_LABEL[t]}</span>
          <span class="br-team-meta">${members}人${mult !== 1 ? ` ・倍率×${mult.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}` : ""}</span>
        </div>
        <div class="br-team-points"><span class="num">${ts.points}</span><small>pt 保有</small></div>
        <div class="br-progress" role="progressbar" aria-valuenow="${prog}" aria-valuemin="0" aria-valuemax="100" aria-label="${TEAM_LABEL[t]} のゴールまでの進捗">
          <span style="width:${prog}%"></span>
        </div>
        <div class="br-team-goal">${goalLine}</div>
        <div class="br-team-foot">破壊 <b class="num">${ts.broken}</b> ・累計 <b class="num">${ts.earned}</b>pt${ts.dropped ? ` ・拾った <b class="num">${ts.dropped}</b>pt` : ""}</div>
      </div>`;
  }).join("");
}

function renderControl(cur: RunView): string {
  const teamTabs = TEAM_IDS.map((t) => `
    <button class="br-seg br-seg-${t}${ui.team === t ? " is-on" : ""}" data-team="${t}" aria-pressed="${ui.team === t}">
      ${TEAM_LABEL[t]}<small>${TEAM_SIDE[t]}</small>
    </button>`).join("");
  const players = view.roster.filter((p) => p.team === ui.team).map((p) => `
    <button class="br-chip${ui.player[ui.team] === p.id ? " is-on" : ""}" data-player="${p.id}" aria-pressed="${ui.player[ui.team] === p.id}">${esc(p.name)}</button>`).join("");
  // デモ用の「＋N分」は設定で消せる（本番では不正防止のため出さず、ログファイルからだけ登録する）
  const flights = cfg.allowDemoFlights
    ? cfg.demoFlightMinutes.map((m) => `<button class="br-btn br-fly" data-min="${m}">＋${m}分<small>デモ</small></button>`).join("")
    : "";

  const pts = cur.state.teams[ui.team].points;
  let hint = "";
  if (cur.state.winner) {
    hint = `このステージは ${TEAM_LABEL[cur.state.winner]} の勝ちで決着しました。`;
  } else {
    const bc = breakableCells(cur.stage, cfg, cur.state, ui.team);
    if (bc.some((b) => b.affordable)) {
      hint = `点線で光るブロックをタップ → ドローンが隣へ移動 → <b>爆弾</b>で壊す（保有 ${pts}pt）。`;
    } else if (bc.length > 0) {
      const cheapest = Math.min(...bc.map((b) => checkBreak(cur.stage, cfg, cur.state, ui.team, b.key).cost));
      const short = cheapest - pts;
      hint = `次のブロックまで あと <b>${short}pt</b>（約${minutesForPoints(short, currentMultiplier(view.roster, ui.team, cfg))}分の飛行）。`;
    }
  }

  return `
    <div class="br-seg-row" role="group" aria-label="操作するチーム">${teamTabs}</div>
    <div class="br-row"><span class="br-label">操作する人</span><div class="br-chips">${players}</div></div>
    <div class="br-row"><span class="br-label">飛行を記録</span>
      <div class="br-chips">${flights}
        <label class="br-btn br-file">ログファイル<small>複数可</small><input type="file" class="br-file-input" multiple hidden></label>
      </div>
    </div>
    <p class="br-hint">${hint}</p>`;
}

/** マスの左上の位置と大きさ（盤面に対する割合）。ドローン・爆弾・演出の重ね合わせに使う */
function placeStyle(cur: RunView, k: CellKey): string {
  const [r, c] = parseKey(k);
  return `left:${(c / cur.stage.cols) * 100}%;top:${(r / cur.stage.rows) * 100}%;width:${100 / cur.stage.cols}%;height:${100 / cur.stage.rows}%`;
}

function renderBoard(cur: RunView): string {
  const bc = new Map(breakableCells(cur.stage, cfg, cur.state, ui.team).map((b) => [b.key, b.affordable]));
  const route = ui.showRoute && !cur.state.winner ? new Set(cur.routes[ui.team].blocks) : new Set<string>();
  // 今のドローンの位置で爆弾を置いたときの爆風（当たる・壊れる）
  const myDrone = droneAt(ui.team);
  const bomb = cur.state.winner ? null : checkBomb(cur.stage, cfg, cur.state, ui.team, myDrone);
  const willBreak = new Set(bomb?.targets.map((h) => h.key) ?? []);
  const willHit = new Set(bomb?.hits.map((h) => h.key) ?? []);

  let cells = "";
  for (let r = 0; r < cur.stage.rows; r++) {
    for (let c = 0; c < cur.stage.cols; c++) {
      const k = `${r},${c}`;
      const t = tileAt(cur.stage, k)!;
      const o = cur.state.opened[k];
      const cls = ["br-cell", `k-${o ? "open" : t.kind}`];
      if (o) cls.push(`open-${o.team}`);
      const can = bc.get(k);
      if (can === true) cls.push("is-breakable");
      if (can === false) cls.push("is-locked");
      if (willBreak.has(k)) cls.push("is-blast");
      else if (willHit.has(k)) cls.push("is-blast-short");
      if (route.has(k)) cls.push("is-route");
      if (ui.selected === k) cls.push("is-selected");
      const cost = can !== undefined || willHit.has(k) ? `<span class="br-cost">${checkBreak(cur.stage, cfg, { ...cur.state, winner: null }, ui.team, k).cost}</span>` : "";
      const label = o ? `${cellLabel(k)} ${TEAM_LABEL[o.team]} の開拓路` : `${cellLabel(k)} ${tileName(t)}`;
      cells += `<button class="${cls.join(" ")}" data-key="${k}" style="background-image:${spriteFor(cur, k)}" aria-label="${label}">${cost}</button>`;
    }
  }
  // 両チームのドローン（操作中でない方は少し薄く）
  const drones = TEAM_IDS.map((t) =>
    `<div class="br-drone br-drone-${t}${t === ui.team ? " is-mine" : ""}" data-drone="${t}" style="${placeStyle(cur, droneAt(t))};background-image:${SPRITES.drone[t]}" aria-hidden="true"></div>`,
  ).join("");
  const banner = cur.state.winner
    ? `<div class="br-board-banner br-team-${cur.state.winner}">${TEAM_LABEL[cur.state.winner]} がゴールに到達！（ゴールを開いたのは ${esc(nameOf(cur.state.winningPlayer ?? ""))}）</div>`
    : "";
  return `
    <div class="br-board" style="grid-template-columns:repeat(${cur.stage.cols},1fr)">${cells}<div class="br-layer">${drones}</div></div>
    ${banner}`;
}

function renderPanel(cur: RunView): string {
  // 上：爆弾ボタン（今のドローンの位置で何が壊れるか）
  const at = droneAt(ui.team);
  const bomb = checkBomb(cur.stage, cfg, cur.state, ui.team, at);
  const who = esc(nameOf(ui.player[ui.team]));
  let bombHtml: string;
  if (bomb.ok) {
    const parts = bomb.targets.map((h) => (tileAt(cur.stage, h.key)!.kind === "hard" ? "鉄板" : "レンガ"));
    const count = (w: string) => parts.filter((p) => p === w).length;
    const what = [count("レンガ") ? `レンガ×${count("レンガ")}` : "", count("鉄板") ? `鉄板×${count("鉄板")}` : ""].filter(Boolean).join("・");
    const short = bomb.hits.length - bomb.targets.length;
    bombHtml = `<button class="br-btn br-bomb-btn br-team-${ui.team}">
        <span class="br-bomb-icon" style="background-image:${SPRITES.bomb[ui.team]}"></span>
        ${who} が爆弾を置く<small>${what} を壊す（−${bomb.cost}pt）${short ? ` ・${short}個はポイント不足で残る` : ""}</small>
      </button>`;
  } else {
    const extra = bomb.reason === "insufficient_points"
      ? `（あと ${bomb.shortfall}pt ≈ 約${minutesForPoints(bomb.shortfall, currentMultiplier(view.roster, ui.team, cfg))}分の飛行）`
      : "";
    const msg = bomb.reason === "no_target"
      ? "ドローンの上下左右に壊せるブロックがありません。光っているブロックをタップしてドローンを動かそう"
      : `${BREAK_FAIL_TEXT[bomb.reason!]}${extra}`;
    bombHtml = `<button class="br-btn br-bomb-btn" disabled>
        <span class="br-bomb-icon" style="background-image:${SPRITES.bomb[ui.team]}"></span>爆弾を置けません<small>${msg}</small>
      </button>
      <button class="brc-open-inline brc-open">爆弾が置けない？ 動作チェック</button>`;
  }

  // 下：選んだマスの説明
  let info = `<p class="br-panel-empty">自陣の道をタップするとドローンが移動。光っているブロックをタップすると、その隣まで自動で移動します。</p>`;
  if (ui.selected) {
    const k = ui.selected;
    const t = tileAt(cur.stage, k)!;
    const o = cur.state.opened[k];
    if (o) {
      info = `<div class="br-panel-title">${cellLabel(k)}：${TEAM_LABEL[o.team]} の開拓路</div>
        <p class="br-panel-text">${esc(nameOf(o.player_id))} が ${fmtDateJa(o.at)} ${fmtTimeJa(o.at)} に開拓。壊したブロックは復活しません。</p>`;
    } else {
      const isBlock = t.kind === "brick" || t.kind === "hard";
      const check = checkBreak(cur.stage, cfg, cur.state, ui.team, k);
      const note = !isBlock ? ""
        : check.ok || check.reason === "insufficient_points" ? ""
        : `<p class="br-panel-ng">${TEAM_LABEL[ui.team]} はまだ壊せません：${BREAK_FAIL_TEXT[check.reason!]}</p>`;
      info = `<div class="br-panel-title">${cellLabel(k)}：${tileName(t)}${isBlock ? ` ・<span class="num">${check.cost}</span>pt` : ""}</div>${note}`;
    }
  }
  return bombHtml + info;
}

function renderRecords(cur: RunView): string {
  const tabs: [RecordsTab, string][] = [["team", "チーム"], ["people", "個人（通算）"], ["log", "このステージの記録"], ["past", "過去のステージ"]];
  const tabHtml = tabs.map(([id, label]) =>
    `<button class="br-tab${ui.tab === id ? " is-on" : ""}" data-tab="${id}" aria-pressed="${ui.tab === id}">${label}</button>`).join("");
  let body = "";
  if (ui.tab === "team") {
    const row = (label: string, f: (t: TeamId) => string) =>
      `<tr><th>${label}</th>${TEAM_IDS.map((t) => `<td>${f(t)}</td>`).join("")}</tr>`;
    body = `<table class="br-table">
      <thead><tr><th></th>${TEAM_IDS.map((t) => `<th class="br-th-${t}">${TEAM_LABEL[t]}</th>`).join("")}</tr></thead>
      <tbody>
      ${row("保有ポイント", (t) => `${cur.state.teams[t].points}pt`)}
      ${row("飛行で獲得", (t) => `${cur.state.teams[t].earned}pt`)}
      ${row("ブロックから拾った", (t) => `${cur.state.teams[t].dropped}pt`)}
      ${row("使ったポイント", (t) => `${cur.state.teams[t].spent}pt`)}
      ${row("壊したブロック", (t) => `${cur.state.teams[t].broken}`)}
      ${row("ゴールまで最低", (t) => Number.isFinite(cur.routes[t].cost) ? `${cur.routes[t].cost}pt` : "—")}
      ${row("進捗", (t) => `${Math.round(progressOf(cur, t) * 100)}%`)}
      </tbody></table>`;
  } else if (ui.tab === "people") {
    const rows = view.roster.map((p) => {
      const s = view.lifetime[p.id];
      return `<tr class="br-tr-${p.team}"><th>${esc(p.name)}</th><td>${s.flights}回</td><td>${fmtHM(s.flightMinutes)}</td><td>${s.earned}pt</td><td>${s.picked}pt</td><td>${s.broken}個</td><td>${s.spent}pt</td></tr>`;
    }).join("");
    body = `<table class="br-table br-table-people">
      <thead><tr><th></th><th>飛行</th><th>時間</th><th>稼いだ</th><th>拾った</th><th>壊した</th><th>使った</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="br-note">個人の記録はステージをやり直しても残ります。「稼いだ」は飛行で入れたポイント、「拾った」は壊したブロックから出たポイント、「使った」は爆弾で使ったポイントです。</p>`;
  } else if (ui.tab === "log") {
    const items = [...cur.state.timeline].reverse().slice(0, 50).map((e) => {
      const who = esc(nameOf(e.player_id));
      const when = `${fmtDateJa(e.at)} ${fmtTimeJa(e.at)}`;
      if (e.type === "earn") return `<li class="br-li-${e.team}"><span>${who} が ${e.minutes}分飛行${e.demo ? "（デモ）" : ""}</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "bomb") return `<li class="br-li-${e.team}"><span>${who} の爆弾でブロック${e.broken.length}個を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "drop") return `<li class="br-li-${e.team}"><span>${who} がブロックからポイントを拾った</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "break") return `<li class="br-li-${e.team}"><span>${who} が ${cellLabel(e.cell)}の${e.tile === "hard" ? "鉄板" : "レンガ"}を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      return `<li class="br-li-${e.team} br-li-goal"><span>${TEAM_LABEL[e.team]} がゴールに到達（ゴールを開いたのは ${who}）</span><b>GOAL</b><time>${when}</time></li>`;
    }).join("");
    body = items ? `<ul class="br-log">${items}</ul>` : `<p class="br-note">まだ記録がありません。飛行を記録してみてください。</p>`;
  } else {
    body = view.past.length
      ? `<ul class="br-log">${view.past.map((r) => {
          const top = pointRanking(r.state, view.roster)[0];
          return `
          <li${r.state.winner ? ` class="br-li-${r.state.winner}"` : ""}><span>ステージ ${r.index}（${esc(r.stage.name)}）</span>
          <b>${r.state.winner ? `${TEAM_LABEL[r.state.winner]} 勝利` : "決着なし"}</b>
          <time>${r.state.winner ? `ゴール：${esc(nameOf(r.state.winningPlayer ?? ""))} ・ ` : ""}獲得1位：${top && top.total > 0 ? `${esc(top.player.name)}（${top.total}pt）` : "—"} ・ 破壊 A ${r.state.teams.A.broken} / B ${r.state.teams.B.broken}</time></li>`;
        }).join("")}</ul>`
      : `<p class="br-note">まだ終わったステージはありません。</p>`;
  }
  return `<div class="br-tabs" role="group" aria-label="記録">${tabHtml}</div><div class="br-records-body">${body}</div>`;
}

function renderAdmin(): string {
  const confirm = ui.confirm === "new"
    ? `<div class="br-confirm"><p>盤面を最初からにして、新しいステージを始めます。個人の記録と過去のステージの結果は残ります。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok" data-ok="new">始める</button></div>`
    : ui.confirm === "wipe"
      ? `<div class="br-confirm"><p>Block Race のデモデータ（飛行・破壊・個人の記録）をすべて消します。陣取りモードのデータは消えません。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok br-danger" data-ok="wipe">消す</button></div>`
      : "";
  return `
    <label class="br-toggle"><input type="checkbox" class="br-route-toggle"${ui.showRoute ? " checked" : ""}> 最安ルートの目安を表示（白い点）</label>
    <div class="br-admin-btns">
      <button class="br-btn br-new">新しいステージを始める</button>
      <button class="br-btn br-wipe">デモデータをすべて消す</button>
      <button class="br-btn brc-open">動作チェック</button>
    </div>
    ${confirm}`;
}

function render(): void {
  if (!root) return;
  view = buildSession(store.load(), cfg);
  const cur = view.current;
  for (const t of TEAM_IDS) {
    if (!view.roster.some((p) => p.id === ui.player[t])) ui.player[t] = view.roster.find((p) => p.team === t)?.id ?? "";
  }
  root.dataset.active = ui.team;
  root.querySelector(".br-stage")!.textContent = `STAGE ${cur.index}`;
  root.querySelector(".br-score")!.innerHTML = renderScore(cur);
  root.querySelector(".br-control")!.innerHTML = renderControl(cur);
  root.querySelector(".br-board-wrap")!.innerHTML = renderBoard(cur);
  root.querySelector(".br-panel")!.innerHTML = renderPanel(cur);
  root.querySelector(".br-records")!.innerHTML = renderRecords(cur);
  root.querySelector(".br-admin")!.innerHTML = renderAdmin();
}

// ---------------------------------------------------------------------------
// 演出

function toast(msg: string): void {
  const el = root?.querySelector(".br-toast") as HTMLElement | null;
  if (!el) return;
  el.textContent = msg;
  el.classList.add("is-on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("is-on"), 2400);
}

/** 盤面の上に重ねる要素を1つ足す（マスの位置に置く） */
function addOverlay(k: CellKey, className: string, html = "", ms = 0): HTMLElement | null {
  const layer = root?.querySelector(".br-layer") as HTMLElement | null;
  if (!layer) return null;
  const el = document.createElement("div");
  el.className = className;
  el.setAttribute("style", placeStyle(view.current, k));
  el.innerHTML = html;
  layer.append(el);
  if (ms > 0) later(() => el.remove(), ms);
  return el;
}

/** ドローンを道順どおりに1マスずつ動かす。着いたら位置を保存して描き直す */
function moveDrone(team: TeamId, path: CellKey[], then?: () => void): void {
  if (path.length === 0) {
    then?.();
    return;
  }
  const el = root?.querySelector(`.br-drone-${team}`) as HTMLElement | null;
  const step = reducedMotion() ? 0 : STEP_MS;
  busy = true;
  el?.classList.add("is-moving");
  path.forEach((k, i) => later(() => {
    if (el) el.setAttribute("style", `${placeStyle(view.current, k)};background-image:${SPRITES.drone[team]}`);
  }, step * i));
  later(() => {
    busy = false;
    safely("ドローンの位置", () => store.setDrone(team, path[path.length - 1]));
    render();
    then?.();
  }, step * path.length + 20);
}

/** 爆弾を置く → 導火線 → 爆発（十字の爆風・破片・揺れ）→ ドロップ → ゴールなら勝利画面 */
function placeBomb(): void {
  if (busy) return;
  const cur = view.current;
  const team = ui.team;
  const at = droneAt(team);
  const check = checkBomb(cur.stage, cfg, cur.state, team, at);
  if (!check.ok) {
    const msg = check.reason === "no_target" ? BREAK_FAIL_TEXT.no_target : BREAK_FAIL_TEXT[check.reason!];
    recordIssue("bomb", `${TEAM_LABEL[team]}：${msg}（保有 ${cur.state.teams[team].points}pt・ドローン ${cellLabel(at)}）`);
    toast(msg);
    return;
  }
  const flames = blastPath(cur.stage, cfg, cur.state.opened, team, at);
  const wasWinner = cur.state.winner;
  const fuse = reducedMotion() ? 0 : FUSE_MS;

  busy = true;
  const bombEl = fuse > 0 ? addOverlay(at, "br-bomb", `<i class="br-spark" style="background-image:${SPRITES.spark}"></i>`) : null;
  if (bombEl) bombEl.style.backgroundImage = SPRITES.bomb[team];
  root?.querySelector(`.br-drone-${team}`)?.classList.add("is-lifting");

  later(() => {
    busy = false;
    if (!safely("爆弾", () => store.addBomb(ui.player[team], team, at))) {
      // 保存に失敗：置いた爆弾を片づけて、元の状態に戻す
      bombEl?.remove();
      render();
      return;
    }
    ui.selected = null;
    render(); // ここでブロックが道に変わる
    explode(at, flames, check.targets.map((h) => h.key), check.cost, team);
    // このとき出たドロップ（再生の結果から読む。画面では計算しない）
    const tl = view.current.state.timeline;
    const last = [...tl].reverse().find((e) => e.type === "bomb");
    const drops = last
      ? tl.flatMap((e) => (e.type === "drop" && e.id.startsWith(`${last.id}:`) ? [e] : []))
      : [];
    drops.forEach((d, i) => later(() => {
      addOverlay(d.cell, "br-drop", `<span style="background-image:${SPRITES.coin}"></span><b>+${d.delta}</b>`, 1500);
    }, 380 + i * 120));
    if (drops.length) later(() => toast(`ブロックから ${drops.reduce((s, d) => s + d.delta, 0)}pt 出た！`), 450);
    if (!wasWinner && view.current.state.winner) later(() => showWin(view.current), 1100);
  }, fuse);
}

function explode(at: CellKey, flames: CellKey[], broken: CellKey[], cost: number, team: TeamId): void {
  const brokenSet = new Set(broken);
  const tileKind = (k: CellKey) => tileAt(view.current.stage, k)!.kind;
  addOverlay(at, "br-flame is-center", `<span style="background-image:${SPRITES.blast}"></span>`, 700);
  flames.forEach((k, i) => {
    const [r0, c0] = parseKey(at);
    const [r, c] = parseKey(k);
    const dir = r < r0 ? "up" : r > r0 ? "down" : c < c0 ? "left" : "right";
    later(() => {
      addOverlay(k, `br-flame is-${dir}`, `<span style="background-image:${SPRITES.blast}"></span>`, 650);
      if (brokenSet.has(k)) {
        root?.querySelector(`.br-cell[data-key="${k}"]`)?.classList.add("just-opened");
        const debris = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]]
          .map(([dx, dy]) => `<i style="--dx:${dx};--dy:${dy}"></i>`).join("");
        addOverlay(k, `br-fx${tileKind(k) === "hard" ? " is-hard" : ""}`, debris, 800);
      }
    }, 40 + 30 * i);
  });
  addOverlay(at, `br-fx br-team-${team}`, `<span class="br-ring"></span><b>−${cost}</b>`, 950);
  const board = root?.querySelector(".br-board") as HTMLElement | null;
  board?.classList.remove("is-shaking");
  void board?.offsetWidth;
  board?.classList.add("is-shaking");
}

function showWin(cur: RunView): void {
  const t = cur.state.winner!;
  const goalBy = cur.state.winningPlayer ?? "";
  const ranking = pointRanking(cur.state, view.roster);
  const rows = ranking.map((r, i) => {
    const s = r.stats;
    return `<li class="br-rank-row br-tr-${r.player.team}${r.player.id === goalBy ? " is-goal" : ""}">
      <span class="br-rank-no${i < 3 ? ` is-top${i + 1}` : ""}">${i + 1}</span>
      <span class="br-rank-name">${esc(r.player.name)}${r.player.id === goalBy ? `<em>GOAL</em>` : ""}</span>
      <span class="br-rank-pt"><b class="num">${r.total}</b>pt<small>飛行 ${s.earned} ・ 拾った ${s.picked} ・ 壊した ${s.broken}個</small></span>
    </li>`;
  }).join("");
  const el = root!.querySelector(".br-win") as HTMLElement;
  el.innerHTML = `
    <div class="br-win-card br-team-${t}" role="dialog" aria-label="勝利">
      <div class="br-win-scene">
        <span class="br-win-flag" style="background-image:${SPRITES.goal}"></span>
        <span class="br-win-drone" style="background-image:${SPRITES.drone[t]}"></span>
      </div>
      <div class="br-win-title">${TEAM_LABEL[t]} GOAL!</div>
      <p class="br-win-who">ゴールを開いたのは <b>${esc(nameOf(goalBy))}</b></p>
      <div class="br-win-sub">ポイント獲得ランキング（このステージ）</div>
      <ol class="br-rank">${rows}</ol>
      <p class="br-note">獲得＝飛行で入れたポイント＋ブロックから拾ったポイント。開拓した道と個人の記録は残ります。</p>
      <div class="br-admin-btns">
        <button class="br-btn br-win-close">盤面を見る</button>
        <button class="br-btn br-ok" data-ok="new">次のステージへ</button>
      </div>
    </div>`;
  el.hidden = false;
}

// ---------------------------------------------------------------------------
// 操作

export async function importFiles(files: File[]): Promise<void> {
  const who = ui.player[ui.team];
  let ok = 0;
  let minutes = 0;
  const ng: string[] = [];
  // 1件ずつ順に読む（同じ人の時間の重なりを、前に登録したものと比べるため）
  for (const file of files) {
    try {
      const rec = await parseFlightLog(file);
      let res: ReturnType<typeof store.addFlightRecord>;
      try {
        res = store.addFlightRecord(who, rec);
      } catch (e) {
        ng.push(`${file.name}：保存できない（${e instanceof Error ? e.message : String(e)}）`);
        recordIssue("storage", `飛行ログを保存できませんでした：${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (res.ok) {
        ok += 1;
        minutes += Math.floor(rec.duration_sec / 60);
      } else {
        ng.push(`${file.name}：${res.reason === "duplicate" ? "登録済み" : res.reason === "overlap" ? "時間が重なる" : "登録できない"}`);
      }
    } catch (e) {
      const why = !window.isSecureContext ? "http で開いているため読み込めません。https で開いてください" : e instanceof Error ? e.message : String(e);
      ng.push(`${file.name}：読み取れない（${why}）`);
      recordIssue("import", `${file.name}：${why}`);
    }
  }
  render();
  const head = ok > 0 ? `${nameOf(who)} の飛行を ${ok}件（${minutes}分）登録しました` : "登録できたログはありません";
  toast(ng.length ? `${head}。${ng.length}件はスキップ：${ng.slice(0, 2).join("／")}${ng.length > 2 ? " ほか" : ""}` : head);
}

function onCellTap(k: CellKey): void {
  const cur = view.current;
  const team = ui.team;
  if (cur.state.winner) {
    ui.selected = k;
    render();
    return;
  }
  const at = droneAt(team);
  // ドローンのいるマスをタップ → 爆弾を置く
  if (k === at) {
    placeBomb();
    return;
  }
  // 自陣の道 → そこへ移動
  const path = walkPath(team, at, k);
  if (path) {
    ui.selected = null;
    moveDrone(team, path);
    return;
  }
  // 壊せるブロック → 隣まで移動して選ぶ（あとは爆弾ボタン）
  ui.selected = k;
  // ポイントが足りなくても、隣まで動いて「あと何pt」を見せる
  const c = checkBreak(cur.stage, cfg, cur.state, team, k);
  const spot = c.ok || c.reason === "insufficient_points" ? standingSpotFor(team, k) : null;
  if (spot && spot !== at) {
    moveDrone(team, walkPath(team, at, spot) ?? []);
    return;
  }
  render();
}

function onClick(ev: Event): void {
  const target = ev.target as HTMLElement;
  const el = target.closest("button, [data-ok]") as HTMLElement | null;
  if (!el || !root) return;

  // 公開版（ログインの無い Pages）では陣取りへ戻らず、もう一方の Block Race を開く
  if (el.matches(".br-back")) { location.hash = el.dataset.to ? `#/${el.dataset.to}` : "#/home"; return; }
  if (el.matches(".br-howto")) { openIntro(root, () => {}); return; }
  if (el.matches(".br-win-close")) { (root.querySelector(".br-win") as HTMLElement).hidden = true; return; }
  if (el.matches(".brc-open")) { openCheckPanel(root, snapshot); return; }
  if (busy) {
    // 移動中・爆発待ちは、ほかの操作を受け付けない（黙って無視すると「置けない」と感じるので知らせる）
    if (el.matches(".br-bomb-btn") || el.dataset.key) toast("ドローンの移動中・爆発待ちです。少し待ってからもう一度");
    return;
  }
  if (el.dataset.team) { ui.team = el.dataset.team as TeamId; ui.selected = null; render(); return; }
  if (el.dataset.player) { ui.player[ui.team] = el.dataset.player; render(); return; }
  if (el.dataset.min) {
    const m = Number(el.dataset.min);
    if (!safely("飛行の記録", () => store.addDemoFlight(ui.player[ui.team], m))) { render(); return; }
    render();
    toast(`${nameOf(ui.player[ui.team])} が ${m}分飛行（デモ）`);
    return;
  }
  if (el.dataset.key) { onCellTap(el.dataset.key); return; }
  if (el.matches(".br-bomb-btn")) { placeBomb(); return; }
  if (el.dataset.tab) { ui.tab = el.dataset.tab as RecordsTab; render(); return; }
  if (el.matches(".br-new")) { ui.confirm = "new"; render(); return; }
  if (el.matches(".br-wipe")) { ui.confirm = "wipe"; render(); return; }
  if (el.matches(".br-cancel")) { ui.confirm = null; render(); return; }
  if (el.dataset.ok === "new") {
    if (!safely("新しいステージ", () => store.startNewRun())) return;
    ui.confirm = null;
    ui.selected = null;
    (root.querySelector(".br-win") as HTMLElement).hidden = true;
    render();
    toast("新しいステージを始めました");
    return;
  }
  if (el.dataset.ok === "wipe") {
    store.wipe();
    resetIntroSeen(); // デモを最初からにするときは、遊び方も初回と同じく自動で出す
    ui.confirm = null;
    ui.selected = null;
    render();
    toast("デモデータを消しました");
  }
}

/** 保存などを実行し、失敗したら記録して知らせる（画面が止まらないように）。成功なら true */
function safely(what: string, fn: () => void): boolean {
  try {
    fn();
    return true;
  } catch (e) {
    const msg = `${what}を保存できませんでした（${e instanceof Error ? e.message : String(e)}）`;
    recordIssue("storage", msg);
    toast(`${msg}。「動作チェック」で原因を確認できます`);
    return false;
  }
}

/** 動作チェックに渡す、いまのゲームの状態 */
function snapshot(): GameSnapshot {
  const cur = view.current;
  const team = ui.team;
  const at = droneAt(team);
  const bomb = checkBomb(cur.stage, cfg, cur.state, team, at);
  const bc = breakableCells(cur.stage, cfg, cur.state, team);
  const reason = bomb.ok ? null : bomb.reason === "no_target" ? BREAK_FAIL_TEXT.no_target : BREAK_FAIL_TEXT[bomb.reason!];
  return {
    mode: "従来版", team: TEAM_LABEL[team], player: nameOf(ui.player[team]),
    points: cur.state.teams[team].points, drone: cellLabel(at),
    bombOk: bomb.ok, bombReason: reason, bombReasonCode: bomb.reason ?? null,
    breakable: bc.length, affordable: bc.filter((b) => b.affordable).length,
    ended: !!cur.state.winner, busy, storageKey: STORAGE_KEY,
  };
}

export function mount(parent: HTMLElement, _ctx: RouterContext): void {
  startCapture();
  store = new RaceStore();
  busy = false;
  const roster: Player[] = store.load().roster;
  ui = {
    team: "A",
    player: {
      A: roster.find((p) => p.team === "A")?.id ?? "",
      B: roster.find((p) => p.team === "B")?.id ?? "",
    },
    selected: null,
    showRoute: true,
    tab: "team",
    confirm: null,
  };

  root = document.createElement("div");
  root.className = "br-screen";
  root.dataset.screen = "block-race";
  root.innerHTML = `
    <header class="br-header">
      ${isPagesDemo()
        ? `<button class="br-back" data-to="block-race-strategy" aria-label="戦略版の Block Race を開く">戦略版へ</button>`
        : `<button class="br-back" aria-label="陣取りモードに戻る">‹ 陣取り</button>`}
      <div class="br-title">BLOCK RACE <span class="br-badge">実験版</span></div>
      <span class="br-stage"></span>
    </header>
    <div class="br-lead">
      <p>飛んで稼いだポイントで爆弾を使ってブロックを壊し、先に中央の旗まで道を開いたチームの勝ち。</p>
      <button class="br-howto" aria-label="遊び方を見る">？ 遊び方</button>
    </div>
    <section class="br-score"></section>
    <section class="br-control br-card"></section>
    <section class="br-board-wrap"></section>
    <section class="br-panel br-card" aria-live="polite"></section>
    <section class="br-records br-card"></section>
    <section class="br-admin br-card"></section>
    <div class="br-win" hidden></div>
    <div class="br-toast" role="status" aria-live="polite"></div>`;
  parent.append(root);

  root.addEventListener("click", onClick);
  root.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.matches(".br-route-toggle")) { ui.showRoute = t.checked; render(); }
    if (t.matches(".br-file-input") && t.files?.length) {
      const files = [...t.files];
      t.value = ""; // 同じファイルをもう一度選んでも change が起きるように
      void importFiles(files);
    }
  });
  render();

  // ローディング → 初めてなら遊び方を自動で出す
  showLoading(root, reducedMotion() ? 300 : LOADING_MS, () => {
    if (root && !introSeen()) openIntro(root, () => {});
  });
}

export function unmount(): void {
  if (root) stopCapture();
  window.clearTimeout(toastTimer);
  for (const id of timers) window.clearTimeout(id);
  timers.clear();
  busy = false;
  root?.remove();
  root = null;
}
