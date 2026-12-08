// Block Race の「動作チェック」。
//
// 「爆弾が置けない」などのとき、原因が
//   - 端末・ブラウザの側（安全な接続でない・端末内保存が使えない・古いブラウザ など）なのか
//   - ゲームの状態（ポイント不足・ドローンの位置・ステージ終了 など）なのか
// を1画面で見られるようにする。引っかかった項目は色（NG＝赤・注意＝黄）と件数で目立たせる。
// 通信は使わない。報告したいときは下の文章をコピーして送ってもらう。
import { recentIssues } from "../../block-race/diagnostics";
import type { Issue } from "../../block-race/diagnostics";
import { storageWorks, usingMemoryStorage } from "../../block-race/env";
import "./block-race-check.css";

export type CheckLevel = "ok" | "warn" | "ng" | "info";

export type CheckItem = { group: "端末" | "ゲーム" | "記録"; label: string; level: CheckLevel; detail: string };

/** 画面から渡す「いまのゲームの状態」 */
export type GameSnapshot = {
  mode: string;             // "従来版" / "戦略版"
  team: string;             // "Team A"
  player: string;
  points: number;           // 保有ポイント
  spendable?: number;       // 戦略版：いま使える（保有と残り枠の小さい方）
  capLeft?: number;         // 戦略版：残り使用枠
  drone: string;            // ドローンのマス（"1行2列"）
  bombOk: boolean;
  bombReason: string | null; // 置けない理由（文章）
  bombReasonCode: string | null;
  breakable: number;        // 光っている（壊せる候補の）ブロック数
  affordable: number;       // そのうち今のポイントで壊せる数
  ended: boolean;           // ステージ（盤面）が終わっているか
  busy: boolean;            // 移動中・爆発待ち
  storageKey: string;
};

