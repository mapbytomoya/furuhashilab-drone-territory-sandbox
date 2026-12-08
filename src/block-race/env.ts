// Block Race の「端末まわり」の部品：IDの作り方と、端末内保存（localStorage）の安全な使い方。
//
// 先輩の端末で「爆弾が置けない」ことがあった件の対策：
// - crypto.randomUUID は https（安全な接続）でしか使えず、iOS 15.4 より前の Safari にもない。
//   これが無いと爆弾・飛行の記録を作るところで止まっていた → 無いときは別の方法で ID を作る
// - localStorage が使えない・満杯のとき（プライベートブラウズ・アプリ内ブラウザ・容量不足など）に
//   保存で止まっていた → 端末内保存が使えなければメモリに置いて遊べるようにし、その事実を記録する
import { recordIssue } from "./diagnostics";

/**
 * Block Race だけの公開版（個人の fork の GitHub Pages）としてビルドしたか。
 * 公開スクリプト（scripts/publish-block-race-demo.sh）が VITE_BLOCK_RACE_DEMO=1 を付けてビルドする。
 * 通常の開発・Vercel のビルドでは付かないので、陣取りの動きは変わらない。
 */
export function isPagesDemo(): boolean {
  return import.meta.env.VITE_BLOCK_RACE_DEMO === "1";
}

/** ランダムな ID。crypto.randomUUID が無い環境でも動く */
export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") {
    try {
      return c.randomUUID();
    } catch {
      /* 安全な接続でないと例外になるブラウザがある → 下へ */
    }
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID v4 の形にする
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** メモリだけに置く Storage（端末内保存が使えないときの代わり。画面を閉じると消える） */
export class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null; }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null; }
  removeItem(k: string): void { this.map.delete(k); }
  setItem(k: string, v: string): void { this.map.set(k, String(v)); }
}

const PROBE_KEY = "drone-territory-block-race-probe";

/** 端末内保存に書いて読めるか */
export function storageWorks(s: Storage | undefined): boolean {
  if (!s) return false;
  try {
    s.setItem(PROBE_KEY, "1");
    const ok = s.getItem(PROBE_KEY) === "1";
    s.removeItem(PROBE_KEY);
    return ok;
  } catch {
    return false;
  }
}

let fallback: MemoryStorage | null = null;

/**
 * 使える保存先を返す。localStorage が使えなければメモリ（同じページを開いている間だけ有効）。
 * 一度メモリになったら、そのページではメモリを使い続ける（途中で混ざらないように）。
 */
export function safeStorage(): Storage {
  if (fallback) return fallback;
  let ls: Storage | undefined;
  try {
    ls = globalThis.localStorage;
  } catch {
    ls = undefined; // Safari で Cookie を全部ブロックしていると、触るだけで例外になる
  }
  if (storageWorks(ls)) return ls!;
  fallback = new MemoryStorage();
  recordIssue("storage", "端末内保存（localStorage）が使えないため、記録はこの画面を開いている間だけ残ります");
  return fallback;
}

/** 保存先がメモリに切り替わっているか（動作チェック用） */
export function usingMemoryStorage(): boolean {
  return fallback !== null;
}

/** テスト用：切り替えを元に戻す */
export function resetStorageFallback(): void {
  fallback = null;
}
