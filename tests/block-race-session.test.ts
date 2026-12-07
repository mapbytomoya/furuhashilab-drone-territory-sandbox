// @vitest-environment happy-dom
// Block Race（実験版）：既存のポイント計算の再利用、端末内保存、画面の通しのテスト。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { BLOCK_RACE_CONFIG, DEMO_ROSTER } from "../src/block-race/config";
import { cheapestRoute } from "../src/block-race/engine";
import { currentMultiplier, minutesForPoints, toEarnEvents } from "../src/block-race/points";
import type { RaceLog } from "../src/block-race/points";
import { buildSession, progressOf } from "../src/block-race/session";
import { RaceStore, STORAGE_KEY } from "../src/block-race/store";
import { classicStage } from "../src/block-race/stages/classic";
import { DEFAULT_RULES } from "../src/game/rules";
import * as blockRace from "../src/ui/screens/block-race";
import * as menu from "../src/ui/screens/menu";
import { joinTeam, reset as resetMe, setDisplayName } from "../src/store/me";

// 決まった点数を確かめるテストでは、ドロップを切った設定で集計する
const cfg = { ...BLOCK_RACE_CONFIG, dropChance: 0 };

function log(id: string, user: string, team: "A" | "B", day: string, minutes: number, created: string): RaceLog {
  const start = `${day}T01:00:00.000Z`;
  return {
    id, user_id: user, team_id: team, file_sha256: id,
    started_at: start,
    ended_at: new Date(Date.parse(start) + minutes * 60000).toISOString(),
    duration_sec: minutes * 60,
    created_at: created,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetMe();
  document.body.innerHTML = "";
});

describe("ポイントは既存の陣取りのルールで計算する", () => {
  it("1分=1pt、1日の上限も既存と同じ", () => {
    const same = [{ id: "x", name: "x", team: "A" as const }, { id: "y", name: "y", team: "B" as const }];
    const earns = toEarnEvents([log("l1", "x", "A", "2026-06-01", 45, "2026-06-01T05:00:00Z")], same, cfg);
    expect(earns[0].earned).toBe(DEFAULT_RULES.dailyCapMinutes * DEFAULT_RULES.pointsPerMinute);
    expect(earns[0].minutes).toBe(45);
  });

  it("人数の少ないチームには既存の倍率がかかる（4人対3人）", () => {
    const earns = toEarnEvents([log("l1", "b1", "B", "2026-06-01", 15, "2026-06-01T05:00:00Z")], DEMO_ROSTER, cfg);
    expect(earns[0].earned).toBe(Math.floor((15 * 4) / 3));
    expect(currentMultiplier(DEMO_ROSTER, "B", cfg)).toBeCloseTo(4 / 3);
    expect(currentMultiplier(DEMO_ROSTER, "A", cfg)).toBe(1);
  });

  it("倍率を使わない設定にもできる", () => {
    const off = { ...cfg, useTeamMultiplier: false };
    const earns = toEarnEvents([log("l1", "b1", "B", "2026-06-01", 15, "2026-06-01T05:00:00Z")], DEMO_ROSTER, off);
    expect(earns[0].earned).toBe(15);
  });

  it("必要ポイントを飛行時間（分）の目安に直す", () => {
    expect(minutesForPoints(10, 1)).toBe(10);
    expect(minutesForPoints(10, 4 / 3)).toBe(8);
    expect(minutesForPoints(0, 1)).toBe(0);
  });
});

describe("端末内保存とステージ", () => {
  it("陣取りモードとは別のキーに保存する", () => {
    new RaceStore().addDemoFlight("a1", 15);
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
    expect(localStorage.getItem("drone-territory-local")).toBeNull();
  });

  it("デモ飛行は1日の上限に引っかからないよう別の日に記録される", () => {
    const store = new RaceStore();
    store.addDemoFlight("a1", 30);
    store.addDemoFlight("a1", 30);
    const v = buildSession(store.load(), cfg);
    expect(v.current.state.teams.A.earned).toBe(60);
  });

  it("新しいステージを始めると盤面とチームのポイントは戻り、個人の通算記録は残る", () => {
    const store = new RaceStore();
    store.addDemoFlight("a1", 30);
    store.addBreak("a2", "A", "0,2");
    let v = buildSession(store.load(), cfg);
    expect(v.current.state.teams.A.points).toBe(30 - cfg.blockCost.brick);
    expect(v.current.state.opened["0,2"]).toBeDefined();

    store.startNewRun();
    v = buildSession(store.load(), cfg);
    expect(v.current.index).toBe(2);
    expect(v.current.state.opened["0,2"]).toBeUndefined();
    expect(v.current.state.teams.A.points).toBe(0);
    expect(v.lifetime.a1.earned).toBe(30);
    expect(v.lifetime.a1.flightMinutes).toBe(30);
    expect(v.lifetime.a2.broken).toBe(1);
    expect(v.past).toHaveLength(1);
  });

  it("進捗は 0 から始まり、ブロックを壊すと増える", () => {
    const store = new RaceStore();
    let v = buildSession(store.load(), cfg);
    expect(progressOf(v.current, "A")).toBe(0);
    store.addDemoFlight("a1", 30);
    const first = cheapestRoute(classicStage, cfg, {}, "A").blocks[0];
    store.addBreak("a1", "A", first);
    v = buildSession(store.load(), cfg);
    expect(progressOf(v.current, "A")).toBeGreaterThan(0);
  });
});

