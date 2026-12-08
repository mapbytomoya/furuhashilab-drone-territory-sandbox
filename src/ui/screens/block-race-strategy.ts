// Block Race 戦略版の画面（#/block-race-strategy）。個人提案の実験モード（比較用）。
//
// 従来版（#/block-race：1枚の盤面を2チームで取り合う）とは画面の組み立てが違う：
//   - Team A・Team B がそれぞれ同じ初期盤面を1枚ずつ持つ。PC では左右に並べ、スマホではタブで切り替える
//   - 各チームの列に「ポイント予算（使用済み・今使える・残り枠・上限）」「Speed／Destruction／TOTAL」
//     「ゴールの状況」をまとめる
//   - ゴールへの道が開いても自動では終わらず、「今ゴールする」か「さらに壊す」かを選ぶ
//   - ステージが終わったら、両チームの成績と「勝敗の分かれ目」を比べる結果画面を出す
//   - 最初に「自陣（自分のチーム）」を選ぶ。相手の盤面は見るだけ（デモ用に、1台で両チームを動かす設定もある）
// ドット絵・爆発・ドローンの移動などの演出は従来版のもの（block-race.css・sprites.ts）をそのまま使う。
// 画面は「出来事を保存 → 全部を再生して描き直す」だけ。ルールは src/block-race/strategy/ にある。
import type { RouterContext } from "../router";
import { TEAM_IDS } from "../../block-race/config";
import type { Player, TeamId } from "../../block-race/config";
import { BREAK_FAIL_TEXT, blastPath, breakableCells, checkBreak, hasReachedGoal, reachableRegion } from "../../block-race/engine";
import type { PlayerStats } from "../../block-race/engine";
import { currentMultiplier, minutesForPoints } from "../../block-race/points";
import { SPRITES } from "../../block-race/sprites";
import { neighbors4, parseKey, tileAt } from "../../block-race/stage";
import type { CellKey, Tile } from "../../block-race/stage";
import { bombGoalCost } from "../../block-race/strategy/balance";
import { STRATEGY_CONFIG } from "../../block-race/strategy/config";
import type { StrategyConfig } from "../../block-race/strategy/config";
import { STRATEGY_FAIL_TEXT, asRaceState, checkStrategyBomb, destructionScore, destructionTarget } from "../../block-race/strategy/engine";
import type { StrategyFailReason } from "../../block-race/strategy/engine";
import type { BoardView, StrategyRunView, StrategySession } from "../../block-race/strategy/session";
import { buildStrategySession } from "../../block-race/strategy/session";
import { getStrategyStage } from "../../block-race/strategy/stage";
import { STRATEGY_STORAGE_KEY, StrategyStore } from "../../block-race/strategy/store";
import { parseFlightLog } from "../../flightlog";
import { fmtDateJa, fmtHM, fmtTimeJa } from "../format";
import "../../block-race/block-race.css";
import "./block-race-strategy.css";
import { introSeen, openIntro, resetIntroSeen, showLoading } from "./block-race-intro";
import { STRATEGY_INTRO_SEEN_KEY, strategyIntroPages } from "./block-race-strategy-intro";
import { recordIssue, startCapture, stopCapture } from "../../block-race/diagnostics";
import { isPagesDemo } from "../../block-race/env";
import type { GameSnapshot } from "./block-race-check";
import { clearPrefs, loadPrefs, openTeamPicker, savePrefs } from "./block-race-strategy-team";
import type { TeamPrefs } from "./block-race-strategy-team";
import { openCheckPanel } from "./block-race-check";

type RecordsTab = "result" | "people" | "log";

/** 押すと開く欄（画面下の「操作」「記録」「デモ用」と、結果の中の「個人の貢献」「過去のステージ」） */
type FoldId = "operate" | "records" | "admin" | "people" | "past";

type UiState = {
  /** 自陣（最初に選んだ自分のチーム）。まだ選んでいなければ null */
  home: TeamId | null;
  /** デモ用：1台で両チームを操作する（オフなら自陣だけ操作でき、相手の盤面は見るだけ） */
  bothTeams: boolean;
  /** 操作しているチーム（＝操作する人のチーム） */
  team: TeamId;
  player: Record<TeamId, string>;
  /** スマホで表示している盤面（PC では両方出る） */
  view: TeamId;
  selected: CellKey | null;
  showRoute: boolean;
  /** 「まだ壊す」を選んだチーム（ゴールの案内を小さくする） */
  goalDeferred: Record<TeamId, boolean>;
  tab: RecordsTab;
  confirm: "new" | "wipe" | "end" | null;
  /** 結果の画面をもう出したステージ（何度も出さないため） */
  resultShown: string | null;
  /** 開いている欄（描き直しても開いたまま） */
  open: Record<FoldId, boolean>;
};

let root: HTMLElement | null = null;
let store: StrategyStore;
let ui: UiState;
let view: StrategySession;
let toastTimer: number | undefined;
let tickTimer: number | undefined;
let busy = false;
const timers = new Set<number>();
/** 「爆弾でゴールまで最低いくら」の計算は重いので、盤面が変わったときだけ計算し直す */
const goalCostCache = new Map<string, number | null>();

const FUSE_MS = 900;
const LOADING_MS = 1400;
const STEP_MS = 90;

const TEAM_LABEL: Record<TeamId, string> = { A: "Team A", B: "Team B" };
const other = (t: TeamId): TeamId => (t === "A" ? "B" : "A");
/** そのチームの盤面を操作してよいか（自陣、または「1台で両チームを操作する」がオン） */
const canOperate = (t: TeamId): boolean => !ui.home || ui.bothTeams || ui.home === t;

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
    case "base": return `${TEAM_LABEL[t.team!]} の基地（スタート）`;
    case "safe": return `${TEAM_LABEL[t.team!]} の安全地帯`;
  }
}

function failText(reason: StrategyFailReason): string {
  return STRATEGY_FAIL_TEXT[reason] ?? BREAK_FAIL_TEXT[reason as keyof typeof BREAK_FAIL_TEXT];
}