function storageFor(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** iPhone / Android / PC と、だいたいの OS の版 */
export function deviceSummary(ua = typeof navigator !== "undefined" ? navigator.userAgent : ""): string {
  const ios = ua.match(/OS (\d+)[_.](\d+)/);
  if (/iPhone|iPad|iPod/.test(ua) && ios) return `iOS ${ios[1]}.${ios[2]}${/CriOS/.test(ua) ? "（Chrome）" : /Line\//.test(ua) ? "（LINE のアプリ内ブラウザ）" : ""}`;
  const android = ua.match(/Android (\d+(\.\d+)?)/);
  if (android) return `Android ${android[1]}`;
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return ua.slice(0, 60) || "不明";
}

/** 端末・ブラウザの確認（ゲームの状態に関係ないもの） */
export function environmentChecks(storageKey: string): CheckItem[] {
  const out: CheckItem[] = [];
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  out.push({
    group: "端末", label: "通信（電波）",
    level: "info",
    detail: online
      ? "オンライン。このゲームは開いた後は通信を使わないので、電波が弱くても遊べます"
      : "オフライン。開いた後は通信なしで遊べます（読み込み直すと開けないことがあります）",
  });

  const secure = typeof window === "undefined" || window.isSecureContext !== false;
  out.push({
    group: "端末", label: "安全な接続（https）",
    level: secure ? "ok" : "ng",
    detail: secure
      ? "https（または localhost）で開いています"
      : "http で開いています。飛行ログファイルの読み込みができません。https の URL で開き直してください",
  });

  const c = (globalThis as { crypto?: Crypto }).crypto;
  const uuid = !!c && typeof c.randomUUID === "function";
  out.push({
    group: "端末", label: "記録の ID の作成",
    level: uuid ? "ok" : "warn",
    detail: uuid
      ? "標準の方法で作れます"
      : "この端末では標準の方法（crypto.randomUUID）が使えないため、代わりの方法で作っています（以前はここで爆弾が置けなくなっていた）",
  });

  const ls = storageFor();
  const lsOk = storageWorks(ls) && !usingMemoryStorage();
  out.push({
    group: "端末", label: "端末内保存",
    level: lsOk ? "ok" : "ng",
    detail: lsOk
      ? "使えます（記録はこの端末のブラウザに残ります）"
      : "使えません（プライベートブラウズ・アプリ内ブラウザ・Cookie のブロック・容量不足など）。記録はこの画面を開いている間だけ残ります。Safari／Chrome の通常のタブで開いてください",
  });

  if (lsOk) {
    const raw = ls!.getItem(storageKey);
    let level: CheckLevel = "ok";
    let detail = raw ? `読み込めます（約 ${Math.ceil(raw.length / 1024)}KB）` : "まだありません（最初の記録で作られます）";
    if (raw) {
      try {
        JSON.parse(raw);
        if (raw.length > 3_000_000) { level = "warn"; detail += "。容量が大きいので、保存に失敗することがあります"; }
      } catch {
        level = "ng";
        detail = "壊れています。「デモデータをすべて消す」で作り直してください";
      }
    }
    out.push({ group: "端末", label: "保存データ", level, detail });
  }

  const modern =
    "findLast" in Array.prototype &&
    typeof structuredClone === "function" &&
    (typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("color", "color-mix(in srgb, red, blue)"));
  out.push({
    group: "端末", label: "ブラウザの新しさ",
    level: modern ? "ok" : "warn",
    detail: `${deviceSummary()}。` + (modern
      ? "対応しています"
      : "古いブラウザです。表示が崩れたり、一部が動かないことがあります（iOS 16.4 以降・最新の Chrome を推奨）"),
  });
  return out;
}

/** ゲームの状態の確認（爆弾が置けない理由を中心に） */
export function gameChecks(g: GameSnapshot): CheckItem[] {
  const out: CheckItem[] = [];
  out.push({
    group: "ゲーム", label: "操作しているチーム・人",
    level: "info",
    detail: `${g.mode} ・${g.team} ・${g.player}。ドローンは ${g.drone}`,
  });
  out.push({
    group: "ゲーム", label: "ステージ",
    level: g.ended ? "ng" : "ok",
    detail: g.ended ? "この盤面は終わっています（ゴール済み・決着・期間終了）。爆弾は置けません" : "攻略中です",
  });
  const usable = g.spendable ?? g.points;
  out.push({
    group: "ゲーム", label: "ポイント",
    level: usable > 0 ? "ok" : "ng",
    detail: g.spendable !== undefined
      ? `保有 ${g.points}pt ・残り使用枠 ${g.capLeft}pt ・いま使える ${g.spendable}pt` + (usable > 0 ? "" : "。飛行を記録するか、使用枠を確認してください")
      : `保有 ${g.points}pt` + (usable > 0 ? "" : "。まず飛行を記録してください（ポイントが無いと爆弾は置けません）"),
  });
  out.push({
    group: "ゲーム", label: "壊せるブロック",
    level: g.ended ? "info" : g.affordable > 0 ? "ok" : g.breakable > 0 ? "warn" : "ng",
    detail: g.ended ? "—" : g.breakable === 0
      ? "自陣の道に隣り合うブロックがありません"
      : `光っている候補 ${g.breakable}個（今のポイントで壊せるのは ${g.affordable}個）`,
  });
  out.push({
    group: "ゲーム", label: "操作のロック",
    level: g.busy ? "warn" : "ok",
    detail: g.busy ? "ドローンの移動中・爆発待ちです。終わるまで次の操作は受け付けません（1〜2秒）" : "操作できます",
  });
  const tip: Record<string, string> = {
    no_target: "ドローンの上下左右にブロックがありません。光っているブロックをタップしてドローンを隣へ動かしてから置いてください",
    insufficient_points: "ポイントが足りません。飛行を記録してください",
    not_in_region: "ドローンが自陣の道の上にいません",
    game_over: "この盤面は終わっています",
    stage_over: "ステージの期間が終わりました",
    cap_reached: "このステージの使用上限に達しました",
  };
  out.push({
    group: "ゲーム", label: "いま爆弾を置けるか",
    level: g.bombOk ? "ok" : "ng",
    detail: g.bombOk
      ? g.mode === "戦略版"
        ? "置けます（光っているブロックをタップ → 出てくる確認で「置く」）"
        : "置けます（「爆弾を置く」ボタン、またはドローンのいるマスをタップ）"
      : `置けません：${g.bombReason ?? "不明"}。${g.bombReasonCode ? tip[g.bombReasonCode] ?? "" : ""}`,
  });
  return out;
}

function issueItems(list: Issue[]): CheckItem[] {
  if (list.length === 0) {
    return [{ group: "記録", label: "この画面で起きた問題", level: "ok", detail: "ありません" }];
  }
  const kindLabel: Record<Issue["kind"], string> = { bomb: "爆弾", storage: "保存", error: "エラー", id: "ID", import: "ログ読み込み" };
  return list.slice(-10).reverse().map((i) => ({
    group: "記録" as const,
    label: `${new Date(i.at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} ${kindLabel[i.kind]}`,
    level: i.kind === "bomb" ? "warn" as const : "ng" as const,
    detail: i.message,
  }));
}

export function runChecks(g: GameSnapshot): CheckItem[] {
  return [...environmentChecks(g.storageKey), ...gameChecks(g), ...issueItems(recentIssues())];
}

const ICON: Record<CheckLevel, string> = { ok: "OK", warn: "注意", ng: "NG", info: "情報" };

/** 報告用の文章（コピーして送ってもらう） */
export function reportText(items: CheckItem[]): string {
  const now = new Date().toLocaleString("ja-JP");
  return [`Block Race 動作チェック（${now}）`, ...items.map((i) => `[${ICON[i.level]}] ${i.group}／${i.label}：${i.detail}`)].join("\n");
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 動作チェックの画面を開く。refresh を押すと snapshot() を取り直して描き直す */
export function openCheckPanel(parent: HTMLElement, snapshot: () => GameSnapshot): HTMLElement {
  const el = document.createElement("div");
  el.className = "brc-overlay";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "動作チェック");
  parent.append(el);

  const draw = () => {
    const items = runChecks(snapshot());
    const ng = items.filter((i) => i.level === "ng").length;
    const warn = items.filter((i) => i.level === "warn").length;
    const groups = (["端末", "ゲーム", "記録"] as const).map((g) => {
      const rows = items.filter((i) => i.group === g).map((i) => `
        <li class="brc-row is-${i.level}">
          <span class="brc-badge">${ICON[i.level]}</span>
          <span class="brc-label">${esc(i.label)}</span>
          <span class="brc-detail">${esc(i.detail)}</span>
        </li>`).join("");
      return `<h3 class="brc-h">${g === "端末" ? "端末・ブラウザ" : g === "ゲーム" ? "ゲームの状態" : "この画面で引っかかったこと"}</h3><ul class="brc-list">${rows}</ul>`;
    }).join("");
    el.innerHTML = `
      <div class="brc-card">
        <div class="brc-head">
          <b>動作チェック</b>
          <button class="brc-close" aria-label="閉じる">閉じる</button>
        </div>
        <div class="brc-summary ${ng ? "is-ng" : warn ? "is-warn" : "is-ok"}">
          ${ng || warn ? `引っかかった項目：<b>${ng + warn}件</b>（NG ${ng}・注意 ${warn}）` : "問題は見つかりませんでした"}
        </div>
        ${groups}
        <details class="brc-report"><summary>報告用の文章（コピーして送れます）</summary>
          <textarea readonly rows="8">${esc(reportText(items))}</textarea>
        </details>
        <div class="brc-foot"><button class="br-btn brc-refresh">もう一度チェック</button></div>
      </div>`;
  };
  el.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (ev.target === el || b?.matches(".brc-close")) el.remove();
    else if (b?.matches(".brc-refresh")) draw();
  });
  draw();
  return el;
}