describe("画面（#/block-race）", () => {
  const ctx = { navigate: () => {}, back: () => {} };

  function pointsOf(team: "A" | "B"): number {
    return Number(document.querySelector(`.br-team-${team} .br-team-points .num`)!.textContent);
  }
  /** 画面と同じ設定（ドロップあり）で、保存データから今の状態を作る */
  function liveState() {
    return buildSession(new RaceStore().load(), BLOCK_RACE_CONFIG).current.state;
  }
  const cell = (k: string) => document.querySelector(`.br-cell[data-key="${k}"]`) as HTMLElement;

  it("ブロックをタップ → ドローンが隣へ移動 → 爆弾を置く → 爆発して壊れる", () => {
    vi.useFakeTimers();
    blockRace.mount(document.body, ctx);
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    expect(pointsOf("A")).toBe(15);

    // 基地(0,0)にいるドローンが、(0,2) の隣の安全地帯(0,1)まで動く
    expect(cell("0,2").classList.contains("is-breakable")).toBe(true);
    cell("0,2").click();
    vi.advanceTimersByTime(300);
    expect(new RaceStore().load().runs[0].drones?.A).toBe("0,1");
    expect(cell("0,2").classList.contains("is-blast")).toBe(true); // ここで置けば壊れる

    const btn = document.querySelector(".br-bomb-btn") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(document.querySelector(".br-bomb")).not.toBeNull(); // 導火線が燃えている
    expect(pointsOf("A")).toBe(15);
    (document.querySelector(".br-bomb-btn") as HTMLElement).click(); // 連打しても二重に置かない

    vi.advanceTimersByTime(1000);
    expect(document.querySelector(".br-bomb")).toBeNull();
    expect(document.querySelector(".br-flame")).not.toBeNull();
    const st = liveState();
    expect(st.teams.A.spent).toBe(BLOCK_RACE_CONFIG.blockCost.brick);
    expect(st.opened["0,2"].team).toBe("A");
    expect(pointsOf("A")).toBe(st.teams.A.points); // ドロップが出ていればその分も入っている
    expect(cell("0,2").classList.contains("open-A")).toBe(true);
    blockRace.unmount();
    vi.useRealTimers();
  });

  it("チームを切り替えると Team B として操作できる", () => {
    blockRace.mount(document.body, ctx);
    (document.querySelector('[data-team="B"]') as HTMLElement).click();
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    expect(pointsOf("B")).toBe(20); // 3人チームなので ×4/3
    expect(pointsOf("A")).toBe(0);
    blockRace.unmount();
  });

  it("本番設定（allowDemoFlights=false）では「＋N分」ボタンが出ない（不正防止）", () => {
    BLOCK_RACE_CONFIG.allowDemoFlights = false;
    try {
      blockRace.mount(document.body, ctx);
      expect(document.querySelector("[data-min]")).toBeNull();
      expect(document.querySelector(".br-file-input")).not.toBeNull();
      blockRace.unmount();
    } finally {
      BLOCK_RACE_CONFIG.allowDemoFlights = true;
    }
  });

  it("飛行ログを複数まとめて登録でき、登録できないものはスキップして知らせる", async () => {
    blockRace.mount(document.body, ctx);
    expect((document.querySelector(".br-file-input") as HTMLInputElement).multiple).toBe(true);
    const gpx = readFileSync("tests/fixtures/synthetic_normal.gpx");
    const files = [
      new File([gpx], "a.gpx"),
      new File([gpx], "a-copy.gpx"),           // 同じ中身 → 重複
      new File(["not a log"], "broken.txt"),   // 読めない
    ];
    await blockRace.importFiles(files);
    const st = liveState();
    expect(st.teams.A.earned).toBeGreaterThan(0);
    expect(new RaceStore().load().logs).toHaveLength(1);
    const msg = document.querySelector(".br-toast")!.textContent!;
    expect(msg).toContain("1件");
    expect(msg).toContain("2件はスキップ");
    blockRace.unmount();
  });

  it("ゴールすると、ゴールを開いた人とポイント獲得ランキングが出る", () => {
    vi.useFakeTimers();
    const store = new RaceStore();
    store.addDemoFlight("a1", 30);
    store.addDemoFlight("a2", 30);
    store.addDemoFlight("a2", 30);
    store.addDemoFlight("a2", 30); // A2 は 90pt。ドロップがいくつ出ても A1 は追いつかない
    store.addDemoFlight("b1", 5);
    // 最安ルートの最後の1つの手前まで、直接壊しておく
    const blocks = cheapestRoute(classicStage, BLOCK_RACE_CONFIG, {}, "A").blocks;
    for (const k of blocks.slice(0, -1)) store.addBreak("a1", "A", k);

    blockRace.mount(document.body, ctx);
    (document.querySelector('[data-player="a3"]') as HTMLElement).click();
    cell(blocks[blocks.length - 1]).click(); // 最後のブロックの隣へ移動
    vi.advanceTimersByTime(3000);
    (document.querySelector(".br-bomb-btn") as HTMLElement).click();
    vi.advanceTimersByTime(3000);

    const win = document.querySelector(".br-win") as HTMLElement;
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain("ゴールを開いたのは A3");
    const rows = [...win.querySelectorAll(".br-rank-row")];
    expect(rows).toHaveLength(DEMO_ROSTER.length);
    expect(rows[0].textContent).toContain("A2"); // 90pt で1位
    expect(win.querySelector(".br-rank-row.is-goal")!.textContent).toContain("A3");
    blockRace.unmount();
    vi.useRealTimers();
  });

  it("陣取りのメニューから Block Race を開ける（既存画面は残したまま入口だけ追加）", async () => {
    joinTeam("A");
    setDisplayName("テスト");
    const went: string[] = [];
    await menu.mount(document.body, { navigate: (id: string) => went.push(id), back: () => {} } as never);
    (document.querySelector(".block-race-entry") as HTMLElement).click();
    expect(went).toEqual(["block-race"]);
    expect(document.querySelector(".howto-entry")).not.toBeNull();
    menu.unmount();
  });
});