/** 残り時間・経過時間を「2日3時間」のように */
function fmtSpan(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d}日${h}時間`;
  if (h > 0) return `${h}時間${mm}分`;
  return `${mm}分`;
}

const pct = (v: number, max: number) => Math.max(0, Math.min(100, (v / Math.max(1, max)) * 100));

const cur = (): StrategyRunView => view.current;
const rules = (): StrategyConfig => cur().rules;
const board = (t: TeamId): BoardView => cur().boards[t];
const ended = (t: TeamId): boolean => board(t).score.ended;
/** ゴールへの道は開いたが、まだゴールしていない（＝ゴールするか選べる） */
const goalReady = (t: TeamId): boolean => board(t).state.goalOpen && !board(t).state.goalAt && !ended(t);

function spriteFor(b: BoardView, k: CellKey): string {
  const t = tileAt(b.stage, k)!;
  const o = b.state.opened[k];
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

/** 爆弾でゴールまで行くのに最低いくら要るか（巻き添えも含めた目安）。使用枠では届かなければ null */
function goalCost(t: TeamId): number | null {
  const b = board(t);
  if (b.state.goalOpen) return 0;
  const k = `${cur().run.id}|${t}|${b.state.spent}|${Object.keys(b.state.opened).sort().join(";")}`;
  if (!goalCostCache.has(k)) {
    if (goalCostCache.size > 50) goalCostCache.clear();
    goalCostCache.set(k, bombGoalCost(b.stage, rules(), b.state.opened, b.state.spent));
  }
  return goalCostCache.get(k)!;
}

function multOf(t: TeamId): number {
  return currentMultiplier(view.roster, t, rules());
}

// ---------------------------------------------------------------------------
// ドローンの位置（盤面ごと）

function regionOf(team: TeamId): Set<CellKey> {
  const b = board(team);
  return reachableRegion(b.stage, rules(), b.state.opened, team);
}

function droneAt(team: TeamId): CellKey {
  const b = board(team);
  if (b.state.goalAt) return b.stage.goal;
  const saved = cur().run.drones?.[b.id];
  if (saved && regionOf(team).has(saved)) return saved;
  return b.stage.bases[team];
}

function walkPath(team: TeamId, from: CellKey, to: CellKey): CellKey[] | null {
  const region = regionOf(team);
  if (!region.has(to)) return null;
  const prev = new Map<CellKey, CellKey | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const c = queue.shift()!;
    if (c === to) break;
    for (const n of neighbors4(board(team).stage, c)) {
      if (region.has(n) && !prev.has(n)) {
        prev.set(n, c);
        queue.push(n);
      }
    }
  }
  if (!prev.has(to)) return null;
  const path: CellKey[] = [];
  for (let k: CellKey | null = to; k && k !== from; k = prev.get(k) ?? null) path.unshift(k);
  return path;
}

/** block の隣で、ドローンからいちばん近い自陣のマス */
function standingSpotFor(team: TeamId, block: CellKey): CellKey | null {
  const region = regionOf(team);
  const from = droneAt(team);
  let best: { k: CellKey; len: number } | null = null;
  for (const n of neighbors4(board(team).stage, block)) {
    if (!region.has(n)) continue;
    const len = n === from ? 0 : walkPath(team, from, n)?.length ?? Infinity;
    if (!best || len < best.len) best = { k: n, len };
  }
  return best?.k ?? null;
}

// ---------------------------------------------------------------------------
// 描画：上部（ステージ・残り時間・共通ルール）

function renderTop(): string {
  const c = cur();
  const r = rules();
  const start = Date.parse(c.window.started_at);
  const end = Date.parse(c.window.ends_at);
  const now = Date.parse(c.at);
  const passed = pct(now - start, end - start);
  const def = getStrategyStage(c.run.stage_id);
  const demo = c.run.demo_time ? `<span class="brs-demo">デモ（時間操作あり）</span>` : "";
  const time = c.outcome.final
    ? `<span class="brs-top-final">結果確定：<b>${c.outcome.winner ? `${TEAM_LABEL[c.outcome.winner]} の勝ち` : "引き分け"}</b>（${c.outcome.totals.A} − ${c.outcome.totals.B}）</span>
       <button class="br-btn brs-show-result">結果を見る</button>`
    : `<span class="brs-top-time">残り <b class="num">${fmtSpan(end - now)}</b><small>${fmtDateJa(c.window.ends_at)} ${fmtTimeJa(c.window.ends_at)} まで</small></span>`;
  return `
    <div class="brs-top-row">
      <span class="brs-top-stage">STAGE ${c.index}<small>${esc(def.name)}</small></span>
      ${time}${demo}
    </div>
    <div class="brs-timebar" role="progressbar" aria-label="ステージの経過" aria-valuenow="${Math.round(passed)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${passed}%"></span></div>
    <div class="brs-top-rules">
      <span>盤面：<b>チームごとに独立</b>（配置は同じ）</span>
      <span>使用ポイント上限：<b class="num">各 ${r.spendCap}pt</b></span>
      <span class="brs-rule-extra">得点：Speed ${r.score.speedMax} ＋ Destruction ${r.score.destructionMax} ＝ <b class="num">${r.score.speedMax + r.score.destructionMax}</b>点満点</span>
      <span class="brs-rule-extra">期間：<b class="num">${Math.round(r.stageHours / 24)}</b>日</span>
    </div>`;
}

/** スマホ用：両チームの合計点と予算をいつでも見られるタブ（押すとその盤面を表示） */
function renderTabs(): string {
  return TEAM_IDS.map((t) => {
    const b = board(t);
    const s = b.state;
    const status = s.goalAt ? "GOAL" : ended(t) ? "終了" : s.goalOpen ? "ゴール可" : "攻略中";
    return `
      <button class="brs-tab br-team-${t}${ui.view === t ? " is-on" : ""}" data-view="${t}" aria-pressed="${ui.view === t}">
        <span class="brs-tab-name">${TEAM_LABEL[t]}${ui.home === t ? `<i>自陣</i>` : ui.team === t ? `<i>操作中</i>` : ui.home ? `<i class="is-rival">相手</i>` : ""}</span>
        <span class="brs-tab-total"><b class="num">${b.score.total}</b><small>点</small></span>
        <span class="brs-tab-sub">使用 ${s.spent}/${s.cap}pt ・${status}</span>
        <span class="brs-mini"><span style="width:${pct(s.spent, s.cap)}%"></span></span>
      </button>`;
  }).join("");
}

// ---------------------------------------------------------------------------
// 描画：チームの列（情報・予算・得点・ゴール・盤面）

function renderBudget(t: TeamId): string {
  const s = board(t).state;
  const used = pct(s.spent, s.cap);
  const now = pct(s.spendable, s.cap);
  const wait = pct(s.capLeft - s.spendable, s.cap);
  const over = Math.max(0, s.points - s.capLeft);
  return `
    <div class="brs-budget">
      <div class="brs-budget-head"><span>ポイント予算</span><span>使用済み <b class="num">${s.spent}</b> / ${s.cap}pt</span></div>
      <div class="brs-meter" role="img" aria-label="${TEAM_LABEL[t]}：使用済み ${s.spent}pt、今使える ${s.spendable}pt、残り使用可能枠 ${s.capLeft}pt、上限 ${s.cap}pt">
        <span class="is-used" style="width:${used}%"></span><span class="is-now" style="width:${now}%"></span><span class="is-wait" style="width:${wait}%"></span>
      </div>
      <dl class="brs-legend">
        <div><dt><i class="is-used"></i>使用済み</dt><dd class="num">${s.spent}pt</dd></div>
        <div><dt><i class="is-now"></i>今使える</dt><dd class="num">${s.spendable}pt</dd></div>
        <div><dt><i class="is-wait"></i>残り枠</dt><dd class="num">${s.capLeft}pt</dd></div>
        <div><dt>保有</dt><dd class="num">${s.points}pt</dd></div>
      </dl>
      <p class="brs-budget-note">累計獲得 ${s.earned + s.dropped}pt（飛行 ${s.earned}・拾った ${s.dropped}）${over ? ` ・保有のうち <b>${over}pt</b> は上限のため使えません` : ""}${s.capLeft <= 0 ? ` ・<b>上限に達しました</b>` : ""}</p>
    </div>`;
}

function renderScores(t: TeamId): string {
  const b = board(t);
  const sc = b.score;
  const s = b.state;
  const target = destructionTarget(rules(), s);
  const speed = sc.speed !== null
    ? `<div class="brs-sc"><span>Speed</span><b class="num">${sc.speed}</b><small class="is-fixed">確定</small></div>`
    : `<div class="brs-sc is-est"><span>Speed</span><b class="num">${sc.speedIfNow}</b><small>見込み（未確定）</small></div>`;
  return `
    <div class="brs-scores">
      ${speed}
      <div class="brs-sc"><span>Destruction</span><b class="num">${sc.destruction}</b><small>${s.broken} / ${target}個</small></div>
      <div class="brs-sc is-total"><span>TOTAL</span><b class="num">${sc.total}</b><small>${sc.speed !== null ? "確定" : `今ゴールなら ${sc.totalIfNow}`}</small></div>
    </div>`;
}

function renderGoal(t: TeamId): string {
  const b = board(t);
  const s = b.state;
  const sc = b.score;
  const mine = ui.team === t;
  if (s.goalAt) {
    return `<div class="brs-goal is-done"><span class="brs-goal-flag" style="background-image:${SPRITES.goal}"></span>
      <span><b>GOAL 済み</b>：開始から ${fmtSpan(Date.parse(s.goalAt) - Date.parse(cur().window.started_at))}（${esc(nameOf(s.goalBy ?? ""))}）。Speed ${sc.speed} で確定</span></div>`;
  }
  if (ended(t)) {
    return `<div class="brs-goal is-miss"><span>期間内にゴールしませんでした（Speed 0）</span></div>`;
  }
  if (s.goalOpen) {
    const body = `今ゴールすると <b class="num">${sc.totalIfNow}</b>点（Speed ${sc.speedIfNow} 確定 ＋ Destruction ${sc.destruction}）。まだ使える <b class="num">${s.spendable}</b>pt（残り枠 ${s.capLeft}pt）`;
    if (!mine) {
      return `<div class="brs-goal is-ready is-compact"><span class="brs-goal-flag" style="background-image:${SPRITES.goal}"></span><span><b>ゴール可能</b>：${body}</span></div>`;
    }
    if (ui.goalDeferred[t]) {
      return `<div class="brs-goal is-ready is-compact"><span class="brs-goal-flag" style="background-image:${SPRITES.goal}"></span>
        <span><b>ゴールへの道は開通済み</b>：今ゴールなら ${sc.totalIfNow}点</span>
        <button class="br-btn brs-goal-btn" data-goal="${t}">ゴールする</button></div>`;
    }
    return `
      <div class="brs-goal is-ready" role="status">
        <span class="brs-goal-flag is-big" style="background-image:${SPRITES.goal}"></span>
        <div class="brs-goal-body">
          <b class="brs-goal-title">ゴールへの道が開通！ ゴールしますか？</b>
          <p>${body}</p>
          <p class="brs-goal-hint">ゴールすると Speed が確定し、この盤面ではもう壊せません。待つほど Speed の見込みは下がります。</p>
          <div class="brs-goal-actions">
            <button class="br-btn br-ok brs-goal-btn" data-goal="${t}">今ゴールする</button>
            <button class="br-btn brs-goal-later" data-defer="${t}">まだ壊す</button>
          </div>
        </div>
      </div>`;
  }
  const need = goalCost(t);
  if (need === null) {
    return `<div class="brs-goal is-warn"><span>残り枠 ${s.capLeft}pt ではゴールに届きません（Destruction で稼ぐ作戦に）</span></div>`;
  }
  const more = Math.max(0, need - s.points);
  return `<div class="brs-goal"><span>ゴールまで 目安 <b class="num">${need}</b>pt${more > 0 ? ` ・あと ${more}pt ≈ 約${minutesForPoints(more, multOf(t))}分の飛行` : " ・保有ポイントで届きます"}</span></div>`;
}

function placeStyle(b: BoardView, k: CellKey): string {
  const [r, c] = parseKey(k);
  return `left:${(c / b.stage.cols) * 100}%;top:${(r / b.stage.rows) * 100}%;width:${100 / b.stage.cols}%;height:${100 / b.stage.rows}%`;
}

/** 盤面。操作中のチームはタップで操作できる。もう一方は見るだけ */
function renderBoard(t: TeamId): string {
  const b = board(t);
  const r = rules();
  const mine = ui.team === t;
  const isEnded = ended(t);
  const st = asRaceState(b.state, isEnded);
  const bc = new Map(!mine || isEnded ? [] : breakableCells(b.stage, r, st, t).map((x) => [x.key, x.affordable]));
  const route = mine && ui.showRoute && !isEnded && !b.state.goalOpen ? new Set(b.route.blocks) : new Set<string>();
  const drone = droneAt(t);
  const bomb = mine && !isEnded ? checkStrategyBomb(b.state, r, false, drone) : null;
  const willBreak = new Set(bomb?.targets.map((h) => h.key) ?? []);
  const willHit = new Set(bomb?.hits.map((h) => h.key) ?? []);
  const ready = goalReady(t);

  let cells = "";
  for (let row = 0; row < b.stage.rows; row++) {
    for (let col = 0; col < b.stage.cols; col++) {
      const k = `${row},${col}`;
      const tile = tileAt(b.stage, k)!;
      const o = b.state.opened[k];
      const cls = ["br-cell", `k-${o ? "open" : tile.kind}`];
      if (o) cls.push(`open-${o.team}`);
      const style = `background-image:${spriteFor(b, k)}`;
      if (!mine) {
        cells += `<span class="${cls.join(" ")}" style="${style}"></span>`;
        continue;
      }
      const can = bc.get(k);
      if (can === true) cls.push("is-breakable");
      if (can === false) cls.push("is-locked");
      if (willBreak.has(k)) cls.push("is-blast");
      else if (willHit.has(k)) cls.push("is-blast-short");
      if (route.has(k)) cls.push("is-route");
      if (ready && tile.kind === "goal") cls.push("is-goal-ready");
      if (ui.selected === k) cls.push("is-selected");
      // 選んだブロックが今の場所の爆弾で壊れるなら、もう一度タップで爆弾を置ける印を出す
      const armed = ui.selected === k && bomb?.ok === true && willBreak.has(k);
      if (armed) cls.push("is-armed");
      const cost = can !== undefined || willHit.has(k) ? `<span class="br-cost">${checkBreak(b.stage, r, { ...st, winner: null }, t, k).cost}</span>` : "";
      const arm = armed ? `<span class="brs-arm" style="background-image:${SPRITES.bomb[t]}"></span>` : "";
      const label = o ? `${cellLabel(k)} ${TEAM_LABEL[o.team]} の開拓路` : `${cellLabel(k)} ${tileName(tile)}${armed ? "（もう一度タップで爆弾）" : ""}`;
      cells += `<button class="${cls.join(" ")}" data-key="${k}" style="${style}" aria-label="${label}">${cost}${arm}</button>`;
    }
  }
  const droneEl = `<div class="br-drone br-drone-${t}${mine ? " is-mine" : ""}" style="${placeStyle(b, drone)};background-image:${SPRITES.drone[t]}" aria-hidden="true"></div>`;
  const banner = b.state.goalAt
    ? `<div class="br-board-banner br-team-${t}">${TEAM_LABEL[t]} GOAL! 攻略終了</div>`
    : isEnded ? `<div class="br-board-banner br-team-${t}">期間終了</div>` : "";
  return `
    <div class="brs-board-box">
      <div class="brs-board-frame">
        <div class="br-board${mine ? "" : " is-view"}" style="grid-template-columns:repeat(${b.stage.cols},1fr)" aria-label="${TEAM_LABEL[t]} 専用の盤面${mine ? "" : "（見るだけ）"}">${cells}<div class="br-layer">${droneEl}</div></div>
        ${renderAsk(t)}
      </div>
      ${banner}
    </div>`;
}

/** 爆弾を置けない理由（ポップアップに出す） */
function bombFailText(t: TeamId, reason: StrategyFailReason, shortfall: number): string {
  const b = board(t);
  if (reason === "no_target") return b.state.goalAt ? failText("game_over") : "ドローンの上下左右に壊せるブロックがありません";
  if (reason === "game_over" && !b.state.goalAt) return failText("stage_over");
  const extra = reason === "insufficient_points" ? `（あと ${shortfall}pt ≈ 約${minutesForPoints(shortfall, multOf(t))}分の飛行）` : "";
  return `${failText(reason)}${extra}`;
}

/** 爆弾の確認を出すマス：選んだブロックの隣にドローンがいるとき（ドローンのマスを選んだときはそこ） */
function askCell(t: TeamId): CellKey | null {
  if (ui.team !== t || !ui.selected || ended(t)) return null;
  const b = board(t);
  const k = ui.selected;
  const at = droneAt(t);
  if (k === at) return k;
  const tile = tileAt(b.stage, k);
  if (!tile || (tile.kind !== "brick" && tile.kind !== "hard") || b.state.opened[k]) return null;
  return neighbors4(b.stage, k).includes(at) ? k : null;
}

/** そのブロックを壊したら、ゴールへの道が開くか */
function opensGoal(t: TeamId, keys: CellKey[]): boolean {
  const b = board(t);
  const opened = { ...b.state.opened };
  for (const k of keys) opened[k] = { team: t, player_id: "", at: "" } as (typeof opened)[string];
  return hasReachedGoal(b.stage, reachableRegion(b.stage, rules(), opened, t));
}

/**
 * 爆弾を置く前の確認（盤面の上に、選んだブロックのそばに出す）。
 * 置いたら何ポイント使うか、その分 Destruction（と今ゴールした場合の TOTAL）が何点増えるかを見せる。
 */
function renderAsk(t: TeamId): string {
  const k = askCell(t);
  if (!k) return "";
  const b = board(t);
  const s = b.state;
  const r = rules();
  const bomb = checkStrategyBomb(s, r, false, droneAt(t));
  // 盤面の上の位置：左右の端では端にそろえ、上半分ならマスの下、下半分ならマスの上に出す
  const [row, col] = parseKey(k);
  const { rows, cols } = b.stage;
  const x = col < cols / 3 ? `left:${(col / cols) * 100}%`
    : col >= (cols * 2) / 3 ? `right:${((cols - col - 1) / cols) * 100}%`
    : `left:${((col + 0.5) / cols) * 100}%;--ask-x:-50%`;
  const y = row < rows / 2 ? `top:calc(${((row + 1) / rows) * 100}% + 4px)` : `bottom:calc(${((rows - row) / rows) * 100}% + 4px)`;
  const icon = `<span class="brs-ask-icon" style="background-image:${SPRITES.bomb[t]}"></span>`;
  if (!bomb.ok) {
    return `
      <div class="brs-ask is-ng" style="${x};${y}" role="dialog" aria-label="爆弾を置けません">
        <div class="brs-ask-title">${icon}爆弾を置けません</div>
        <p class="brs-ask-msg">${bombFailText(t, bomb.reason!, bomb.shortfall)}</p>
        <div class="brs-ask-btns"><button class="br-btn brc-open">動作チェック</button><button class="br-btn brs-ask-no">閉じる</button></div>
      </div>`;
  }
  const keys = bomb.targets.map((h) => h.key);
  const count = (kind: string) => bomb.targets.filter((h) => tileAt(b.stage, h.key)!.kind === kind).length;
  const what = [count("brick") ? `レンガ×${count("brick")}` : "", count("hard") ? `鉄板×${count("hard")}` : ""].filter(Boolean).join("・");
  const extra = keys.length - (keys.includes(k) ? 1 : 0);
  const short = bomb.hits.length - keys.length;
  const d0 = destructionScore(r, s);
  const d1 = destructionScore(r, { broken: s.broken + keys.length, breakable: s.breakable });
  const gain = d1 - d0;
  const total0 = b.score.totalIfNow;
  const perPt = bomb.cost > 0 ? gain / bomb.cost : 0;
  const flags: string[] = [];
  if (!s.goalOpen && opensGoal(t, keys)) flags.push(`<p class="brs-ask-flag is-goal">ゴールへの道が開く！</p>`);
  else if (!s.goalOpen && keys.some((h) => b.route.blocks.includes(h))) flags.push(`<p class="brs-ask-flag">ゴールへの近道（白い点）のブロック</p>`);
  if (short > 0) flags.push(`<p class="brs-ask-flag is-warn">ポイントが足りず、${short}個は壊れずに残る</p>`);
  return `
    <div class="brs-ask" style="${x};${y}" role="dialog" aria-label="爆弾を置く前の確認">
      <div class="brs-ask-title">${icon}ここに爆弾を置く？</div>
      <dl class="brs-ask-rows">
        <dt>壊れる</dt><dd>${what}${extra ? `<small>（巻き添え ${extra}個を含む）</small>` : ""}</dd>
        <dt>使う</dt><dd><b class="is-minus">−${bomb.cost}pt</b><small>使用 ${s.spent} → ${s.spent + bomb.cost} / ${s.cap}pt</small></dd>
        <dt>得点</dt><dd><b class="is-plus">+${gain}点</b><small>Destruction ${d0} → ${d1}${gain === 0 && d0 >= r.score.destructionMax ? "（満点のため増えません）" : ""}</small></dd>
      </dl>
      <p class="brs-ask-sub">壊した数 ${s.broken} → ${s.broken + keys.length}個 ・1ptあたり +${perPt.toFixed(1)}点 ・今ゴールなら TOTAL ${total0} → ${total0 + gain}</p>
      ${flags.join("")}
      <div class="brs-ask-btns">
        <button class="br-btn brs-ask-no">やめる</button>
        <button class="br-btn brs-ask-ok br-team-${t}">置く <small>−${bomb.cost}pt</small></button>
      </div>
      <p class="brs-ask-note">同じブロックをもう一度タップしても置けます</p>
    </div>`;
}

/** 操作中のチームの盤面の下：選んだマスの説明（爆弾は盤面の上の確認から置く） */
function renderActions(t: TeamId): string {
  const b = board(t);
  const r = rules();
  if (ui.team !== t) {
    return canOperate(t)
      ? `<p class="brs-viewonly">この盤面は見るだけです。操作するには「この盤面を操作する」か、下で ${TEAM_LABEL[t]} の人を選んでください。</p>`
      : `<p class="brs-viewonly">相手チームの盤面は見るだけです（あなたの自陣は ${TEAM_LABEL[ui.home!]}）。</p>`;
  }
  let info = "";
  if (ui.selected && !askCell(t)) {
    const k = ui.selected;
    const tile = tileAt(b.stage, k)!;
    const o = b.state.opened[k];
    if (o) {
      info = `<b>${cellLabel(k)}</b>：開拓路（${esc(nameOf(o.player_id))}・${fmtDateJa(o.at)} ${fmtTimeJa(o.at)}）`;
    } else {
      const isBlock = tile.kind === "brick" || tile.kind === "hard";
      const check = checkBreak(b.stage, r, { ...asRaceState(b.state, false), winner: null }, t, k);
      const note = !isBlock || check.ok || check.reason === "insufficient_points" ? "" : ` ・まだ壊せません：${BREAK_FAIL_TEXT[check.reason!]}`;
      info = `<b>${cellLabel(k)}</b>：${tileName(tile)}${isBlock ? ` ・${check.cost}pt` : ""}${note}`;
    }
  } else if (!ended(t) && !ui.selected) {
    info = "光っているブロックをタップすると、爆弾を置く前に「使うポイント」と「増える得点」が出ます。";
  }
  return info ? `<div class="brs-actions"><p class="brs-cellinfo">${info}</p></div>` : "";
}

function renderColumn(t: TeamId): string {
  const members = view.roster.filter((p) => p.team === t).length;
  const mult = multOf(t);
  const mine = ui.team === t;
  const head = mine
    ? `<span class="brs-op">操作中：<b>${esc(nameOf(ui.player[t]))}</b></span>`
    : canOperate(t)
      ? `<button class="br-btn brs-take" data-take="${t}">この盤面を操作する</button>`
      : `<span class="brs-rival">相手チーム・見るだけ</span>`;
  const tag = ui.home === t ? "自陣" : ui.home ? "相手" : "専用の盤面";
  return `
    <div class="brs-col-head">
      <span class="br-team-name">${TEAM_LABEL[t]}<small>${tag}</small></span>
      <span class="br-team-meta">${members}人${mult !== 1 ? ` ・倍率×${mult.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}` : ""}</span>
      ${head}
    </div>
    <div class="brs-stats">${renderBudget(t)}${renderScores(t)}</div>
    ${renderGoal(t)}
    ${renderBoard(t)}
    ${renderActions(t)}`;
}

// ---------------------------------------------------------------------------
// 描画：下部（操作する人・飛行の記録・記録・デモ用）

function renderOperate(): string {
  const r = rules();
  const groups = TEAM_IDS.filter(canOperate).map((t) => {
    const chips = view.roster.filter((p) => p.team === t).map((p) => {
      const on = ui.team === t && ui.player[t] === p.id;
      return `<button class="br-chip br-team-${t}${on ? " is-on" : ""}" data-player="${p.id}" aria-pressed="${on}">${esc(p.name)}</button>`;
    }).join("");
    return `<div class="brs-people"><span class="brs-people-team br-team-${t}">${TEAM_LABEL[t]}</span><div class="br-chips">${chips}</div></div>`;
  }).join("");
  const flights = r.allowDemoFlights
    ? r.demoFlightMinutes.map((m) => `<button class="br-btn br-fly" data-min="${m}">＋${m}分<small>デモ</small></button>`).join("")
    : "";
  const t = ui.team;
  const b = board(t);
  let hint = "";
  if (b.state.goalAt) {
    hint = `${TEAM_LABEL[t]} はゴール済み。この盤面はもう壊せません（飛行の記録は続けられます）。`;
  } else if (ended(t)) {
    hint = `ステージの期間が終わりました。「新しいステージを始める」で次へ。`;
  } else if (b.state.capLeft <= 0) {
    hint = `このステージの使用上限（${b.state.cap}pt）に達しました。飛行の記録は続けられます。${b.state.goalOpen ? "ゴールしましょう。" : ""}`;
  } else if (goalReady(t)) {
    hint = `ゴールできます。ゴールのマスをタップするか「ゴールする」で確定。残りの ${b.state.spendable}pt で壊してからでも OK。`;
  } else {
    const bc = breakableCells(b.stage, r, asRaceState(b.state, false), t);
    if (bc.some((x) => x.affordable)) {
      hint = `点線で光るブロックをタップ → ドローンが隣へ移動し、使うポイントと増える得点が出る → <b>置く</b>（同じブロックをもう一度タップでも OK）。今使える ${b.state.spendable}pt。`;
    } else if (bc.length > 0) {
      const cheapest = Math.min(...bc.map((x) => checkBreak(b.stage, r, { ...asRaceState(b.state, false), winner: null }, t, x.key).cost));
      const short = cheapest - b.state.points;
      hint = cheapest > b.state.capLeft
        ? `残り枠 ${b.state.capLeft}pt では次のブロック（${cheapest}pt）を壊せません。`
        : `次のブロックまで あと <b>${short}pt</b>（約${minutesForPoints(short, multOf(t))}分の飛行）。まず飛行を記録しよう。`;
    }
  }
  const homeLine = ui.home
    ? `<p class="brs-home">自陣：<b class="br-team-${ui.home}">${TEAM_LABEL[ui.home]}</b>${ui.bothTeams ? "（デモ：両チームを操作できます）" : "（相手の盤面は見るだけ）"}
        <button class="br-btn brs-repick">チームを選び直す</button></p>`
    : "";
  return fold("operate", "操作", `${esc(nameOf(ui.player[t]))}（${TEAM_LABEL[t]}）・飛行の記録`, `
    ${homeLine}
    <div class="br-row"><span class="br-label">操作する人</span><div class="brs-people-wrap">${groups}</div></div>
    <div class="br-row"><span class="br-label">${esc(nameOf(ui.player[t]))} の飛行を記録</span>
      <div class="br-chips">${flights}
        <label class="br-btn br-file">ログファイル<small>複数可</small><input type="file" class="br-file-input" multiple hidden></label>
      </div>
    </div>
    <p class="br-hint">${hint}</p>`);
}

/** 押すと開く欄の見出し。中身は fold() で包む */
function foldHead(id: FoldId, title: string, sub: string, small = false): string {
  const on = ui.open[id];
  return `<button class="brs-fold-head${small ? " is-small" : ""}" data-fold="${id}" aria-expanded="${on}">
      <span class="brs-fold-title">${title}</span><small>${sub}</small><i class="brs-fold-mark" aria-hidden="true"></i>
    </button>`;
}

function fold(id: FoldId, title: string, sub: string, body: string, small = false): string {
  return `${foldHead(id, title, sub, small)}<div class="brs-fold-body" data-fold-body="${id}"${ui.open[id] ? "" : " hidden"}>${body}</div>`;
}

function emptyStats(): PlayerStats {
  return { flights: 0, flightMinutes: 0, earned: 0, spent: 0, broken: 0, picked: 0 };
}

/** そのステージの1人ずつの記録（両チームの盤面を合わせる） */
function runPlayers(run: StrategyRunView): Record<string, PlayerStats> {
  const out: Record<string, PlayerStats> = {};
  for (const t of TEAM_IDS) for (const [id, s] of Object.entries(run.boards[t].state.players)) out[id] = s;
  return out;
}

/** ステージの成績を両チームで比べる（結果の画面と「ステージの結果」タブで共通） */
function teamFacts(run: StrategyRunView, t: TeamId) {
  const b = run.boards[t];
  const s = b.state;
  const sc = b.score;
  const ps = Object.values(s.players);
  return {
    total: sc.total,
    speed: sc.speed ?? 0,
    speedFixed: sc.speed !== null,
    destruction: sc.destruction,
    goalMs: s.goalAt ? Date.parse(s.goalAt) - Date.parse(run.window.started_at) : null,
    broken: s.broken,
    spent: s.spent,
    cap: s.cap,
    perPt: s.spent > 0 ? s.broken / s.spent : 0,
    gained: s.earned + s.dropped,
    earned: s.earned,
    minutes: ps.reduce((a, p) => a + p.flightMinutes, 0),
    flights: ps.reduce((a, p) => a + p.flights, 0),
  };
}

/**
 * どこで差がついたか。
 * 得点に入るのは Speed と Destruction だけなので、「決め手」はその2つの点差だけで言い切る。
 * 飛行時間は得点に直接入らないため、「決め手」とは分けて「飛行との関係」として書く
 * （混ぜると、早さで勝ったのか飛行量で勝ったのかが読み取りにくいという声があった）。
 */
type WhyText = { head: string; parts: string; flight: string[] };

function analysis(run: StrategyRunView): WhyText {
  const A = teamFacts(run, "A");
  const B = teamFacts(run, "B");
  const f = { A, B };
  const w = run.outcome.winner ?? (A.total === B.total ? null : A.total > B.total ? "A" : "B");
  const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "±0");
  const label = run.outcome.final ? "決め手" : "今の差の決め手";
  const flight = [
    "飛行時間は得点に直接は入りません。飛んで得たポイントで爆弾を置けるので、壊せる数と、ゴールできる早さに効きます。",
    `飛行 A ${fmtHM(A.minutes)}・B ${fmtHM(B.minutes)} → 飛行で獲得 A ${A.earned}pt・B ${B.earned}pt → 爆弾に使用 A ${A.spent}pt・B ${B.spent}pt`,
  ];
  if (!w) {
    return {
      head: `${label}：なし（合計点が同じで引き分け）`,
      parts: `点差：Speed ${signed(A.speed - B.speed)} ／ Destruction ${signed(A.destruction - B.destruction)}（Team A から見た差）`,
      flight,
    };
  }
  const l: TeamId = w === "A" ? "B" : "A";
  const ds = f[w].speed - f[l].speed;
  const dd = f[w].destruction - f[l].destruction;
  const head = ds > 0 && dd > 0
    ? `${label}：Speed と Destruction の両方。${TEAM_LABEL[w]} が両方で上回った`
    : ds > 0
      ? `${label}：ゴールの早さ（Speed）。${TEAM_LABEL[w]} が Speed で ${ds}点 上回った${dd < 0 ? `（壊した数では ${-dd}点 負けていた）` : ""}`
      : `${label}：壊した数（Destruction）。${TEAM_LABEL[w]} が Destruction で ${dd}点 上回った${ds < 0 ? `（ゴールの早さでは ${-ds}点 負けていた）` : ""}`;
  const parts = `${TEAM_LABEL[w]} から見た点差：Speed ${signed(ds)} ＋ Destruction ${signed(dd)} ＝ 合計 ${signed(ds + dd)}点`;
  const fw = f[w];
  const fl = f[l];
  const perPt = `1ptあたりの破壊 A ${A.perPt.toFixed(2)}個・B ${B.perPt.toFixed(2)}個`;
  if (fw.minutes > fl.minutes) {
    flight.push(`${TEAM_LABEL[w]} の方が多く飛んだ。飛行量の差が、使えるポイントの差になって表れた`);
  } else if (fw.minutes < fl.minutes) {
    flight.push(`${TEAM_LABEL[w]} は飛行が少なかったのに勝った。ポイントの使い方（爆弾を置く場所・ゴールする時期）で上回った（${perPt}）`);
  } else {
    flight.push(`飛行時間は同じ。差はポイントの使い方（爆弾を置く場所・ゴールする時期）でついた（${perPt}）`);
  }
  return { head, parts, flight };
}

function renderWhy(w: WhyText): string {
  return `
    <div class="brs-why">
      <div class="brs-why-title">勝敗の分かれ目</div>
      <p class="brs-why-head">${esc(w.head)}</p>
      <p class="brs-why-parts">${esc(w.parts)}</p>
      <div class="brs-why-sub">飛行との関係（得点には直接入らない）</div>
      <ul>${w.flight.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    </div>`;
}

function renderComparison(run: StrategyRunView): string {
  const f = { A: teamFacts(run, "A"), B: teamFacts(run, "B") };
  const max = run.rules.score.speedMax + run.rules.score.destructionMax;
  const bars = TEAM_IDS.map((t) => `
    <div class="brs-vs-row br-team-${t}">
      <span class="brs-vs-name">${TEAM_LABEL[t]}</span>
      <span class="brs-vs-bar" role="img" aria-label="${TEAM_LABEL[t]}：Speed ${f[t].speed}点＋Destruction ${f[t].destruction}点">
        <span class="is-speed" style="width:${pct(f[t].speed, max)}%"></span><span class="is-dest" style="width:${pct(f[t].destruction, max)}%"></span>
      </span>
      <b class="num">${f[t].total}</b>
    </div>`).join("");
  type Row = [string, (t: TeamId) => string, ((t: TeamId) => number) | null, boolean];
  const rows: Row[] = [
    ["総合得点", (t) => `<b>${f[t].total}</b>`, (t) => f[t].total, true],
    ["Speed Score", (t) => `${f[t].speed}${f[t].speedFixed ? "" : "<small>（未確定）</small>"}`, (t) => f[t].speed, true],
    ["ゴール到達", (t) => (f[t].goalMs !== null ? `開始から ${fmtSpan(f[t].goalMs!)}` : "未到達"), (t) => (f[t].goalMs === null ? -Infinity : -f[t].goalMs!), true],
    ["Destruction Score", (t) => `${f[t].destruction}`, (t) => f[t].destruction, true],
    ["累計破壊数", (t) => `${f[t].broken}個`, (t) => f[t].broken, true],
    ["累計使用ポイント", (t) => `${f[t].spent} / ${f[t].cap}pt`, null, false],
    ["1ptあたりの破壊数", (t) => f[t].perPt.toFixed(2), (t) => f[t].perPt, true],
    ["累計獲得ポイント", (t) => `${f[t].gained}pt`, null, false],
    ["飛行（このステージ）", (t) => `${f[t].flights}回・${fmtHM(f[t].minutes)}`, null, false],
  ];
  const body = rows.map(([label, show, val]) => {
    const better = val && val("A") !== val("B") ? (val("A") > val("B") ? "A" : "B") : null;
    return `<tr><th>${label}</th>${TEAM_IDS.map((t) => `<td class="${better === t ? "is-better" : ""}">${show(t)}</td>`).join("")}</tr>`;
  }).join("");
  const ps = runPlayers(run);
  const people = TEAM_IDS.map((t) => {
    const b = run.boards[t];
    const list = view.roster.filter((p) => p.team === t).map((p) => {
      const s = ps[p.id] ?? emptyStats();
      const goal = b.state.goalBy === p.id ? `<em>GOAL</em>` : "";
      return `<li><span class="brs-p-name">${esc(p.name)}${goal}</span><span>飛行 ${fmtHM(s.flightMinutes)}（${s.flights}回）・稼いだ ${s.earned}pt・使った ${s.spent}pt・壊した ${s.broken}個${s.picked ? `・拾った ${s.picked}pt` : ""}</span></li>`;
    }).join("");
    return `<div class="brs-people-result br-team-${t}"><div class="brs-people-title">${TEAM_LABEL[t]} の個人の貢献</div><ul>${list}</ul></div>`;
  }).join("");
  return `
    <div class="brs-vs">${bars}<p class="brs-vs-legend"><i class="is-speed"></i>Speed <i class="is-dest"></i>Destruction（${max}点満点）</p></div>
    <table class="br-table brs-compare">
      <thead><tr><th></th>${TEAM_IDS.map((t) => `<th class="br-th-${t}">${TEAM_LABEL[t]}</th>`).join("")}</tr></thead>
      <tbody>${body}</tbody>
    </table>
    ${renderWhy(analysis(run))}
    ${fold("people", "個人の貢献", "だれが飛んで、だれが壊したか", `<div class="brs-people-results">${people}</div>`, true)}`;
}

function renderRecords(): string {
  const c = cur();
  const tabs: [RecordsTab, string][] = [["result", "ステージの結果"], ["people", "個人の活動記録"], ["log", "操作履歴"]];
  const tabHtml = tabs.map(([id, label]) =>
    `<button class="br-tab${ui.tab === id ? " is-on" : ""}" data-tab="${id}" aria-pressed="${ui.tab === id}">${label}</button>`).join("");
  let body = "";
  if (ui.tab === "result") {
    const past = view.past.length
      ? fold("past", "過去のステージ", `${view.past.length}件`, `<ul class="br-log">${view.past.map((r) => {
          const o = r.outcome;
          return `<li${o.winner ? ` class="br-li-${o.winner}"` : ""}><span>ステージ ${r.index}${r.run.demo_time ? "（デモ）" : ""}</span>
            <b>${o.winner ? `${TEAM_LABEL[o.winner]} 勝利` : "引き分け"}</b>
            <time>A ${o.totals.A}点（${r.boards.A.score.speed ?? 0}+${r.boards.A.score.destruction}） − B ${o.totals.B}点（${r.boards.B.score.speed ?? 0}+${r.boards.B.score.destruction}）</time></li>`;
        }).join("")}</ul><p class="br-note">過去のステージは、そのステージを始めたときのルールで計算しています。</p>`, true)
      : "";
    body = `<p class="br-note">${c.outcome.final ? "このステージの結果（確定）" : "このステージの途中経過（暫定。攻略中の Speed は合計に入れていません）"}</p>${renderComparison(c)}${past}`;
  } else if (ui.tab === "people") {
    const rows = view.roster.map((p) => {
      const s = view.lifetime[p.id];
      const d = view.lifetimeDemo[p.id] ?? { flights: 0, minutes: 0 };
      return `<tr class="br-tr-${p.team}"><th>${esc(p.name)}</th><td>${s.flights - d.flights}回・${fmtHM(s.flightMinutes - d.minutes)}</td><td>${d.flights}回・${fmtHM(d.minutes)}</td><td>${s.earned}pt</td><td>${s.picked}pt</td><td>${s.broken}個</td><td>${s.spent}pt</td></tr>`;
    }).join("");
    body = `<table class="br-table br-table-people">
      <thead><tr><th></th><th>実際の飛行</th><th>デモ</th><th>稼いだ</th><th>拾った</th><th>壊した</th><th>使った</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="br-note">個人の記録はステージが変わっても残ります。上限に達した後・ゴール後の飛行も記録されます。「デモ」はデモ用ボタンで足した飛行（実際の飛行記録とは分けて表示）。</p>`;
  } else {
    const all = TEAM_IDS.flatMap((t) => c.boards[t].state.timeline).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 60);
    const items = all.map((e) => {
      const who = esc(nameOf(e.player_id));
      const when = `${fmtDateJa(e.at)} ${fmtTimeJa(e.at)}`;
      const tag = `<i class="brs-log-team br-team-${e.team}">${e.team}</i>`;
      if (e.type === "earn") return `<li class="br-li-${e.team}"><span>${tag}${who} が ${e.minutes}分飛行${e.demo ? "（デモ）" : ""}</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "bomb") return `<li class="br-li-${e.team}"><span>${tag}${who} の爆弾でブロック${e.broken.length}個を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "drop") return `<li class="br-li-${e.team}"><span>${tag}${who} がブロックからポイントを拾った</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "break") return `<li class="br-li-${e.team}"><span>${tag}${who} が ${cellLabel(e.cell)}を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      return `<li class="br-li-${e.team} br-li-goal"><span>${tag}${who} がゴールを宣言（Speed 確定）</span><b>GOAL</b><time>${when}</time></li>`;
    }).join("");
    body = items ? `<ul class="br-log">${items}</ul>` : `<p class="br-note">まだ記録がありません。飛行を記録してみてください。</p>`;
  }
  return fold("records", "記録", "ステージの結果・個人の活動記録・操作履歴",
    `<div class="br-tabs" role="group" aria-label="記録">${tabHtml}</div><div class="br-records-body">${body}</div>`);
}

function renderAdmin(): string {
  const r = rules();
  const confirm = ui.confirm === "new"
    ? `<div class="br-confirm"><p>両チームに同じ初期盤面を配って、新しいステージを始めます（今の設定のルールで）。個人の記録と過去のステージの結果は残ります。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok" data-ok="new">始める</button></div>`
    : ui.confirm === "wipe"
      ? `<div class="br-confirm"><p>戦略版のデモデータ（飛行・破壊・個人の記録）をすべて消します。従来の Block Race と陣取りモードのデータは消えません。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok br-danger" data-ok="wipe">消す</button></div>`
      : ui.confirm === "end"
        ? `<div class="br-confirm"><p>ステージの終了時刻まで時間を進めます（デモ）。ゴールしていないチームの Speed は 0 になり、結果が確定します。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok" data-ok="end">終了まで進める</button></div>`
        : "";
  const skips = r.demoSkipHours.length
    ? `<div class="br-row"><span class="br-label">時間の経過</span><div class="br-chips">
        ${r.demoSkipHours.map((h) => `<button class="br-btn brs-skip" data-skip="${h}">＋${h % 24 === 0 ? `${h / 24}日` : `${h}時間`}<small>デモ</small></button>`).join("")}
        ${cur().outcome.final ? "" : `<button class="br-btn brs-end">ステージ終了まで進める<small>デモ</small></button>`}
      </div></div>
      <p class="br-note">デモで進めた時間：合計 ${Math.round(view.skippedHours)}時間。時間を進めたステージは「デモ（時間操作あり）」として記録し、実際の成績と区別します。</p>`
    : "";
  return fold("admin", "デモ用", "時間送り・両チームの操作・リセット・動作チェック", `
    ${skips}
    <label class="br-toggle"><input type="checkbox" class="br-route-toggle"${ui.showRoute ? " checked" : ""}> 最安ルートの目安を表示（白い点）</label>
    <label class="br-toggle"><input type="checkbox" class="brs-both-toggle"${ui.bothTeams ? " checked" : ""}> 1台で両チームを操作する（オフなら相手の盤面は見るだけ）</label>
    <div class="br-admin-btns">
      <button class="br-btn br-new">新しいステージを始める</button>
      <button class="br-btn br-wipe">実験版をリセット</button>
      <button class="br-btn brc-open">動作チェック</button>
    </div>
    ${confirm}`);
}

