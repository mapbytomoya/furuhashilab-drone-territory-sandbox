// Block Race 画面（#/block-race）。個人提案の実験モード。
//
// 既存の陣取り（#/home）とは独立している。オンボーディング（チーム・名前の登録）がなくても開ける。
// 1台の端末で両チームを切り替えて操作し、対戦をシミュレーションする想定（ミーティングのデモ用）。
//
// 画面は「出来事を保存 → 全部を再生して描き直す」だけ。ルールはすべて src/block-race/engine.ts にあり、
// この画面ではポイントや可否を計算し直さない。
import type { RouterContext } from "../router";
import { BLOCK_RACE_CONFIG, TEAM_IDS } from "../../block-race/config";
import type { Player, TeamId } from "../../block-race/config";
import { BREAK_FAIL_TEXT, breakableCells, checkBreak } from "../../block-race/engine";
import type { RunView, SessionView } from "../../block-race/session";
import { buildSession, progressOf } from "../../block-race/session";
import { currentMultiplier, minutesForPoints } from "../../block-race/points";
import { RaceStore } from "../../block-race/store";
import { SPRITES } from "../../block-race/sprites";
import { parseKey, tileAt } from "../../block-race/stage";
import type { CellKey, Tile } from "../../block-race/stage";
import { parseFlightLog } from "../../flightlog";
import { fmtHM, fmtTimeJa, fmtDateJa } from "../format";
import "../../block-race/block-race.css";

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

const TEAM_LABEL: Record<TeamId, string> = { A: "Team A", B: "Team B" };
const TEAM_SIDE: Record<TeamId, string> = { A: "左上スタート", B: "右下スタート" };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function nameOf(id: string): string {
  return view.roster.find((p) => p.id === id)?.name ?? "（不明）";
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
        <div class="br-team-foot">破壊 <b class="num">${ts.broken}</b> ・累計 <b class="num">${ts.earned}</b>pt</div>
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
  const flights = cfg.demoFlightMinutes.map((m) => `
    <button class="br-btn br-fly" data-min="${m}">＋${m}分</button>`).join("");

  // 次に壊せるブロックの目安
  const bc = breakableCells(cur.stage, cfg, cur.state, ui.team);
  const pts = cur.state.teams[ui.team].points;
  let hint = "";
  if (cur.state.winner) {
    hint = `このステージは ${TEAM_LABEL[cur.state.winner]} の勝ちで決着しました。`;
  } else if (bc.some((b) => b.affordable)) {
    hint = `光っているブロックをタップすると壊せます（保有 ${pts}pt）。`;
  } else if (bc.length > 0) {
    const cheapest = Math.min(...bc.map((b) => checkBreak(cur.stage, cfg, cur.state, ui.team, b.key).cost));
    const short = cheapest - pts;
    hint = `次のブロックまで あと <b>${short}pt</b>（約${minutesForPoints(short, currentMultiplier(view.roster, ui.team, cfg))}分の飛行）。`;
  }

  return `
    <div class="br-seg-row" role="group" aria-label="操作するチーム">${teamTabs}</div>
    <div class="br-row"><span class="br-label">操作する人</span><div class="br-chips">${players}</div></div>
    <div class="br-row"><span class="br-label">飛行を記録</span>
      <div class="br-chips">${flights}
        <label class="br-btn br-file">ログファイル<input type="file" class="br-file-input" hidden></label>
      </div>
    </div>
    <p class="br-hint">${hint}</p>`;
}

function renderBoard(cur: RunView): string {
  const bc = new Map(breakableCells(cur.stage, cfg, cur.state, ui.team).map((b) => [b.key, b.affordable]));
  const route = ui.showRoute && !cur.state.winner ? new Set(cur.routes[ui.team].blocks) : new Set<string>();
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
      if (route.has(k)) cls.push("is-route");
      if (ui.selected === k) cls.push("is-selected");
      const cost = can !== undefined ? `<span class="br-cost">${checkBreak(cur.stage, cfg, cur.state, ui.team, k).cost}</span>` : "";
      const label = o ? `${r + 1}行${c + 1}列 ${TEAM_LABEL[o.team]} の開拓路` : `${r + 1}行${c + 1}列 ${tileName(t)}`;
      cells += `<button class="${cls.join(" ")}" data-key="${k}" style="background-image:${spriteFor(cur, k)}" aria-label="${label}">${cost}</button>`;
    }
  }
  const banner = cur.state.winner
    ? `<div class="br-board-banner br-team-${cur.state.winner}">${TEAM_LABEL[cur.state.winner]} がゴールに到達！</div>`
    : "";
  return `
    <div class="br-board" style="grid-template-columns:repeat(${cur.stage.cols},1fr)">${cells}</div>
    ${banner}`;
}

