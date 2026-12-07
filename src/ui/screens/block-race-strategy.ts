// Block Race 戦略版の画面（#/block-race-strategy）。個人提案の実験モード（比較用）。
//
// 従来版（#/block-race）と見た目・操作はほぼ同じ。違うのはゲームの仕組みだけ：
//   - 各チームが同じ初期盤面を1枚ずつ持つ（PC では左右に並べ、スマホでは自分の盤面＋相手を見るボタン）
//   - 1ステージで使えるポイントの累計に上限（使用枠）
//   - Speed Score ＋ Destruction Score の合計で勝敗。ステージは決まった期間
// ドット絵・爆発・ドローンの移動・CSS は従来版のものをそのまま使う（block-race.css・sprites.ts）。
// 画面は「出来事を保存 → 全部を再生して描き直す」だけ。ルールは src/block-race/strategy/ にある。
import type { RouterContext } from "../router";
import { TEAM_IDS } from "../../block-race/config";
import type { Player, TeamId } from "../../block-race/config";
import { BREAK_FAIL_TEXT, blastPath, breakableCells, checkBreak, reachableRegion } from "../../block-race/engine";
import type { PlayerStats } from "../../block-race/engine";
import { currentMultiplier, minutesForPoints } from "../../block-race/points";
import { SPRITES } from "../../block-race/sprites";
import { neighbors4, parseKey, tileAt } from "../../block-race/stage";
import type { CellKey, Tile } from "../../block-race/stage";
import { bombGoalCost } from "../../block-race/strategy/balance";
import { STRATEGY_CONFIG } from "../../block-race/strategy/config";
import type { StrategyConfig } from "../../block-race/strategy/config";
import { STRATEGY_FAIL_TEXT, asRaceState, checkStrategyBomb, destructionTarget } from "../../block-race/strategy/engine";
import type { StrategyFailReason } from "../../block-race/strategy/engine";
import type { BoardView, StrategyRunView, StrategySession } from "../../block-race/strategy/session";
import { buildStrategySession } from "../../block-race/strategy/session";
import { StrategyStore } from "../../block-race/strategy/store";
import { parseFlightLog } from "../../flightlog";
import { fmtDateJa, fmtHM, fmtTimeJa } from "../format";
import "../../block-race/block-race.css";
import "./block-race-strategy.css";
import { introSeen, openIntro, resetIntroSeen, showLoading } from "./block-race-intro";
import { STRATEGY_INTRO_SEEN_KEY, strategyIntroPages } from "./block-race-strategy-intro";
import { recordIssue, startCapture, stopCapture } from "../../block-race/diagnostics";
import { STRATEGY_STORAGE_KEY } from "../../block-race/strategy/store";
import type { GameSnapshot } from "./block-race-check";
import { openCheckPanel } from "./block-race-check";

type RecordsTab = "team" | "people" | "log" | "past";

type UiState = {
  team: TeamId;
  player: Record<TeamId, string>;
  selected: CellKey | null;
  showRoute: boolean;
  /** スマホで相手の盤面も出すか（PC では常に左右に並ぶ） */
  showRival: boolean;
  tab: RecordsTab;
  confirm: "new" | "wipe" | null;
  /** 結果の画面をもう出したステージ（何度も出さないため） */
  resultShown: string | null;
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

const cur = (): StrategyRunView => view.current;
const rules = (): StrategyConfig => cur().rules;
const board = (t: TeamId): BoardView => cur().boards[t];
const ended = (t: TeamId): boolean => board(t).score.ended;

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
  if (b.state.goalAt) return 0;
  const k = `${cur().run.id}|${t}|${b.state.spent}|${Object.keys(b.state.opened).sort().join(";")}`;
  if (!goalCostCache.has(k)) {
    if (goalCostCache.size > 50) goalCostCache.clear();
    goalCostCache.set(k, bombGoalCost(b.stage, rules(), b.state.opened, b.state.spent));
  }
  return goalCostCache.get(k)!;
}

// ---------------------------------------------------------------------------
// ドローンの位置（盤面ごと）

function regionOf(team: TeamId): Set<CellKey> {
  const b = board(team);
  return reachableRegion(b.stage, rules(), b.state.opened, team);
}