function render(): void {
  if (!root) return;
  const data = store.load();
  view = buildStrategySession(data, store.peekNow(data));
  for (const t of TEAM_IDS) {
    if (!view.roster.some((p) => p.id === ui.player[t])) ui.player[t] = view.roster.find((p) => p.team === t)?.id ?? "";
  }
  root.dataset.active = ui.team;
  root.querySelector(".br-stage")!.textContent = `STAGE ${cur().index}`;
  root.querySelector(".brs-top")!.innerHTML = renderTop();
  root.querySelector(".brs-tabs")!.innerHTML = renderTabs();
  const arena = root.querySelector(".brs-arena") as HTMLElement;
  arena.dataset.view = ui.view;
  for (const t of TEAM_IDS) {
    const col = root.querySelector(`.brs-col-${t}`) as HTMLElement;
    col.classList.toggle("is-active", ui.team === t);
    col.innerHTML = renderColumn(t);
  }
  root.querySelector(".brs-operate")!.innerHTML = renderOperate();
  root.querySelector(".br-records")!.innerHTML = renderRecords();
  root.querySelector(".br-admin")!.innerHTML = renderAdmin();
  // 両チームの攻略が終わった（または期間が終わった）ら、結果を一度だけ出す
  if (cur().outcome.final && ui.resultShown !== cur().run.id && !busy) showResult();
}