function renderPanel(cur: RunView): string {
  if (!ui.selected) {
    return `<p class="br-panel-empty">マスをタップすると、種類と破壊コストが出ます。光っているマスはもう一度タップで破壊。</p>`;
  }
  const k = ui.selected;
  const t = tileAt(cur.stage, k)!;
  const o = cur.state.opened[k];
  const [r, c] = parseKey(k);
  if (o) {
    return `<div class="br-panel-title">${r + 1}行${c + 1}列：${TEAM_LABEL[o.team]} の開拓路</div>
      <p class="br-panel-text">${esc(nameOf(o.player_id))} が ${fmtDateJa(o.at)} ${fmtTimeJa(o.at)} に開拓。破壊したブロックは復活しません。</p>`;
  }
  const check = checkBreak(cur.stage, cfg, cur.state, ui.team, k);
  const isBlock = t.kind === "brick" || t.kind === "hard";
  let action = "";
  if (isBlock) {
    if (check.ok) {
      action = `<button class="br-btn br-break br-team-${ui.team}">${esc(nameOf(ui.player[ui.team]))} が壊す（−${check.cost}pt）</button>`;
    } else {
      const extra = check.reason === "insufficient_points"
        ? `（あと ${check.shortfall}pt ≈ 約${minutesForPoints(check.shortfall, currentMultiplier(view.roster, ui.team, cfg))}分の飛行）`
        : "";
      action = `<p class="br-panel-ng">${TEAM_LABEL[ui.team]} はまだ壊せません：${BREAK_FAIL_TEXT[check.reason!]}${extra}</p>`;
    }
  }
  return `<div class="br-panel-title">${r + 1}行${c + 1}列：${tileName(t)}${isBlock ? ` ・<span class="num">${check.cost}</span>pt` : ""}</div>${action}`;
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
      ${row("累計獲得", (t) => `${cur.state.teams[t].earned}pt`)}
      ${row("使ったポイント", (t) => `${cur.state.teams[t].spent}pt`)}
      ${row("壊したブロック", (t) => `${cur.state.teams[t].broken}`)}
      ${row("ゴールまで最低", (t) => Number.isFinite(cur.routes[t].cost) ? `${cur.routes[t].cost}pt` : "—")}
      ${row("進捗", (t) => `${Math.round(progressOf(cur, t) * 100)}%`)}
      </tbody></table>`;
  } else if (ui.tab === "people") {
    const rows = view.roster.map((p) => {
      const s = view.lifetime[p.id];
      return `<tr class="br-tr-${p.team}"><th>${esc(p.name)}</th><td>${s.flights}回</td><td>${fmtHM(s.flightMinutes)}</td><td>${s.earned}pt</td><td>${s.broken}個</td><td>${s.spent}pt</td></tr>`;
    }).join("");
    body = `<table class="br-table br-table-people">
      <thead><tr><th></th><th>飛行</th><th>飛行時間</th><th>稼いだ</th><th>壊した</th><th>使った</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="br-note">個人の記録はステージをやり直しても残ります。「稼いだ」はチームへのポイントの貢献、「使った」はブロック破壊に使った分です。</p>`;
  } else if (ui.tab === "log") {
    const items = [...cur.state.timeline].reverse().slice(0, 40).map((e) => {
      const who = esc(nameOf(e.player_id));
      const when = `${fmtDateJa(e.at)} ${fmtTimeJa(e.at)}`;
      if (e.type === "earn") return `<li class="br-li-${e.team}"><span>${who} が ${e.minutes}分飛行${e.demo ? "（デモ）" : ""}</span><b class="plus">+${e.delta}pt</b><time>${when}</time></li>`;
      if (e.type === "break") {
        const [r, c] = parseKey(e.cell);
        return `<li class="br-li-${e.team}"><span>${who} が ${r + 1}行${c + 1}列の${e.tile === "hard" ? "鉄板" : "レンガ"}を破壊</span><b class="minus">${e.delta}pt</b><time>${when}</time></li>`;
      }
      return `<li class="br-li-${e.team} br-li-goal"><span>${TEAM_LABEL[e.team]} がゴールに到達（最後の一撃：${who}）</span><b>GOAL</b><time>${when}</time></li>`;
    }).join("");
    body = items ? `<ul class="br-log">${items}</ul>` : `<p class="br-note">まだ記録がありません。「＋15分」で飛行を記録してみてください。</p>`;
  } else {
    body = view.past.length
      ? `<ul class="br-log">${view.past.map((r) => `
          <li><span>ステージ ${r.index}（${esc(r.stage.name)}）</span>
          <b>${r.state.winner ? `${TEAM_LABEL[r.state.winner]} 勝利` : "決着なし"}</b>
          <time>破壊 A ${r.state.teams.A.broken} / B ${r.state.teams.B.broken}</time></li>`).join("")}</ul>`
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
    <label class="br-toggle"><input type="checkbox" class="br-route-toggle"${ui.showRoute ? " checked" : ""}> 最安ルートの目安を表示（点線）</label>
    <div class="br-admin-btns">
      <button class="br-btn br-new">新しいステージを始める</button>
      <button class="br-btn br-wipe">デモデータをすべて消す</button>
    </div>
    ${confirm}`;
}

