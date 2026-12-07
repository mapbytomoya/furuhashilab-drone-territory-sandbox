// @vitest-environment happy-dom
// 「爆弾が置けない」件の再現と、動作チェックの表示
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearIssues, recentIssues } from "../src/block-race/diagnostics";
import { MemoryStorage, newId, resetStorageFallback, safeStorage, usingMemoryStorage } from "../src/block-race/env";
import { STORAGE_KEY } from "../src/block-race/store";
import { deviceSummary, environmentChecks, gameChecks } from "../src/ui/screens/block-race-check";
import type { GameSnapshot } from "../src/ui/screens/block-race-check";
import * as blockRace from "../src/ui/screens/block-race";
import * as strategy from "../src/ui/screens/block-race-strategy";

const ctx = { navigate: () => {}, back: () => {} };
const q = (s: string) => document.querySelector(s) as HTMLElement | null;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("drone-territory-block-race-intro-v1", "1"); // 遊び方を出さない
  localStorage.setItem("drone-territory-block-race-strategy-intro-v1", "1");
  document.body.innerHTML = "";
  clearIssues();
  resetStorageFallback();
  vi.useFakeTimers();
});
afterEach(() => {
  blockRace.unmount();
  strategy.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetStorageFallback();
});

/** 飛行を記録 → (0,2) のレンガをタップ → 隣へ移動 → 爆弾 */
function bombOnce(): void {
  q('[data-min="15"]')!.click();
  q('.br-board-wrap .br-cell[data-key="0,2"]')!.click();
  vi.advanceTimersByTime(2000);
  q(".br-bomb-btn:not([disabled])")!.click();
  vi.advanceTimersByTime(2000);
}

describe("ID の作成（以前はここで止まっていた）", () => {
  it("crypto.randomUUID が無くても UUID の形の ID を作れる", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = i * 7; return a; } });
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    vi.stubGlobal("crypto", undefined);
    expect(newId()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("古い iPhone・http で開いたとき（randomUUID 無し）でも、爆弾を置ける", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(9) });
    blockRace.mount(document.body, ctx);
    bombOnce();
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(data.breaks).toHaveLength(1);
    expect(data.breaks[0].kind).toBe("bomb");
  });
});

describe("端末内保存が使えないとき", () => {
  it("localStorage に触ると例外になる端末では、メモリに切り替えて遊べる", () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("SecurityError"); } });
    try {
      expect(safeStorage()).toBeInstanceOf(MemoryStorage);
      expect(usingMemoryStorage()).toBe(true);
      expect(recentIssues().some((i) => i.kind === "storage")).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "localStorage", real);
    }
  });

  it("爆弾の保存に失敗しても画面は止まらず、知らせて記録する", () => {
    // localStorage が使えない端末 → メモリ保存で起動し、そのメモリ保存も途中で失敗させる
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("SecurityError"); } });
    try {
      blockRace.mount(document.body, ctx);
      q('[data-min="15"]')!.click();
      q('.br-board-wrap .br-cell[data-key="0,2"]')!.click();
      vi.advanceTimersByTime(2000);
      vi.spyOn(MemoryStorage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
      q(".br-bomb-btn:not([disabled])")!.click();
      vi.advanceTimersByTime(2000);
      expect(q(".br-bomb")).toBeNull(); // 置いた爆弾は片づける
      expect(q(".br-toast")!.textContent).toContain("爆弾を保存できませんでした");
      expect(recentIssues().some((i) => i.kind === "storage" && i.message.includes("QuotaExceededError"))).toBe(true);
      // ボタンは押せるまま（操作のロックが残らない）
      expect(q(".br-bomb-btn:not([disabled])")).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
      blockRace.unmount();
      Object.defineProperty(globalThis, "localStorage", real);
    }
  });
});

describe("黙って無視しない", () => {
  it("ドローンの移動中にタップすると「待って」と知らせる", () => {
    blockRace.mount(document.body, ctx);
    q('[data-min="15"]')!.click();
    q('.br-board-wrap .br-cell[data-key="0,2"]')!.click(); // 移動が始まる
    q('.br-board-wrap .br-cell[data-key="0,1"]')!.click(); // 移動中にもう一度タップ
    expect(q(".br-toast")!.textContent).toContain("移動中");
  });

  it("置けなかった理由は記録に残る", () => {
    blockRace.mount(document.body, ctx);
    // ポイントなし・ドローンは基地。ドローンのマスをタップ（＝爆弾）
    q('.br-board-wrap .br-cell[data-key="0,0"]')!.click();
    expect(recentIssues().some((i) => i.kind === "bomb")).toBe(true);
  });
});

describe("動作チェックの表示", () => {
  const base: GameSnapshot = {
    mode: "従来版", team: "Team A", player: "A1", points: 0, drone: "1行1列",
    bombOk: false, bombReason: "爆風の届く範囲に壊せるブロックがありません", bombReasonCode: "no_target",
    breakable: 2, affordable: 0, ended: false, busy: false, storageKey: STORAGE_KEY,
  };

  it("ポイントが無い・ドローンが離れているとき、NG と直し方を出す", () => {
    const items = gameChecks(base);
    const pt = items.find((i) => i.label === "ポイント")!;
    expect(pt.level).toBe("ng");
    expect(pt.detail).toContain("飛行を記録");
    const bomb = items.find((i) => i.label === "いま爆弾を置けるか")!;
    expect(bomb.level).toBe("ng");
    expect(bomb.detail).toContain("ドローンを隣へ動かして");
  });

  it("http で開いていると「安全な接続」が NG。電波は情報として出す", () => {
    vi.stubGlobal("isSecureContext", false);
    const items = environmentChecks(STORAGE_KEY);
    expect(items.find((i) => i.label === "安全な接続（https）")!.level).toBe("ng");
    expect(items.find((i) => i.label === "通信（電波）")!.level).toBe("info");
  });

  it("端末の種類を読み取る", () => {
    expect(deviceSummary("Mozilla/5.0 (iPhone; CPU iPhone OS 15_2 like Mac OS X) AppleWebKit")).toBe("iOS 15.2");
    expect(deviceSummary("Mozilla/5.0 (Linux; Android 13; Pixel 7)")).toBe("Android 13");
  });

  it("画面から開くと、引っかかった件数と項目が色分けで出る（従来版・戦略版）", () => {
    for (const s of [blockRace, strategy]) {
      document.body.innerHTML = "";
      s.mount(document.body, ctx);
      vi.advanceTimersByTime(3000);
      q(".brc-open")!.click();
      const panel = q(".brc-overlay")!;
      expect(panel.textContent).toContain("引っかかった項目");
      expect(panel.querySelectorAll(".brc-row.is-ng").length).toBeGreaterThan(0); // ポイントなし
      expect(panel.querySelector("textarea")!.value).toContain("Block Race 動作チェック");
      q(".brc-close")!.click();
      expect(q(".brc-overlay")).toBeNull();
      s.unmount();
    }
  });

  it("爆弾を置ける状態なら「いま爆弾を置けるか」は OK", () => {
    blockRace.mount(document.body, ctx);
    q('[data-min="15"]')!.click();
    q('.br-board-wrap .br-cell[data-key="0,2"]')!.click();
    vi.advanceTimersByTime(2000);
    q(".brc-open")!.click();
    const row = [...document.querySelectorAll(".brc-row")].find((r) => r.textContent!.includes("いま爆弾を置けるか"))!;
    expect(row.classList.contains("is-ok")).toBe(true);
  });
});
