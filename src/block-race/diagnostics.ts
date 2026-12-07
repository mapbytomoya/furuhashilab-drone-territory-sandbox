// Block Race の「引っかかったこと」の記録（動作チェックの画面で見せる）。
//
// 爆弾が置けなかった理由・保存の失敗・画面のエラーを、この端末のメモリに直近 30 件だけ残す。
// 外部には送らない（通信を使わない）。報告したいときは、動作チェックの画面の文章をコピーして送ってもらう。
export type IssueKind = "bomb" | "storage" | "error" | "id" | "import";

export type Issue = { at: string; kind: IssueKind; message: string };

const MAX = 30;
const issues: Issue[] = [];

export function recordIssue(kind: IssueKind, message: string): void {
  issues.push({ at: new Date().toISOString(), kind, message });
  if (issues.length > MAX) issues.splice(0, issues.length - MAX);
}

export function recentIssues(): Issue[] {
  return [...issues];
}

export function clearIssues(): void {
  issues.length = 0;
}

let listening = 0;
const onError = (e: ErrorEvent) => recordIssue("error", e.message || "不明なエラー");
const onRejection = (e: PromiseRejectionEvent) => {
  const r = e.reason as unknown;
  recordIssue("error", r instanceof Error ? r.message : String(r));
};

/** 画面を開いている間、ページのエラーを記録する（開いた数だけ呼び、閉じたら stopCapture） */
export function startCapture(): void {
  if (listening++ === 0 && typeof window !== "undefined") {
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
  }
}

export function stopCapture(): void {
  if (listening > 0 && --listening === 0 && typeof window !== "undefined") {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  }
}