function render(): void {
  if (!root) return;
  view = buildSession(store.load(), cfg);
  const cur = view.current;
  // 選んでいた人がいなくなった場合の保険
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
  toastTimer = window.setTimeout(() => el.classList.remove("is-on"), 2200);
}

// 爆弾の導火線が燃える時間（ミリ秒）。動きを減らす設定の端末では待たずにすぐ壊す。
const FUSE_MS = 560;
let bombing = false; // 爆弾を置いてから爆発するまでは、次の操作を受け付けない

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** マスの上に重ねる演出用の箱を作る（盤面の描き直しで消えないよう、盤面の外側の wrap に置く） */
function overlayAt(k: CellKey, className: string): HTMLElement | null {
  const cell = root?.querySelector(`.br-cell[data-key="${k}"]`) as HTMLElement | null;
  const wrap = root?.querySelector(".br-board-wrap") as HTMLElement | null;
  if (!cell || !wrap) return null;
  const el = document.createElement("div");
  el.className = className;
  el.style.left = `${cell.offsetLeft}px`;
  el.style.top = `${cell.offsetTop}px`;
  el.style.width = `${cell.offsetWidth}px`;
  el.style.height = `${cell.offsetHeight}px`;
  wrap.append(el);
  return el;
}

/** 爆弾を置く：上から落ちてきて、導火線の火花が点滅する */
function placeBomb(k: CellKey, team: TeamId): HTMLElement | null {
  const el = overlayAt(k, "br-bomb");
  if (!el) return null;
  el.style.backgroundImage = SPRITES.bomb[team];
  el.innerHTML = `<i class="br-spark" style="background-image:${SPRITES.spark}"></i>`;
  return el;
}

/** 爆発：火の玉が広がり、衝撃の輪と破片が飛び、盤面が揺れる。減ったポイントが浮かぶ */
function explode(k: CellKey, cost: number, team: TeamId, tile: Tile["kind"]): void {
  const cell = root?.querySelector(`.br-cell[data-key="${k}"]`) as HTMLElement | null;
  cell?.classList.add("just-opened");
  const fx = overlayAt(k, `br-fx br-team-${team}${tile === "hard" ? " is-hard" : ""}`);
  if (!fx) return;
  const dirs = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]];
  fx.innerHTML =
    `<span class="br-ring"></span>` +
    `<span class="br-blast" style="background-image:${SPRITES.blast}"></span>` +
    dirs.map(([dx, dy]) => `<i style="--dx:${dx};--dy:${dy}"></i>`).join("") +
    `<b>−${cost}</b>`;
  const board = root?.querySelector(".br-board") as HTMLElement | null;
  board?.classList.remove("is-shaking");
  void board?.offsetWidth; // 連続で壊したときも揺れをやり直す
  board?.classList.add("is-shaking");
  window.setTimeout(() => fx.remove(), 950);
}

function showWin(cur: RunView): void {
  const t = cur.state.winner!;
  const people = view.roster.filter((p) => p.team === t).map((p) => {
    const s = cur.state.players[p.id];
    return `<li><span>${esc(p.name)}</span><span>稼いだ ${s?.earned ?? 0}pt ・ 壊した ${s?.broken ?? 0}個</span></li>`;
  }).join("");
  const el = root!.querySelector(".br-win") as HTMLElement;
  el.innerHTML = `
    <div class="br-win-card br-team-${t}" role="dialog" aria-label="勝利">
      <div class="br-win-flag" style="background-image:${SPRITES.goal}"></div>
      <div class="br-win-title">${TEAM_LABEL[t]} GOAL!</div>
      <p>ゴールまでの道が開通しました。最後の一撃：${esc(nameOf(cur.state.winningPlayer ?? ""))}</p>
      <ul class="br-win-list">${people}</ul>
      <p class="br-note">開拓した道と個人の記録は残ります。</p>
      <div class="br-admin-btns">
        <button class="br-btn br-win-close">盤面を見る</button>
        <button class="br-btn br-ok" data-ok="new">次のステージへ</button>
      </div>
    </div>`;
  el.hidden = false;
}

