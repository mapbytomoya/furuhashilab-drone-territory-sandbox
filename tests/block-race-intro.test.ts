// @vitest-environment happy-dom
// Block Race のローディングと遊び方（ルール説明）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCK_RACE_CONFIG } from "../src/block-race/config";
import { RaceStore } from "../src/block-race/store";
import * as blockRace from "../src/ui/screens/block-race";
import { INTRO_SEEN_KEY, introPages, introSeen, markIntroSeen } from "../src/ui/screens/block-race-intro";

const ctx = { navigate: () => {}, back: () => {} };
const q = (s: string) => document.querySelector(s) as HTMLElement | null;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  vi.useFakeTimers();
});
afterEach(() => {
  blockRace.unmount();
  vi.useRealTimers();
});

describe("ローディング", () => {
  it("開くと出て、時間がたつと消える", () => {
    blockRace.mount(document.body, ctx);
    expect(q(".bri-loading")).not.toBeNull();
    vi.advanceTimersByTime(3000);
    expect(q(".bri-loading")).toBeNull();
  });

  it("タップで飛ばせる", () => {
    markIntroSeen();
    blockRace.mount(document.body, ctx);
    q(".bri-loading")!.click();
    expect(q(".bri-loading")!.classList.contains("is-done")).toBe(true);
    vi.advanceTimersByTime(400);
    expect(q(".bri-loading")).toBeNull();
  });
});

describe("遊び方", () => {
  it("初めてのときはローディングのあとに自動で出る。最後まで進めて「はじめる」で閉じる", () => {
    blockRace.mount(document.body, ctx);
    expect(q(".bri-intro")).toBeNull(); // ローディング中はまだ
    vi.advanceTimersByTime(3000);
    expect(q(".bri-intro")).not.toBeNull();
    expect(q(".bri-prev")!.hasAttribute("disabled")).toBe(true);

    const pages = introPages().length;
    for (let i = 1; i < pages; i++) q(".bri-next")!.click();
    expect(q(".bri-step")!.textContent).toContain(`${pages} / ${pages}`);
    expect(q(".bri-next")!.textContent).toBe("はじめる");
    q(".bri-prev")!.click();
    expect(q(".bri-step")!.textContent).toContain(`${pages - 1} / ${pages}`);
    q(".bri-next")!.click();
    q(".bri-next")!.click();
    expect(q(".bri-intro")).toBeNull();
    expect(introSeen()).toBe(true);
  });

  it("一度見たら自動では出ない。「遊び方」ボタンでいつでも開ける", () => {
    markIntroSeen();
    blockRace.mount(document.body, ctx);
    vi.advanceTimersByTime(3000);
    expect(q(".bri-intro")).toBeNull();
    q(".br-howto")!.click();
    expect(q(".bri-intro")).not.toBeNull();
    q(".bri-skip")!.click();
    expect(q(".bri-intro")).toBeNull();
  });

  it("説明の数字は設定から取る（設定を変えると説明も変わる）", () => {
    const text = introPages().map((p) => p.body).join("");
    expect(text).toContain(`<b class="num">${BLOCK_RACE_CONFIG.blockCost.brick}</b>`);
    expect(text).toContain(`<b class="num">${BLOCK_RACE_CONFIG.blockCost.hard}</b>`);
    const other = introPages({ ...BLOCK_RACE_CONFIG, blockCost: { brick: 7, hard: 20 }, dropChance: 0 });
    const t2 = other.map((p) => p.body).join("");
    expect(t2).toContain('<b class="num">7</b>');
    expect(t2).toContain('<b class="num">20</b>');
    expect(t2).toContain("ポイントは出ません");
  });

  it("遊び方の印はゲームのデータとは別に保存し、デモの全消去で初回に戻る", () => {
    markIntroSeen();
    new RaceStore().load();
    expect(localStorage.getItem(INTRO_SEEN_KEY)).toBe("1");
    blockRace.mount(document.body, ctx);
    vi.advanceTimersByTime(3000);
    q(".br-wipe")!.click();
    q('[data-ok="wipe"]')!.click();
    expect(introSeen()).toBe(false);
  });
});