function droneAt(team: TeamId): CellKey {
  const saved = cur().run.drones?.[board(team).id];
  if (saved && regionOf(team).has(saved)) return saved;
  return board(team).stage.bases[team];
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
// 描画

function renderStageBar(): string {
  const c = cur();
  const now = Date.parse(c.at);
  const left = Date.parse(c.window.ends_at) - now;
  const demo = c.run.demo_time ? `<span class="brs-demo">デモ（時間操作あり）</span>` : "";
  const status = c.outcome.final
    ? `<b>結果確定</b>：${c.outcome.winner ? `${TEAM_LABEL[c.outcome.winner]} の勝ち` : "引き分け"}（A ${c.outcome.totals.A} − B ${c.outcome.totals.B}）`
    : `残り <b class="num">${fmtSpan(left)}</b>（${fmtDateJa(c.window.ends_at)} ${fmtTimeJa(c.window.ends_at)} まで）`;
  return `<div class="brs-stagebar${c.outcome.final ? " is-final" : ""}">${status}${demo}</div>`;
}

function renderScore(): string {
  const r = rules();
  return TEAM_IDS.map((t) => {
    const b = board(t);
    const s = b.state;
    const sc = b.score;
    const mult = currentMultiplier(view.roster, t, r);
    const members = view.roster.filter((p) => p.team === t).length;
    const usedPct = Math.round((s.spent / Math.max(1, s.cap)) * 100);
    let goalLine: string;
    if (s.goalAt) {
      goalLine = `<b>ゴール済み</b>（開始から ${fmtSpan(Date.parse(s.goalAt) - Date.parse(cur().window.started_at))}）`;
    } else if (sc.ended) {
      goalLine = `期間内にゴールできませんでした`;
    } else {
      const need = goalCost(t);
      if (need === null) {
        goalLine = `<span class="brs-warn">残り枠 ${s.capLeft}pt ではゴールに届きません</span>`;
      } else {
        const more = Math.max(0, need - s.points);
        goalLine = `ゴールまで 目安 <b class="num">${need}</b>pt` +
          (more > 0 ? `<br><span class="br-sub">あと ${more}pt ≈ 約${minutesForPoints(more, mult)}分の飛行</span>`
                    : `<br><span class="br-sub">保有ポイントで届きます</span>`);
      }
    }
    const speed = sc.speed !== null
      ? `Speed <b class="num">${sc.speed}</b><small>確定</small>`
      : `Speed <b class="num">${sc.speedIfNow}</b><small>見込み</small>`;
    const total = sc.speed !== null
      ? `合計 <b class="num">${sc.total}</b>`
      : `合計 <b class="num">${sc.total}</b><small>（今ゴールなら ${sc.totalIfNow}）</small>`;
    return `
      <div class="br-team br-team-${t}${ui.team === t ? " is-active" : ""}${s.goalAt ? " is-winner" : ""}">
        <div class="br-team-head">
          <span class="br-team-name">${TEAM_LABEL[t]}</span>
          <span class="br-team-meta">${members}人${mult !== 1 ? ` ・倍率×${mult.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}` : ""}</span>
        </div>
        <div class="br-team-points"><span class="num">${s.points}</span><small>pt 保有</small></div>
        <div class="brs-cap">使用 <b class="num">${s.spent}</b> / ${s.cap}pt ・残り枠 <b class="num">${s.capLeft}</b></div>
        <div class="br-progress" role="progressbar" aria-valuenow="${usedPct}" aria-valuemin="0" aria-valuemax="100" aria-label="${TEAM_LABEL[t]} の使用枠">
          <span style="width:${usedPct}%"></span>
        </div>
        <div class="br-team-goal">${goalLine}</div>
        <div class="brs-scores">${speed}<span>Destruction <b class="num">${sc.destruction}</b></span><span class="brs-total">${total}</span></div>
        <div class="br-team-foot">破壊 <b class="num">${s.broken}</b>個 ・獲得 <b class="num">${s.earned}</b>pt${s.dropped ? ` ・拾った <b class="num">${s.dropped}</b>pt` : ""}</div>
      </div>`;
  }).join("");
}

function renderControl(): string {
  const r = rules();
  const teamTabs = TEAM_IDS.map((t) => `
    <button class="br-seg br-seg-${t}${ui.team === t ? " is-on" : ""}" data-team="${t}" aria-pressed="${ui.team === t}">
      ${TEAM_LABEL[t]}<small>${TEAM_LABEL[t]} の盤面</small>
    </button>`).join("");
  const players = view.roster.filter((p) => p.team === ui.team).map((p) => `
    <button class="br-chip${ui.player[ui.team] === p.id ? " is-on" : ""}" data-player="${p.id}" aria-pressed="${ui.player[ui.team] === p.id}">${esc(p.name)}</button>`).join("");
  const flights = r.allowDemoFlights
    ? r.demoFlightMinutes.map((m) => `<button class="br-btn br-fly" data-min="${m}">＋${m}分<small>デモ</small></button>`).join("")
    : "";

  const b = board(ui.team);
  let hint = "";
  if (b.state.goalAt) {
    hint = `${TEAM_LABEL[ui.team]} はゴール済み。この盤面はもう壊せません（飛行の記録は続けられます）。`;
  } else if (b.score.ended) {
    hint = `ステージの期間が終わりました。「新しいステージを始める」で次へ。`;
  } else if (b.state.capLeft <= 0) {
    hint = `このステージの使用上限（${b.state.cap}pt）に達しました。飛行の記録は続けられます。`;
  } else {
    const bc = breakableCells(b.stage, r, asRaceState(b.state, false), ui.team);
    if (bc.some((x) => x.affordable)) {
      hint = `点線で光るブロックをタップ → ドローンが隣へ移動 → <b>爆弾</b>で壊す（今使える ${b.state.spendable}pt）。`;
    } else if (bc.length > 0) {
      const cheapest = Math.min(...bc.map((x) => checkBreak(b.stage, r, { ...asRaceState(b.state, false), winner: null }, ui.team, x.key).cost));
      const short = cheapest - b.state.points;
      hint = cheapest > b.state.capLeft
        ? `残り枠 ${b.state.capLeft}pt では次のブロック（${cheapest}pt）を壊せません。`
        : `次のブロックまで あと <b>${short}pt</b>（約${minutesForPoints(short, currentMultiplier(view.roster, ui.team, r))}分の飛行）。`;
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

function placeStyle(b: BoardView, k: CellKey): string {
  const [r, c] = parseKey(k);
  return `left:${(c / b.stage.cols) * 100}%;top:${(r / b.stage.rows) * 100}%;width:${100 / b.stage.cols}%;height:${100 / b.stage.rows}%`;
}

/** 操作する盤面（従来版と同じ見た目・操作） */
function renderMainBoard(): string {
  const t = ui.team;
  const b = board(t);
  const r = rules();
  const isEnded = ended(t);
  const st = asRaceState(b.state, isEnded);
  const bc = new Map(isEnded ? [] : breakableCells(b.stage, r, st, t).map((x) => [x.key, x.affordable]));
  const route = ui.showRoute && !isEnded ? new Set(b.route.blocks) : new Set<string>();
  const myDrone = droneAt(t);
  const bomb = isEnded ? null : checkStrategyBomb(b.state, r, false, myDrone);
  const willBreak = new Set(bomb?.targets.map((h) => h.key) ?? []);
  const willHit = new Set(bomb?.hits.map((h) => h.key) ?? []);

  let cells = "";
  for (let row = 0; row < b.stage.rows; row++) {
    for (let col = 0; col < b.stage.cols; col++) {
      const k = `${row},${col}`;
      const tile = tileAt(b.stage, k)!;
      const o = b.state.opened[k];
      const cls = ["br-cell", `k-${o ? "open" : tile.kind}`];
      if (o) cls.push(`open-${o.team}`);
      const can = bc.get(k);
      if (can === true) cls.push("is-breakable");
      if (can === false) cls.push("is-locked");
      if (willBreak.has(k)) cls.push("is-blast");
      else if (willHit.has(k)) cls.push("is-blast-short");
      if (route.has(k)) cls.push("is-route");
      if (ui.selected === k) cls.push("is-selected");
      const cost = can !== undefined || willHit.has(k) ? `<span class="br-cost">${checkBreak(b.stage, r, { ...st, winner: null }, t, k).cost}</span>` : "";
      const label = o ? `${cellLabel(k)} ${TEAM_LABEL[o.team]} の開拓路` : `${cellLabel(k)} ${tileName(tile)}`;
      cells += `<button class="${cls.join(" ")}" data-key="${k}" style="background-image:${spriteFor(b, k)}" aria-label="${label}">${cost}</button>`;
    }
  }
  const drone = `<div class="br-drone br-drone-${t} is-mine" data-drone="${t}" style="${placeStyle(b, myDrone)};background-image:${SPRITES.drone[t]}" aria-hidden="true"></div>`;
  const banner = b.state.goalAt
    ? `<div class="br-board-banner br-team-${t}">${TEAM_LABEL[t]} ゴール！（ゴールを開いたのは ${esc(nameOf(b.state.goalBy ?? ""))}）攻略終了</div>`
    : "";
  return `
    <div class="brs-board-title br-team-${t}">${TEAM_LABEL[t]} の盤面<small>操作中</small></div>
    <div class="br-board" style="grid-template-columns:repeat(${b.stage.cols},1fr)">${cells}<div class="br-layer">${drone}</div></div>
    ${banner}`;
}

/** 相手の盤面（見るだけ。タップしても何も起きない） */
function renderRivalBoard(): string {
  const t: TeamId = ui.team === "A" ? "B" : "A";
  const b = board(t);
  let cells = "";
  for (let row = 0; row < b.stage.rows; row++) {
    for (let col = 0; col < b.stage.cols; col++) {
      const k = `${row},${col}`;
      const o = b.state.opened[k];
      const kind = o ? "open" : tileAt(b.stage, k)!.kind;
      cells += `<span class="br-cell k-${kind}" style="background-image:${spriteFor(b, k)}"></span>`;
    }
  }
  const drone = `<div class="br-drone br-drone-${t}" style="${placeStyle(b, droneAt(t))};background-image:${SPRITES.drone[t]}" aria-hidden="true"></div>`;
  return `
    <div class="brs-board-title br-team-${t}">${TEAM_LABEL[t]} の盤面<small>見るだけ ・破壊 ${b.state.broken}個 ・合計 ${b.score.total}点</small></div>
    <div class="br-board brs-rival-board" style="grid-template-columns:repeat(${b.stage.cols},1fr)" aria-label="${TEAM_LABEL[t]} の盤面（見るだけ）">${cells}<div class="brs-layer">${drone}</div></div>
    ${b.state.goalAt ? `<div class="br-board-banner br-team-${t}">${TEAM_LABEL[t]} ゴール済み</div>` : ""}`;
}

function renderPanel(): string {
  const t = ui.team;
  const b = board(t);
  const r = rules();
  const at = droneAt(t);
  const bomb = checkStrategyBomb(b.state, r, ended(t), at);
  const who = esc(nameOf(ui.player[t]));
  let bombHtml: string;
  if (bomb.ok) {
    const parts = bomb.targets.map((h) => (tileAt(b.stage, h.key)!.kind === "hard" ? "鉄板" : "レンガ"));
    const count = (w: string) => parts.filter((p) => p === w).length;
    const what = [count("レンガ") ? `レンガ×${count("レンガ")}` : "", count("鉄板") ? `鉄板×${count("鉄板")}` : ""].filter(Boolean).join("・");
    const short = bomb.hits.length - bomb.targets.length;
    bombHtml = `<button class="br-btn br-bomb-btn br-team-${t}">
        <span class="br-bomb-icon" style="background-image:${SPRITES.bomb[t]}"></span>
        ${who} が爆弾を置く<small>${what} を壊す（−${bomb.cost}pt・残り枠 ${b.state.capLeft - bomb.cost}pt）${short ? ` ・${short}個は残る` : ""}</small>
      </button>`;
  } else {
    const extra = bomb.reason === "insufficient_points"
      ? `（あと ${bomb.shortfall}pt ≈ 約${minutesForPoints(bomb.shortfall, currentMultiplier(view.roster, t, r))}分の飛行）`
      : "";
    const msg = bomb.reason === "no_target"
      ? "ドローンの上下左右に壊せるブロックがありません。光っているブロックをタップしてドローンを動かそう"
      : bomb.reason === "game_over" && !b.state.goalAt
        ? failText("stage_over")
        : `${failText(bomb.reason!)}${extra}`;
    bombHtml = `<button class="br-btn br-bomb-btn" disabled>
        <span class="br-bomb-icon" style="background-image:${SPRITES.bomb[t]}"></span>爆弾を置けません<small>${msg}</small>
      </button>
      <button class="brc-open-inline brc-open">爆弾が置けない？ 動作チェック</button>`;
  }

  let info = `<p class="br-panel-empty">自陣の道をタップするとドローンが移動。光っているブロックをタップすると、その隣まで自動で移動します。</p>`;
  if (ui.selected) {
    const k = ui.selected;
    const tile = tileAt(b.stage, k)!;
    const o = b.state.opened[k];
    if (o) {
      info = `<div class="br-panel-title">${cellLabel(k)}：${TEAM_LABEL[o.team]} の開拓路</div>
        <p class="br-panel-text">${esc(nameOf(o.player_id))} が ${fmtDateJa(o.at)} ${fmtTimeJa(o.at)} に開拓。</p>`;
    } else {
      const isBlock = tile.kind === "brick" || tile.kind === "hard";
      const check = checkBreak(b.stage, r, { ...asRaceState(b.state, false), winner: null }, t, k);
      const note = !isBlock || check.ok || check.reason === "insufficient_points" ? ""
        : `<p class="br-panel-ng">まだ壊せません：${BREAK_FAIL_TEXT[check.reason!]}</p>`;
      info = `<div class="br-panel-title">${cellLabel(k)}：${tileName(tile)}${isBlock ? ` ・<span class="num">${check.cost}</span>pt` : ""}</div>${note}`;
    }
  }
  return bombHtml + info;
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

function ranking(run: StrategyRunView): { player: Player; total: number; stats: PlayerStats }[] {
  const ps = runPlayers(run);
  return view.roster
    .map((p) => {
      const stats = ps[p.id] ?? emptyStats();
      return { player: p, total: stats.earned + stats.picked, stats };
    })
    .sort((a, b) => b.total - a.total || b.stats.broken - a.stats.broken);
}

function renderRecords(): string {
  const c = cur();
  const tabs: [RecordsTab, string][] = [["team", "チーム"], ["people", "個人（通算）"], ["log", "このステージの記録"], ["past", "過去のステージ"]];
  const tabHtml = tabs.map(([id, label]) =>
    `<button class="br-tab${ui.tab === id ? " is-on" : ""}" data-tab="${id}" aria-pressed="${ui.tab === id}">${label}</button>`).join("");
  let body = "";
  if (ui.tab === "team") {
    const row = (label: string, f: (t: TeamId) => string) =>
      `<tr><th>${label}</th>${TEAM_IDS.map((t) => `<td>${f(t)}</td>`).join("")}</tr>`;
    const s = (t: TeamId) => c.boards[t].state;
    const sc = (t: TeamId) => c.boards[t].score;
    body = `<table class="br-table">
      <thead><tr><th></th>${TEAM_IDS.map((t) => `<th class="br-th-${t}">${TEAM_LABEL[t]}</th>`).join("")}</tr></thead>
      <tbody>
      ${row("保有ポイント", (t) => `${s(t).points}pt`)}
      ${row("飛行で獲得（このステージ）", (t) => `${s(t).earned}pt`)}
      ${row("ブロックから拾った", (t) => `${s(t).dropped}pt`)}
      ${row("使ったポイント", (t) => `${s(t).spent}pt`)}
      ${row("使用上限", (t) => `${s(t).cap}pt`)}
      ${row("残り使用可能", (t) => `${s(t).capLeft}pt`)}
      ${row("壊したブロック", (t) => `${s(t).broken} / ${s(t).breakable}個`)}
      ${row("ゴールまで（目安）", (t) => { const g = goalCost(t); return s(t).goalAt ? "ゴール済み" : g === null ? "届かない" : `${g}pt`; })}
      ${row("Speed Score", (t) => sc(t).speed !== null ? `${sc(t).speed}（確定）` : `${sc(t).speedIfNow}（見込み）`)}
      ${row("Destruction Score", (t) => `${sc(t).destruction}`)}
      ${row("総合得点", (t) => `<b>${sc(t).total}</b>`)}
      </tbody></table>
      <p class="br-note">Speed＝${rules().score.speedMax}点 ×（1 − ゴールまでの時間 ÷ ステージの期間）。Destruction＝${rules().score.destructionMax}点 × 壊した数 ÷ ${destructionTarget(rules(), s("A"))}個（上限あり）。攻略中の Speed は「今ゴールしたら」の見込みで、合計には入れていません。</p>`;
  } else if (ui.tab === "people") {
    const rows = view.roster.map((p) => {
      const s = view.lifetime[p.id];
      return `<tr class="br-tr-${p.team}"><th>${esc(p.name)}</th><td>${s.flights}回</td><td>${fmtHM(s.flightMinutes)}</td><td>${s.earned}pt</td><td>${s.picked}pt</td><td>${s.broken}個</td><td>${s.spent}pt</td></tr>`;
    }).join("");
    body = `<table class="br-table br-table-people">
      <thead><tr><th></th><th>飛行</th><th>時間</th><th>稼いだ</th><th>拾った</th><th>壊した</th><th>使った</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="br-note">個人の記録はステージが変わっても残ります。上限に達した後・ゴール後の飛行も「飛行」「時間」「稼いだ」に入ります。</p>`;
  } else if (ui.tab === "log") {
    const all = TEAM_IDS.flatMap((t) => c.boards[t].state.timeline).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 50);
    const items = all.map((e) => {
      const who = esc(nameOf(e.player_id));
      const when = `${fmtDateJa(e.at)} ${fmtTimeJa(e.at)}`;
      if (e.type === "earn") return `<li class="br-li-${e.team}"><span>${who} が ${e.minutes}分飛行${e.demo ? "（デモ）" : ""}</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "bomb") return `<li class="br-li-${e.team}"><span>${who} の爆弾でブロック${e.broken.length}個を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "drop") return `<li class="br-li-${e.team}"><span>${who} がブロックからポイントを拾った</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "break") return `<li class="br-li-${e.team}"><span>${who} が ${cellLabel(e.cell)}を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      return `<li class="br-li-${e.team} br-li-goal"><span>${TEAM_LABEL[e.team]} がゴールに到達（${who}）</span><b>GOAL</b><time>${when}</time></li>`;
    }).join("");
    body = items ? `<ul class="br-log">${items}</ul>` : `<p class="br-note">まだ記録がありません。飛行を記録してみてください。</p>`;
  } else {
    body = view.past.length
      ? `<ul class="br-log">${view.past.map((r) => {
          const o = r.outcome;
          const top = ranking(r)[0];
          return `
          <li${o.winner ? ` class="br-li-${o.winner}"` : ""}><span>ステージ ${r.index}${r.run.demo_time ? "（デモ）" : ""}</span>
          <b>${o.winner ? `${TEAM_LABEL[o.winner]} 勝利` : "引き分け"}</b>
          <time>A ${o.totals.A}点（${r.boards.A.score.speed ?? 0}+${r.boards.A.score.destruction}） − B ${o.totals.B}点（${r.boards.B.score.speed ?? 0}+${r.boards.B.score.destruction}） ・獲得1位：${top && top.total > 0 ? `${esc(top.player.name)}（${top.total}pt）` : "—"}</time></li>`;
        }).join("")}</ul>
        <p class="br-note">過去のステージは、そのステージを始めたときのルールで計算しています（設定を変えても結果は変わりません）。</p>`
      : `<p class="br-note">まだ終わったステージはありません。</p>`;
  }
  return `<div class="br-tabs" role="group" aria-label="記録">${tabHtml}</div><div class="br-records-body">${body}</div>`;
}

function renderAdmin(): string {
  const r = rules();
  const confirm = ui.confirm === "new"
    ? `<div class="br-confirm"><p>両チームに同じ初期盤面を配って、新しいステージを始めます（今の設定のルールで）。個人の記録と過去のステージの結果は残ります。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok" data-ok="new">始める</button></div>`
    : ui.confirm === "wipe"
      ? `<div class="br-confirm"><p>戦略版のデモデータ（飛行・破壊・個人の記録）をすべて消します。従来の Block Race と陣取りモードのデータは消えません。</p>
        <button class="br-btn br-cancel">やめる</button><button class="br-btn br-ok br-danger" data-ok="wipe">消す</button></div>`
      : "";
  const skips = r.demoSkipHours.length
    ? `<div class="br-row"><span class="br-label">時間を進める</span><div class="br-chips">
        ${r.demoSkipHours.map((h) => `<button class="br-btn brs-skip" data-skip="${h}">＋${h % 24 === 0 ? `${h / 24}日` : `${h}時間`}<small>デモ</small></button>`).join("")}
      </div></div>
      <p class="br-note">デモで進めた時間：合計 ${view.skippedHours}時間。時間を進めたステージは「デモ（時間操作あり）」として記録し、実際の成績と区別します。</p>`
    : "";
  return `
    ${skips}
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
  const data = store.load();
  view = buildStrategySession(data, store.peekNow(data));
  for (const t of TEAM_IDS) {
    if (!view.roster.some((p) => p.id === ui.player[t])) ui.player[t] = view.roster.find((p) => p.team === t)?.id ?? "";
  }
  root.dataset.active = ui.team;
  root.querySelector(".br-stage")!.textContent = `STAGE ${cur().index}`;
  root.querySelector(".brs-stage-wrap")!.innerHTML = renderStageBar();
  root.querySelector(".br-score")!.innerHTML = renderScore();
  root.querySelector(".br-control")!.innerHTML = renderControl();
  root.querySelector(".br-board-wrap")!.innerHTML = renderMainBoard();
  const rival = root.querySelector(".brs-rival-wrap") as HTMLElement;
  rival.innerHTML = renderRivalBoard();
  const boards = root.querySelector(".brs-boards") as HTMLElement;
  boards.dataset.active = ui.team;
  boards.classList.toggle("is-rival-open", ui.showRival);
  const toggle = root.querySelector(".brs-rival-toggle") as HTMLElement;
  toggle.textContent = ui.showRival ? "相手の盤面を閉じる" : `${TEAM_LABEL[ui.team === "A" ? "B" : "A"]} の盤面を見る`;
  root.querySelector(".br-panel")!.innerHTML = renderPanel();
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

function mainLayer(): HTMLElement | null {
  return root?.querySelector(".br-board-wrap .br-layer") ?? null;
}

function addOverlay(k: CellKey, className: string, html = "", ms = 0): HTMLElement | null {
  const layer = mainLayer();
  if (!layer) return null;
  const el = document.createElement("div");
  el.className = className;
  el.setAttribute("style", placeStyle(board(ui.team), k));
  el.innerHTML = html;
  layer.append(el);
  if (ms > 0) later(() => el.remove(), ms);
  return el;
}

function moveDrone(team: TeamId, path: CellKey[], then?: () => void): void {
  if (path.length === 0) {
    then?.();
    return;
  }
  const el = root?.querySelector(`.br-board-wrap .br-drone-${team}`) as HTMLElement | null;
  const step = reducedMotion() ? 0 : STEP_MS;
  busy = true;
  el?.classList.add("is-moving");
  path.forEach((k, i) => later(() => {
    if (el) el.setAttribute("style", `${placeStyle(board(team), k)};background-image:${SPRITES.drone[team]}`);
  }, step * i));
  later(() => {
    busy = false;
    safely("ドローンの位置", () => store.setDrone({ kind: "team", team }, path[path.length - 1]));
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
  const hadGoal = !!b.state.goalAt;
  const fuse = reducedMotion() ? 0 : FUSE_MS;

  busy = true;
  const bombEl = fuse > 0 ? addOverlay(at, "br-bomb", `<i class="br-spark" style="background-image:${SPRITES.spark}"></i>`) : null;
  if (bombEl) bombEl.style.backgroundImage = SPRITES.bomb[team];
  root?.querySelector(`.br-board-wrap .br-drone-${team}`)?.classList.add("is-lifting");

  later(() => {
    busy = false;
    if (!safely("爆弾", () => store.addBomb(ui.player[team], { kind: "team", team }, at))) {
      bombEl?.remove();
      render();
      return;
    }
    ui.selected = null;
    render();
    explode(at, flames, check.targets.map((h) => h.key), check.cost, team);
    const tl = board(team).state.timeline;
    const last = [...tl].reverse().find((e) => e.type === "bomb");
    const drops = last ? tl.flatMap((e) => (e.type === "drop" && e.id.startsWith(`${last.id}:`) ? [e] : [])) : [];
    drops.forEach((d, i) => later(() => {
      addOverlay(d.cell, "br-drop", `<span style="background-image:${SPRITES.coin}"></span><b>+${d.delta}</b>`, 1500);
    }, 380 + i * 120));
    if (drops.length) later(() => toast(`ブロックから ${drops.reduce((s, d) => s + d.delta, 0)}pt 出た！（使用上限は増えません）`), 450);
    if (!hadGoal && board(team).state.goalAt) later(() => showGoal(team), 1100);
  }, fuse);
}

function explode(at: CellKey, flames: CellKey[], broken: CellKey[], cost: number, team: TeamId): void {
  const brokenSet = new Set(broken);
  const tileKind = (k: CellKey) => tileAt(board(team).stage, k)!.kind;
  addOverlay(at, "br-flame is-center", `<span style="background-image:${SPRITES.blast}"></span>`, 700);
  flames.forEach((k, i) => {
    const [r0, c0] = parseKey(at);
    const [r, c] = parseKey(k);
    const dir = r < r0 ? "up" : r > r0 ? "down" : c < c0 ? "left" : "right";
    later(() => {
      addOverlay(k, `br-flame is-${dir}`, `<span style="background-image:${SPRITES.blast}"></span>`, 650);
      if (brokenSet.has(k)) {
        root?.querySelector(`.br-board-wrap .br-cell[data-key="${k}"]`)?.classList.add("just-opened");
        const debris = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]]
          .map(([dx, dy]) => `<i style="--dx:${dx};--dy:${dy}"></i>`).join("");
        addOverlay(k, `br-fx${tileKind(k) === "hard" ? " is-hard" : ""}`, debris, 800);
      }
    }, 40 + 30 * i);
  });
  addOverlay(at, `br-fx br-team-${team}`, `<span class="br-ring"></span><b>−${cost}</b>`, 950);
  const boardEl = root?.querySelector(".br-board-wrap .br-board") as HTMLElement | null;
  boardEl?.classList.remove("is-shaking");
  void boardEl?.offsetWidth;
  boardEl?.classList.add("is-shaking");
}

/** 1チームがゴールしたとき（そのチームの攻略終了。結果は両チームが終わってから） */
function showGoal(t: TeamId): void {
  if (cur().outcome.final) { showResult(); return; }
  const b = board(t);
  const el = root!.querySelector(".br-win") as HTMLElement;
  el.innerHTML = `
    <div class="br-win-card br-team-${t}" role="dialog" aria-label="ゴール">
      <div class="br-win-scene">
        <span class="br-win-flag" style="background-image:${SPRITES.goal}"></span>
        <span class="br-win-drone" style="background-image:${SPRITES.drone[t]}"></span>
      </div>
      <div class="br-win-title">${TEAM_LABEL[t]} GOAL!</div>
      <p class="br-win-who">ゴールを開いたのは <b>${esc(nameOf(b.state.goalBy ?? ""))}</b></p>
      <table class="br-table brs-result-table"><tbody>
        <tr><th>Speed（確定）</th><td>${b.score.speed}</td></tr>
        <tr><th>Destruction（${b.state.broken}個）</th><td>${b.score.destruction}</td></tr>
        <tr><th>合計</th><td><b>${b.score.total}</b></td></tr>
      </tbody></table>
      <p class="br-note">${TEAM_LABEL[t]} の盤面はここで確定（もう壊せません）。相手チームが終わるか、期間が終わったら勝敗が決まります。</p>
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
  const rows = ranking(c).map((r, i) => `<li class="br-rank-row br-tr-${r.player.team}">
      <span class="br-rank-no${i < 3 ? ` is-top${i + 1}` : ""}">${i + 1}</span>
      <span class="br-rank-name">${esc(r.player.name)}</span>
      <span class="br-rank-pt"><b class="num">${r.total}</b>pt<small>飛行 ${r.stats.earned} ・ 拾った ${r.stats.picked} ・ 壊した ${r.stats.broken}個</small></span>
    </li>`).join("");
  const line = (t: TeamId) => {
    const s = c.boards[t].score;
    const st = c.boards[t].state;
    return `<tr class="br-tr-${t}"><th>${TEAM_LABEL[t]}</th><td>${s.speed ?? 0}</td><td>${s.destruction}<small>（${st.broken}個）</small></td><td><b>${s.total}</b></td><td>${st.goalAt ? "ゴール" : "未到達"}</td></tr>`;
  };
  const el = root!.querySelector(".br-win") as HTMLElement;
  el.innerHTML = `
    <div class="br-win-card br-team-${tc}" role="dialog" aria-label="結果">
      <div class="br-win-title">${o.winner ? `${TEAM_LABEL[o.winner]} WIN!` : "DRAW"}</div>
      <p class="br-win-who">ステージ ${c.index} の結果${c.run.demo_time ? "（デモ・時間操作あり）" : ""}</p>
      <table class="br-table brs-result-table">
        <thead><tr><th></th><th>Speed</th><th>Destruction</th><th>合計</th><th></th></tr></thead>
        <tbody>${TEAM_IDS.map(line).join("")}</tbody>
      </table>
      <div class="br-win-sub">ポイント獲得ランキング（このステージ）</div>
      <ol class="br-rank">${rows}</ol>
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
  if (ended(team)) {
    ui.selected = k;
    render();
    return;
  }
  const at = droneAt(team);
  if (k === at) {
    placeBomb();
    return;
  }
  const path = walkPath(team, at, k);
  if (path) {
    ui.selected = null;
    moveDrone(team, path);
    return;
  }
  ui.selected = k;
  const b = board(team);
  const c = checkBreak(b.stage, rules(), asRaceState(b.state, false), team, k);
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

  if (el.matches(".br-back")) { location.hash = "#/home"; return; }
  if (el.matches(".br-howto")) { openIntro(root, () => {}, rules(), { pages: strategyIntroPages(rules()), seenKey: STRATEGY_INTRO_SEEN_KEY, label: "Block Race 戦略版の遊び方" }); return; }
  if (el.matches(".br-win-close")) { (root.querySelector(".br-win") as HTMLElement).hidden = true; return; }
  if (el.matches(".brs-rival-toggle")) { ui.showRival = !ui.showRival; render(); return; }
  if (el.matches(".brc-open")) { openCheckPanel(root, snapshot); return; }
  if (busy) {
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
  if (el.dataset.skip) {
    const h = Number(el.dataset.skip);
    if (!safely("時間送り", () => store.skipTime(h))) return;
    render();
    toast(`時間を ${h}時間 進めました（デモ）`);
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
    toast("新しいステージを始めました（両チームに同じ盤面）");
    return;
  }
  if (el.dataset.ok === "wipe") {
    store.wipe();
    resetIntroSeen(STRATEGY_INTRO_SEEN_KEY);
    ui.confirm = null;
    ui.selected = null;
    ui.resultShown = null;
    render();
    toast("戦略版のデモデータを消しました");
  }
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
  ui = {
    team: "A",
    player: {
      A: roster.find((p) => p.team === "A")?.id ?? "",
      B: roster.find((p) => p.team === "B")?.id ?? "",
    },
    selected: null,
    showRoute: true,
    showRival: false,
    tab: "team",
    confirm: null,
    resultShown: null,
  };

  root = document.createElement("div");
  root.className = "br-screen brs-screen";
  root.dataset.screen = "block-race-strategy";
  root.innerHTML = `
    <header class="br-header">
      <button class="br-back" aria-label="陣取りモードに戻る">‹ 陣取り</button>
      <div class="br-title">BLOCK RACE <span class="br-badge">戦略版</span></div>
      <span class="br-stage"></span>
    </header>
    <div class="br-lead">
      <p>各チームに同じ盤面。1ステージで使えるポイントには上限があり、ゴールの速さ（Speed）と壊したブロック数（Destruction）の合計点で勝負。</p>
      <button class="br-howto" aria-label="遊び方を見る">？ 遊び方</button>
    </div>
    <div class="brs-stage-wrap"></div>
    <section class="br-score"></section>
    <section class="br-control br-card"></section>
    <button class="br-btn brs-rival-toggle"></button>
    <div class="brs-boards">
      <section class="br-board-wrap"></section>
      <section class="brs-rival-wrap"></section>
    </div>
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
      t.value = "";
      void importFiles(files);
    }
  });
  render();
  // 残り時間の表示を1分ごとに更新する（操作中は待つ）
  tickTimer = window.setInterval(() => { if (!busy) render(); }, 60000);

  showLoading(root, reducedMotion() ? 300 : LOADING_MS, () => {
    if (root && !introSeen(STRATEGY_INTRO_SEEN_KEY)) {
      openIntro(root, () => {}, rules(), { pages: strategyIntroPages(rules()), seenKey: STRATEGY_INTRO_SEEN_KEY, label: "Block Race 戦略版の遊び方" });
    }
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