// ---------------------------------------------------------------------------
// 演出（従来版と同じ）

function toast(msg: string): void {
  const el = root?.querySelector(".br-toast") as HTMLElement | null;
  if (!el) return;
  el.textContent = msg;
  el.classList.add("is-on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("is-on"), 2400);
}

function colEl(team: TeamId): HTMLElement | null {
  return root?.querySelector(`.brs-col-${team}`) ?? null;
}

function addOverlay(team: TeamId, k: CellKey, className: string, html = "", ms = 0): HTMLElement | null {
  const layer = colEl(team)?.querySelector(".br-layer");
  if (!layer) return null;
  const el = document.createElement("div");
  el.className = className;
  el.setAttribute("style", placeStyle(board(team), k));
  el.innerHTML = html;
  layer.append(el);
  if (ms > 0) later(() => el.remove(), ms);
  return el;
}

function moveDrone(team: TeamId, path: CellKey[], then?: () => void, save = true): void {
  if (path.length === 0) {
    then?.();
    return;
  }
  const el = colEl(team)?.querySelector(`.br-drone-${team}`) as HTMLElement | null;
  const step = reducedMotion() ? 0 : STEP_MS;
  busy = true;
  el?.classList.add("is-moving");
  path.forEach((k, i) => later(() => {
    if (el) el.setAttribute("style", `${placeStyle(board(team), k)};background-image:${SPRITES.drone[team]}`);
  }, step * i));
  later(() => {
    busy = false;
    el?.classList.remove("is-moving");
    if (save) safely("ドローンの位置", () => store.setDrone({ kind: "team", team }, path[path.length - 1]));
    render();
    then?.();
  }, step * path.length + 20);
}

function placeBomb(): void {
  if (busy) return;
  const team = ui.team;
  const b = board(team);
  const at = droneAt(team);
  const check = checkStrategyBomb(b.state, rules(), ended(team), at);
  if (!check.ok) {
    const msg = check.reason === "game_over" && !b.state.goalAt ? failText("stage_over") : failText(check.reason!);
    recordIssue("bomb", `${TEAM_LABEL[team]}：${msg}（保有 ${b.state.points}pt・使える ${b.state.spendable}pt・ドローン ${cellLabel(at)}）`);
    toast(msg);
    return;
  }
  const flames = blastPath(b.stage, rules(), b.state.opened, team, at);
  const wasOpen = b.state.goalOpen;
  const fuse = reducedMotion() ? 0 : FUSE_MS;

  busy = true;
  const bombEl = fuse > 0 ? addOverlay(team, at, "br-bomb", `<i class="br-spark" style="background-image:${SPRITES.spark}"></i>`) : null;
  if (bombEl) bombEl.style.backgroundImage = SPRITES.bomb[team];
  colEl(team)?.querySelector(`.br-drone-${team}`)?.classList.add("is-lifting");

  later(() => {
    busy = false;
    if (!safely("爆弾", () => store.addBomb(ui.player[team], { kind: "team", team }, at))) {
      bombEl?.remove();
      render();
      return;
    }
    ui.selected = null;
    render();
    explode(team, at, flames, check.targets.map((h) => h.key), check.cost);
    const tl = board(team).state.timeline;
    const last = [...tl].reverse().find((e) => e.type === "bomb");
    const drops = last ? tl.flatMap((e) => (e.type === "drop" && e.id.startsWith(`${last.id}:`) ? [e] : [])) : [];
    drops.forEach((d, i) => later(() => {
      addOverlay(team, d.cell, "br-drop", `<span style="background-image:${SPRITES.coin}"></span><b>+${d.delta}</b>`, 1500);
    }, 380 + i * 120));
    if (drops.length) later(() => toast(`ブロックから ${drops.reduce((s, d) => s + d.delta, 0)}pt 出た！（使用上限は増えません）`), 450);
    if (!wasOpen && board(team).state.goalOpen) {
      later(() => toast(`${TEAM_LABEL[team]}：ゴールへの道が開通！ 今ゴールするか、さらに壊すか選べます`), 900);
      const goalEl = colEl(team)?.querySelector(".brs-goal") as HTMLElement | null;
      goalEl?.scrollIntoView?.({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    }
  }, fuse);
}

function explode(team: TeamId, at: CellKey, flames: CellKey[], broken: CellKey[], cost: number): void {
  const brokenSet = new Set(broken);
  const tileKind = (k: CellKey) => tileAt(board(team).stage, k)!.kind;
  addOverlay(team, at, "br-flame is-center", `<span style="background-image:${SPRITES.blast}"></span>`, 700);
  flames.forEach((k, i) => {
    const [r0, c0] = parseKey(at);
    const [r, c] = parseKey(k);
    const dir = r < r0 ? "up" : r > r0 ? "down" : c < c0 ? "left" : "right";
    later(() => {
      addOverlay(team, k, `br-flame is-${dir}`, `<span style="background-image:${SPRITES.blast}"></span>`, 650);
      if (brokenSet.has(k)) {
        colEl(team)?.querySelector(`.br-cell[data-key="${k}"]`)?.classList.add("just-opened");
        const debris = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]]
          .map(([dx, dy]) => `<i style="--dx:${dx};--dy:${dy}"></i>`).join("");
        addOverlay(team, k, `br-fx${tileKind(k) === "hard" ? " is-hard" : ""}`, debris, 800);
      }
    }, 40 + 30 * i);
  });
  addOverlay(team, at, `br-fx br-team-${team}`, `<span class="br-ring"></span><b>−${cost}</b>`, 950);
  const boardEl = colEl(team)?.querySelector(".br-board") as HTMLElement | null;
  boardEl?.classList.remove("is-shaking");
  void boardEl?.offsetWidth;
  boardEl?.classList.add("is-shaking");
}

function winEl(): HTMLElement {
  return root!.querySelector(".br-win") as HTMLElement;
}

/** ゴールするかの確認。今の得点の見込みと、使わずに終わるポイントを見せる */
function openGoalConfirm(t: TeamId): void {
  const b = board(t);
  const sc = b.score;
  const el = winEl();
  el.innerHTML = `
    <div class="br-win-card br-team-${t}" role="dialog" aria-label="ゴールの確認">
      <div class="br-win-scene">
        <span class="br-win-flag" style="background-image:${SPRITES.goal}"></span>
        <span class="br-win-drone" style="background-image:${SPRITES.drone[t]}"></span>
      </div>
      <div class="brs-confirm-title">${TEAM_LABEL[t]}、ゴールしますか？</div>
      <table class="br-table brs-result-table"><tbody>
        <tr><th>Speed（ここで確定）</th><td>${sc.speedIfNow}</td></tr>
        <tr><th>Destruction（${b.state.broken}個）</th><td>${sc.destruction}</td></tr>
        <tr><th>TOTAL</th><td><b>${sc.totalIfNow}</b></td></tr>
      </tbody></table>
      <p class="br-note">ゴールすると、この盤面ではもう壊せません。${b.state.spendable > 0 ? `今使える ${b.state.spendable}pt（残り枠 ${b.state.capLeft}pt）は使わずに終わります。` : ""}待つと Speed は下がりますが、壊せば Destruction が上がります。</p>
      <div class="br-admin-btns">
        <button class="br-btn br-ok brs-goal-ok" data-goal-ok="${t}">ゴールする（確定）</button>
        <button class="br-btn br-win-close" data-defer="${t}">まだ壊す</button>
      </div>
    </div>`;
  el.hidden = false;
}

function declareGoal(t: TeamId): void {
  if (!goalReady(t)) return;
  const b = board(t);
  const goal = b.stage.goal;
  winEl().hidden = true;
  const from = droneAt(t);
  // ゴールの隣まで歩いてから、ゴールのマスへ飛ぶ
  const spot = standingSpotFor(t, goal);
  const path = [...(spot ? walkPath(t, from, spot) ?? [] : []), goal];
  moveDrone(t, path, () => {
    if (!safely("ゴール", () => store.addGoal(ui.player[t], { kind: "team", team: t }, goal))) return;
    render();
    showGoal(t);
  }, false);
}

/** 1チームがゴールしたとき（そのチームの攻略終了。結果は両チームが終わってから） */
function showGoal(t: TeamId): void {
  if (cur().outcome.final) { showResult(); return; }
  const b = board(t);
  const rival = other(t);
  const el = winEl();
  el.innerHTML = `
    <div class="br-win-card br-team-${t}" role="dialog" aria-label="ゴール">
      <div class="br-win-scene">
        <span class="br-win-flag" style="background-image:${SPRITES.goal}"></span>
        <span class="br-win-drone" style="background-image:${SPRITES.drone[t]}"></span>
      </div>
      <div class="br-win-title">${TEAM_LABEL[t]} GOAL!</div>
      <p class="br-win-who">ゴールしたのは <b>${esc(nameOf(b.state.goalBy ?? ""))}</b></p>
      <table class="br-table brs-result-table"><tbody>
        <tr><th>Speed（確定）</th><td>${b.score.speed}</td></tr>
        <tr><th>Destruction（${b.state.broken}個）</th><td>${b.score.destruction}</td></tr>
        <tr><th>TOTAL</th><td><b>${b.score.total}</b></td></tr>
      </tbody></table>
      <p class="br-note">${TEAM_LABEL[t]} の盤面はここで確定（もう壊せません）。${TEAM_LABEL[rival]} は攻略を続けられます。${TEAM_LABEL[rival]} が終わるか、期間が終わったら勝敗が決まります。</p>
      <div class="br-admin-btns"><button class="br-btn br-win-close">盤面を見る</button></div>
    </div>`;
  el.hidden = false;
}

/** 勝敗の結果（両チームの攻略が終わった、または期間が終わった） */
function showResult(): void {
  const c = cur();
  ui.resultShown = c.run.id;
  const o = c.outcome;
  const tc = o.winner ?? "A";
  const el = winEl();
  el.innerHTML = `
    <div class="br-win-card brs-result-card br-team-${tc}${o.winner ? "" : " is-draw"}" role="dialog" aria-label="結果">
      <div class="br-win-title">${o.winner ? `${TEAM_LABEL[o.winner]} WIN!` : "DRAW"}</div>
      <p class="br-win-who">ステージ ${c.index} の結果${c.run.demo_time ? "（デモ・時間操作あり）" : ""} ・総合得点 A ${o.totals.A} − B ${o.totals.B}</p>
      ${renderComparison(c)}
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
  const team = ui.team;
  const b = board(team);
  if (ended(team)) {
    ui.selected = k;
    render();
    return;
  }
  if (k === b.stage.goal) {
    if (!b.state.goalOpen) {
      ui.selected = k;
      render();
      toast("まだゴールへの道が開いていません。ゴールの隣のブロックを壊そう");
      return;
    }
    // ゴールの隣まで動いてから、ゴールするかを聞く
    const spot = standingSpotFor(team, k);
    const at = droneAt(team);
    moveDrone(team, spot && spot !== at ? walkPath(team, at, spot) ?? [] : [], () => openGoalConfirm(team));
    return;
  }
  const at = droneAt(team);
  // 同じマスを2回タップ：確認が出ていれば、そのまま爆弾を置く
  if (ui.selected === k && askCell(team) === k && (k === at || bombWouldBreak(team, k))) {
    placeBomb();
    return;
  }
  if (k === at) {
    // ドローンのマスをタップ：その場所に置いたときの確認を出す
    ui.selected = k;
    render();
    return;
  }
  const path = walkPath(team, at, k);
  if (path) {
    ui.selected = null;
    moveDrone(team, path);
    return;
  }
  ui.selected = k;
  const c = checkBreak(b.stage, rules(), asRaceState(b.state, false), team, k);
  const spot = c.ok || c.reason === "insufficient_points" ? standingSpotFor(team, k) : null;
  if (spot && spot !== at) {
    moveDrone(team, walkPath(team, at, spot) ?? []);
    return;
  }
  render();
}

/** 今のドローンの場所に爆弾を置くと、ブロック k が壊れるか */
function bombWouldBreak(team: TeamId, k: CellKey): boolean {
  const bomb = checkStrategyBomb(board(team).state, rules(), ended(team), droneAt(team));
  return bomb.ok && bomb.targets.some((h) => h.key === k);
}

/** 欄を開く・閉じる。描き直さずにその場で切り替え、次に描き直しても同じ状態にする */
function toggleFold(head: HTMLElement): void {
  const id = head.dataset.fold as FoldId;
  ui.open[id] = !ui.open[id];
  head.setAttribute("aria-expanded", String(ui.open[id]));
  const body = head.nextElementSibling as HTMLElement | null;
  if (body?.dataset.foldBody === id) body.hidden = !ui.open[id];
}

function switchTeam(t: TeamId, player?: string): void {
  ui.team = t;
  ui.view = t;
  if (player) ui.player[t] = player;
  ui.selected = null;
  render();
}

function onClick(ev: Event): void {
  const target = ev.target as HTMLElement;
  const el = target.closest("button, [data-ok]") as HTMLElement | null;
  if (!el || !root) return;

  // 公開版（ログインの無い Pages）では陣取りへ戻らず、もう一方の Block Race を開く
  if (el.matches(".br-back")) { location.hash = el.dataset.to ? `#/${el.dataset.to}` : "#/home"; return; }
  if (el.dataset.fold) { toggleFold(el); return; }
  if (el.matches(".br-howto")) { openIntro(root, () => {}, rules(), { pages: strategyIntroPages(rules()), seenKey: STRATEGY_INTRO_SEEN_KEY, label: "Block Race 戦略版の遊び方" }); return; }
  if (el.dataset.defer) { ui.goalDeferred[el.dataset.defer as TeamId] = true; winEl().hidden = true; render(); return; }
  if (el.matches(".br-win-close")) { winEl().hidden = true; return; }
  if (el.matches(".brs-show-result")) { showResult(); return; }
  if (el.matches(".brc-open")) { openCheckPanel(root, snapshot); return; }
  if (el.dataset.view) { ui.view = el.dataset.view as TeamId; render(); return; }
  if (el.dataset.tab) { ui.tab = el.dataset.tab as RecordsTab; render(); return; }
  if (busy) {
    if (el.matches(".brs-ask-ok") || el.dataset.key || el.dataset.goal || el.dataset.goalOk) toast("ドローンの移動中・爆発待ちです。少し待ってからもう一度");
    return;
  }
  if (el.matches(".brs-repick")) { openPicker(); return; }
  if (el.dataset.take) {
    const t = el.dataset.take as TeamId;
    if (!canOperate(t)) { toast("相手チームの盤面は見るだけです"); return; }
    switchTeam(t);
    toast(`${TEAM_LABEL[ui.team]}（${nameOf(ui.player[ui.team])}）を操作します`);
    return;
  }
  if (el.dataset.player) {
    const p = view.roster.find((x) => x.id === el.dataset.player);
    if (p && canOperate(p.team)) {
      switchTeam(p.team, p.id);
      if (p.team === ui.home) persistPrefs();
    }
    return;
  }
  if (el.dataset.goal) { openGoalConfirm(el.dataset.goal as TeamId); return; }
  if (el.dataset.goalOk) { declareGoal(el.dataset.goalOk as TeamId); return; }
  if (el.dataset.min) {
    const m = Number(el.dataset.min);
    if (!safely("飛行の記録", () => store.addDemoFlight(ui.player[ui.team], m))) { render(); return; }
    render();
    toast(`${nameOf(ui.player[ui.team])} が ${m}分飛行（デモ）`);
    return;
  }
  if (el.dataset.skip) {
    const h = Number(el.dataset.skip);
    if (!safely("時間送り", () => store.skipTime(h))) return;
    render();
    toast(`時間を ${h}時間 進めました（デモ）`);
    return;
  }
  if (el.dataset.key) { onCellTap(el.dataset.key); return; }
  if (el.matches(".brs-ask-ok")) { placeBomb(); return; }
  if (el.matches(".brs-ask-no")) { ui.selected = null; render(); return; }
  if (el.matches(".brs-end")) { ui.confirm = "end"; render(); return; }
  if (el.matches(".br-new")) { ui.confirm = "new"; render(); return; }
  if (el.matches(".br-wipe")) { ui.confirm = "wipe"; render(); return; }
  if (el.matches(".br-cancel")) { ui.confirm = null; render(); return; }
  if (el.dataset.ok === "end") {
    ui.confirm = null;
    if (!safely("時間送り", () => store.skipToEnd())) return;
    render();
    toast("ステージの終了時刻まで進めました（デモ）");
    return;
  }
  if (el.dataset.ok === "new") {
    if (!safely("新しいステージ", () => store.startNewRun())) return;
    ui.confirm = null;
    ui.selected = null;
    ui.goalDeferred = { A: false, B: false };
    winEl().hidden = true;
    render();
    toast("新しいステージを始めました（両チームに同じ盤面）");
    return;
  }
  if (el.dataset.ok === "wipe") {
    store.wipe();
    resetIntroSeen(STRATEGY_INTRO_SEEN_KEY);
    clearPrefs();
    ui.home = null;
    ui.bothTeams = false;
    ui.confirm = null;
    ui.selected = null;
    ui.resultShown = null;
    ui.goalDeferred = { A: false, B: false };
    render();
    toast("戦略版のデモデータを消しました");
    openPicker();
  }
}

/** 自陣の設定を画面に反映する */
function applyPrefs(p: TeamPrefs): void {
  ui.home = p.team;
  ui.bothTeams = p.bothTeams;
  ui.team = p.team;
  ui.view = p.team;
  ui.selected = null;
  if (view?.roster.some((x) => x.id === p.player && x.team === p.team)) ui.player[p.team] = p.player;
}

function persistPrefs(): void {
  if (ui.home) savePrefs({ team: ui.home, player: ui.player[ui.home], bothTeams: ui.bothTeams });
}

/** 「あなたのチームは？」を開く。選んだら反映して、then を呼ぶ（初回は遊び方へ） */
function openPicker(then?: () => void): void {
  if (!root) return;
  root.querySelector(".brs-pick")?.remove();
  const current: TeamPrefs | null = ui.home ? { team: ui.home, player: ui.player[ui.home], bothTeams: ui.bothTeams } : null;
  openTeamPicker(root, view.roster, current, (p) => {
    applyPrefs(p);
    render();
    toast(`自陣は ${TEAM_LABEL[p.team]}（${nameOf(ui.player[p.team])}）${p.bothTeams ? "。デモ：両チームを操作できます" : "。相手の盤面は見るだけです"}`);
    then?.();
  });
}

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

function snapshot(): GameSnapshot {
  const t = ui.team;
  const b = board(t);
  const at = droneAt(t);
  const bomb = checkStrategyBomb(b.state, rules(), ended(t), at);
  const bc = ended(t) ? [] : breakableCells(b.stage, rules(), asRaceState(b.state, false), t);
  const code = !bomb.ok && bomb.reason === "game_over" && !b.state.goalAt ? "stage_over" : bomb.reason ?? null;
  return {
    mode: "戦略版", team: TEAM_LABEL[t], player: nameOf(ui.player[t]),
    points: b.state.points, spendable: b.state.spendable, capLeft: b.state.capLeft, drone: cellLabel(at),
    bombOk: bomb.ok, bombReason: bomb.ok ? null : failText(code as StrategyFailReason), bombReasonCode: code,
    breakable: bc.length, affordable: bc.filter((x) => x.affordable).length,
    ended: ended(t), busy, storageKey: STRATEGY_STORAGE_KEY,
  };
}

export function mount(parent: HTMLElement, _ctx: RouterContext): void {
  startCapture();
  store = new StrategyStore(undefined, STRATEGY_CONFIG);
  busy = false;
  const roster: Player[] = store.load().roster;
  const prefs = loadPrefs();
  ui = {
    home: null,
    bothTeams: false,
    team: "A",
    player: {
      A: roster.find((p) => p.team === "A")?.id ?? "",
      B: roster.find((p) => p.team === "B")?.id ?? "",
    },
    view: "A",
    selected: null,
    showRoute: true,
    goalDeferred: { A: false, B: false },
    tab: "result",
    confirm: null,
    resultShown: null,
    // 操作だけ最初から開く。記録・デモ用は押したら開く（スマホで長くなりすぎないように）
    open: { operate: true, records: false, admin: false, people: false, past: false },
  };
  if (prefs) {
    ui.home = prefs.team;
    ui.bothTeams = prefs.bothTeams;
    ui.team = prefs.team;
    ui.view = prefs.team;
    if (roster.some((p) => p.id === prefs.player && p.team === prefs.team)) ui.player[prefs.team] = prefs.player;
  }

  root = document.createElement("div");
  root.className = "br-screen brs-screen";
  root.dataset.screen = "block-race-strategy";
  root.innerHTML = `
    <div class="brs-sticky">
      <header class="br-header">
        ${isPagesDemo()
          ? `<button class="br-back" data-to="block-race" aria-label="従来版の Block Race を開く">従来版へ</button>`
          : `<button class="br-back" aria-label="陣取りモードに戻る">‹ 陣取り</button>`}
        <div class="br-title">BLOCK RACE <span class="br-badge">戦略版</span></div>
        <span class="br-stage"></span>
        <button class="br-howto" aria-label="遊び方を見る">？ 遊び方</button>
      </header>
      <nav class="brs-tabs" aria-label="表示する盤面"></nav>
    </div>
    <section class="brs-top br-card" aria-label="ステージ"></section>
    <div class="brs-arena">
      <section class="brs-col brs-col-A br-team-A" aria-label="Team A"></section>
      <section class="brs-col brs-col-B br-team-B" aria-label="Team B"></section>
    </div>
    <div class="brs-bottom">
      <section class="br-card brs-operate br-control"></section>
      <section class="br-card br-records"></section>
      <section class="br-card br-admin"></section>
    </div>
    <div class="br-win" hidden></div>
    <div class="br-toast" role="status" aria-live="polite"></div>`;
  parent.append(root);

  root.addEventListener("click", onClick);
  root.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.matches(".br-route-toggle")) { ui.showRoute = t.checked; render(); }
    if (t.matches(".brs-both-toggle")) {
      ui.bothTeams = t.checked;
      if (!ui.bothTeams && ui.home) { ui.team = ui.home; ui.view = ui.home; ui.selected = null; }
      persistPrefs();
      render();
      toast(ui.bothTeams ? "デモ：1台で両チームを操作できます" : "相手チームの盤面は見るだけにしました");
    }
    if (t.matches(".br-file-input") && t.files?.length) {
      const files = [...t.files];
      t.value = "";
      void importFiles(files);
    }
  });
  render();
  // 残り時間・Speed の見込みを1分ごとに更新する（操作中は待つ）
  tickTimer = window.setInterval(() => { if (!busy) render(); }, 60000);

  // ローディング → （まだなら）自陣を選ぶ → （初回なら）遊び方
  const intro = () => {
    if (root && !introSeen(STRATEGY_INTRO_SEEN_KEY)) {
      openIntro(root, () => {}, rules(), { pages: strategyIntroPages(rules()), seenKey: STRATEGY_INTRO_SEEN_KEY, label: "Block Race 戦略版の遊び方" });
    }
  };
  showLoading(root, reducedMotion() ? 300 : LOADING_MS, () => {
    if (!root) return;
    if (!ui.home) openPicker(intro);
    else intro();
  });
}

export function unmount(): void {
  if (root) stopCapture();
  window.clearTimeout(toastTimer);
  window.clearInterval(tickTimer);
  for (const id of timers) window.clearTimeout(id);
  timers.clear();
  busy = false;
  goalCostCache.clear();
  root?.remove();
  root = null;
}