// ---------------------------------------------------------------------------
// 操作

function tryBreak(k: CellKey): void {
  if (bombing) return;
  const cur = view.current;
  const check = checkBreak(cur.stage, cfg, cur.state, ui.team, k);
  if (!check.ok) {
    toast(BREAK_FAIL_TEXT[check.reason!]);
    return;
  }
  const team = ui.team;
  const player = ui.player[team];
  const tile = tileAt(cur.stage, k)!.kind;
  const wasWinner = cur.state.winner;
  const fuse = reducedMotion() ? 0 : FUSE_MS;

  // 爆弾を置いて、導火線が燃え尽きたら壊す（保存と描き直しは爆発の瞬間に行う）
  bombing = true;
  const bombEl = fuse > 0 ? placeBomb(k, team) : null;
  window.setTimeout(() => {
    bombEl?.remove();
    bombing = false;
    if (!root) return; // 待っている間に画面を離れた
    store.addBreak(player, team, k);
    ui.selected = null;
    render();
    explode(k, check.cost, team, tile);
    if (!wasWinner && view.current.state.winner) window.setTimeout(() => showWin(view.current), 750);
  }, fuse);
}

async function importFile(file: File): Promise<void> {
  try {
    const rec = await parseFlightLog(file);
    const res = store.addFlightRecord(ui.player[ui.team], rec);
    if (!res.ok) {
      toast(res.reason === "duplicate" ? "このログはもう登録されています" : res.reason === "overlap" ? "同じ人の別のログと時間が重なっています" : "登録できませんでした");
      return;
    }
    render();
    toast(`${nameOf(ui.player[ui.team])} の ${Math.floor(rec.duration_sec / 60)}分の飛行を登録しました`);
  } catch (e) {
    toast(`読み取れませんでした：${e instanceof Error ? e.message : String(e)}`);
  }
}

function onClick(ev: Event): void {
  const target = ev.target as HTMLElement;
  const el = target.closest("button, [data-ok]") as HTMLElement | null;
  if (!el || !root) return;

  if (el.matches(".br-back")) { location.hash = "#/home"; return; }
  if (el.dataset.team) { ui.team = el.dataset.team as TeamId; ui.selected = null; render(); return; }
  if (el.dataset.player) { ui.player[ui.team] = el.dataset.player; render(); return; }
  if (el.dataset.min) {
    const m = Number(el.dataset.min);
    store.addDemoFlight(ui.player[ui.team], m);
    render();
    toast(`${nameOf(ui.player[ui.team])} が ${m}分飛行（デモ）`);
    return;
  }
  if (el.dataset.key) {
    const k = el.dataset.key;
    // 選択中の「壊せる」マスをもう一度タップしたら壊す（スマホで素早く操作できるように）
    if (ui.selected === k && el.classList.contains("is-breakable")) { tryBreak(k); return; }
    ui.selected = k;
    render();
    return;
  }
  if (el.matches(".br-break") && ui.selected) { tryBreak(ui.selected); return; }
  if (el.dataset.tab) { ui.tab = el.dataset.tab as RecordsTab; render(); return; }
  if (el.matches(".br-new")) { ui.confirm = "new"; render(); return; }
  if (el.matches(".br-wipe")) { ui.confirm = "wipe"; render(); return; }
  if (el.matches(".br-cancel")) { ui.confirm = null; render(); return; }
  if (el.matches(".br-win-close")) { (root.querySelector(".br-win") as HTMLElement).hidden = true; return; }
  if (el.dataset.ok === "new") {
    store.startNewRun();
    ui.confirm = null;
    ui.selected = null;
    (root.querySelector(".br-win") as HTMLElement).hidden = true;
    render();
    toast("新しいステージを始めました");
    return;
  }
  if (el.dataset.ok === "wipe") {
    store.wipe();
    ui.confirm = null;
    ui.selected = null;
    render();
    toast("デモデータを消しました");
  }
}

export function mount(parent: HTMLElement, _ctx: RouterContext): void {
  store = new RaceStore();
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
      <button class="br-back" aria-label="陣取りモードに戻る">‹ 陣取り</button>
      <div class="br-title">BLOCK RACE <span class="br-badge">実験版</span></div>
      <span class="br-stage"></span>
    </header>
    <p class="br-lead">飛んで稼いだポイントでブロックを壊し、先に中央の旗まで道を開いたチームの勝ち。</p>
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
    if (t.matches(".br-file-input") && t.files?.[0]) void importFile(t.files[0]);
  });
  render();
}

export function unmount(): void {
  window.clearTimeout(toastTimer);
  bombing = false;
  root?.remove();
  root = null;
}
