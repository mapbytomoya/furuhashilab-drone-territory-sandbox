// @vitest-environment happy-dom
// Block Race 戦略版：チーム別の同一盤面・使用枠・総合得点・期間・保存
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamId } from "../src/block-race/config";
import type { BreakEvent, EarnEvent } from "../src/block-race/engine";
import { STORAGE_KEY } from "../src/block-race/store";
import { cheapestGoalPlan, scorePlan, simulate } from "../src/block-race/strategy/balance";
import { STRATEGY_CONFIG } from "../src/block-race/strategy/config";
import type { StrategyConfig } from "../src/block-race/strategy/config";
import { outcomeOf, replayBoard, scoreBoard, speedAt } from "../src/block-race/strategy/engine";
import type { BoardScore, StageWindow } from "../src/block-race/strategy/engine";
import { buildStrategySession } from "../src/block-race/strategy/session";
import { boardStage, breakableTotal, getStrategyStage } from "../src/block-race/strategy/stage";
import type { BoardOwner } from "../src/block-race/strategy/stage";
import { STRATEGY_STORAGE_KEY, StrategyStore } from "../src/block-race/strategy/store";
import * as screen from "../src/ui/screens/block-race-strategy";
import * as menu from "../src/ui/screens/menu";
import { joinTeam, reset as resetMe, setDisplayName } from "../src/store/me";

// 決まった点数を確かめるテストでは、ドロップを切る
const R: StrategyConfig = { ...STRATEGY_CONFIG, dropChance: 0 };
const DEF = getStrategyStage("strategy-13");
const T0 = "2026-12-01T00:00:00.000Z";
const WIN: StageWindow = { started_at: T0, ends_at: "2026-12-08T00:00:00.000Z" };
const owner = (team: TeamId): BoardOwner => ({ kind: "team", team });
const at = (min: number) => new Date(Date.parse(T0) + min * 60000).toISOString();

function earn(points: number, team: TeamId = "A", min = 1): EarnEvent {
  return { id: `e${min}${team}`, player_id: team === "A" ? "a1" : "b1", team_id: team, created_at: at(min), earned: points, minutes: points };
}
function bombs(cells: string[], team: TeamId = "A", from = 10, step = 1): BreakEvent[] {
  return cells.map((c, i) => ({ id: `b${i}`, player_id: team === "A" ? "a1" : "b1", team_id: team, cell_key: c, created_at: at(from + i * step), kind: "bomb" }));
}
function play(rules: StrategyConfig, earns: EarnEvent[], acts: BreakEvent[], team: TeamId = "A", seed = "s") {
  return replayBoard(boardStage(DEF, owner(team)), owner(team), rules, WIN, earns, acts, seed);
}
const PLAN = cheapestGoalPlan(R, DEF)!;

beforeEach(() => {
  localStorage.clear();
  resetMe();
  document.body.innerHTML = "";
});

describe("盤面：両チームに同じ初期盤面", () => {
  it("マスの種類・スタート・ゴールが完全に同じ（違うのは基地の色だけ）", () => {
    const a = boardStage(DEF, owner("A"));
    const b = boardStage(DEF, owner("B"));
    expect([a.rows, a.cols]).toEqual([b.rows, b.cols]);
    expect(a.tiles.map((r) => r.map((t) => t.kind))).toEqual(b.tiles.map((r) => r.map((t) => t.kind)));
    expect(a.bases.A).toBe("0,0");
    expect(b.bases.B).toBe("0,0");
    expect(a.goal).toBe(b.goal);
    expect(a.goal).toBe("6,6");
    expect(breakableTotal(a)).toBe(breakableTotal(b));
    expect(a.tiles[0][0].team).toBe("A");
    expect(b.tiles[0][0].team).toBe("B");
  });

  it("ブロックを1つも壊さずにゴールへ着ける道はない", () => {
    expect(play(R, [], []).goalAt).toBeNull();
    expect(play(R, [earn(500)], []).goalAt).toBeNull();
  });

  it("ドロップの出る場所は両チームで同じ（共通の種）", () => {
    const r = { ...STRATEGY_CONFIG, dropChance: 0.5 };
    const a = play(r, [earn(200)], bombs(PLAN.slice(0, 4)), "A", "run-1");
    const b = play(r, [earn(200, "B")], bombs(PLAN.slice(0, 4), "B"), "B", "run-1");
    expect(a.dropped).toBe(b.dropped);
    expect(Object.keys(a.opened).sort()).toEqual(Object.keys(b.opened).sort());
  });
});

describe("ポイントと使用枠", () => {
  it("飛行で獲得したポイントしか使えない", () => {
    const s = play(R, [], bombs(["0,1"]));
    expect(s.broken).toBe(0);
    expect(s.invalid[0].reason).toBe("insufficient_points");
  });

  it("使用枠：累計で使えるのは上限まで。保有と残り枠の小さい方だけ使える", () => {
    const r = { ...R, spendCap: 20 };
    const s = play(r, [earn(80)], bombs(["0,1", "1,0", "0,2", "1,2", "0,3"]));
    expect(s.spent).toBeLessThanOrEqual(20);
    expect(s.capLeft).toBe(20 - s.spent);
    expect(s.points).toBe(80 - s.spent);
    expect(s.spendable).toBe(Math.min(s.points, s.capLeft));
    expect(s.invalid.some((x) => x.reason === "cap_reached")).toBe(true);
  });

  it("仕様の例：上限100・獲得80・使用60 → 保有20・残り枠40", () => {
    const r = { ...R, spendCap: 100 };
    // 60pt 分壊すために、まず十分に壊せる量（80pt）を入れて計画どおり置く
    let s = play(r, [earn(80)], []);
    const acts: BreakEvent[] = [];
    for (const c of PLAN) {
      if (s.spent >= 60) break;
      acts.push(...bombs([c], "A", 10 + acts.length));
      s = play(r, [earn(80)], acts);
    }
    if (s.spent === 60) {
      expect([s.points, s.capLeft, s.spendable]).toEqual([20, 40, 20]);
    } else {
      // 爆弾は巻き添えがあるので、ちょうど60にならない場合も関係だけ確かめる
      expect(s.points).toBe(80 - s.spent);
      expect(s.capLeft).toBe(100 - s.spent);
    }
  });

  it("ブロックから拾ったポイントでも使用枠は増えない", () => {
    const r = { ...STRATEGY_CONFIG, spendCap: 30, dropChance: 1, dropPoints: { brick: 50, hard: 50 } };
    const many = ["0,1", "1,0", "0,2", "1,2", "0,3", "2,0", "2,1", "2,2", "0,4", "3,0", "4,0"];
    const s = play(r, [earn(30)], bombs(many));
    expect(s.dropped).toBeGreaterThan(0);
    expect(s.spent).toBeLessThanOrEqual(30);
    expect(s.points).toBeGreaterThan(s.capLeft); // 保有はあるのに、枠で止まる
  });

  it("上限に達した後・期間の後も、飛行は個人の記録に残る", () => {
    const clock = { t: Date.parse(T0) };
    const store = new StrategyStore(localStorage, { ...R, spendCap: 5 }, () => new Date(clock.t));
    store.load();
    store.addDemoFlight("a1", 30);
    store.skipTime(24 * 8); // 期間が終わる
    store.addDemoFlight("a1", 30);
    const v = buildStrategySession(store.load(), store.peekNow());
    expect(v.lifetime.a1.flights).toBe(2);
    expect(v.lifetime.a1.flightMinutes).toBe(60);
    expect(v.current.boards.A.state.earned).toBe(30); // ステージのポイントは期間内の分だけ
  });
});

describe("破壊数・ゴール・得点", () => {
  it("1回の爆発で複数壊したら全部数える。同じブロックは二重に数えない", () => {
    const s = play(R, [earn(100)], bombs(["0,1", "0,1", "1,0"]));
    expect(s.broken).toBe(Object.keys(s.opened).length);
    expect(s.invalid.some((x) => x.reason === "no_target")).toBe(true);
    const tl = s.timeline.flatMap((e) => (e.type === "bomb" ? e.broken : []));
    expect(new Set(tl).size).toBe(tl.length);
  });

  it("ゴールした時刻を記録し、その後の操作は無効（盤面が確定）", () => {
    const acts = bombs(PLAN, "A", 10, 60);
    const s = play(R, [earn(R.spendCap)], [...acts, ...bombs(["2,0"], "A", 10000)]);
    expect(s.goalAt).toBe(acts[acts.length - 1].created_at);
    expect(s.invalid[s.invalid.length - 1]?.reason).toBe("game_over");
  });

  it("Speed Score：開始直後ほど高く、期間の半分で半分、期間後・未到達は0", () => {
    expect(speedAt(R, WIN, T0)).toBe(R.score.speedMax);
    expect(speedAt(R, WIN, "2026-12-04T12:00:00.000Z")).toBe(R.score.speedMax / 2);
    expect(speedAt(R, WIN, WIN.ends_at)).toBe(0);
    const s = play(R, [earn(50)], bombs(PLAN.slice(0, 2)));
    const during = scoreBoard(s, R, WIN, at(100));
    expect(during.speed).toBeNull(); // 攻略中は確定していない
    expect(during.speedIfNow).toBeGreaterThan(0);
    expect(during.total).toBe(during.destruction);
    const after = scoreBoard(s, R, WIN, WIN.ends_at);
    expect(after.speed).toBe(0);
    expect(after.ended).toBe(true);
  });

  it("Destruction Score：満点の数で頭打ち。設定 null なら盤面の総数で割る", () => {
    const s = play(R, [earn(100)], bombs(PLAN.slice(0, 3)));
    const target = R.score.destructionTarget!;
    expect(scoreBoard(s, R, WIN, at(100)).destruction).toBe(Math.round(R.score.destructionMax * s.broken / target));
    const all = { ...R, score: { ...R.score, destructionTarget: null } };
    expect(scoreBoard(s, all, WIN, at(100)).destruction).toBe(Math.round(all.score.destructionMax * s.broken / s.breakable));
    const big = { ...s, broken: 999 };
    expect(scoreBoard(big, R, WIN, at(100)).destruction).toBe(R.score.destructionMax);
  });

  it("総合得点と勝敗。両チーム終わるまで確定しない。同点は引き分け", () => {
    const sc = (total: number, ended: boolean): BoardScore => ({ speed: 0, speedIfNow: 0, destruction: total, total, totalIfNow: total, ended });
    expect(outcomeOf({ A: sc(300, true), B: sc(200, false) })).toMatchObject({ final: false, winner: null });
    expect(outcomeOf({ A: sc(300, true), B: sc(200, true) })).toMatchObject({ final: true, winner: "A" });
    expect(outcomeOf({ A: sc(100, true), B: sc(200, true) })).toMatchObject({ final: true, winner: "B" });
    expect(outcomeOf({ A: sc(200, true), B: sc(200, true) })).toMatchObject({ final: true, winner: null });
  });
});

describe("保存（端末内・別キー）", () => {
  function storeAt(cfg = R) {
    const clock = { t: Date.parse(T0) };
    const store = new StrategyStore(localStorage, cfg, () => new Date(clock.t));
    return { store, clock };
  }

  it("一方のチームの操作は、相手の盤面に影響しない", () => {
    const { store } = storeAt();
    store.load();
    store.addDemoFlight("a1", 30);
    store.addDemoFlight("b1", 30);
    store.addBomb("a1", owner("A"), "0,1");
    const v = buildStrategySession(store.load(), store.peekNow());
    expect(v.current.boards.A.state.broken).toBe(1);
    expect(v.current.boards.B.state.broken).toBe(0);
    expect(v.current.boards.B.state.spent).toBe(0);
  });

  it("読み込み直しても両チームの状態が同じ（出来事から再生）", () => {
    const { store } = storeAt();
    store.load();
    store.addDemoFlight("a1", 30);
    store.addBomb("a1", owner("A"), "0,1");
    const before = buildStrategySession(store.load(), "2026-12-02T00:00:00.000Z");
    const again = new StrategyStore(localStorage, R);
    const after = buildStrategySession(again.load(), "2026-12-02T00:00:00.000Z");
    expect(after.current.boards.A.state.opened).toEqual(before.current.boards.A.state.opened);
    expect(after.current.boards.A.score).toEqual(before.current.boards.A.score);
  });

  it("次のステージでも個人の通算は残る。新しい盤面は両チームとも初期状態", () => {
    const { store } = storeAt();
    store.load();
    store.addDemoFlight("a1", 30);
    store.addBomb("a1", owner("A"), "0,1");
    store.startNewRun();
    const v = buildStrategySession(store.load(), store.peekNow());
    expect(v.past).toHaveLength(1);
    expect(v.lifetime.a1.broken).toBe(1);
    expect(v.current.boards.A.state.broken).toBe(0);
    expect(v.current.boards.A.state.earned).toBe(0);
  });

  it("過去のステージの得点は、後で設定を変えても変わらない（開始時のルールを保存）", () => {
    const { store } = storeAt();
    store.load();
    store.addDemoFlight("a1", 30);
    store.addBomb("a1", owner("A"), "0,1");
    const before = buildStrategySession(store.load(), store.peekNow()).current.boards.A.score.destruction;
    // 設定を変えたストアで新しいステージを始める
    const changed = new StrategyStore(localStorage, { ...R, score: { ...R.score, destructionMax: 50 } }, () => new Date(Date.parse(T0) + 3600000));
    changed.startNewRun();
    const v = buildStrategySession(changed.load(), changed.peekNow());
    expect(v.past[0].boards.A.score.destruction).toBe(before);
    expect(v.current.rules.score.destructionMax).toBe(50);
  });

  it("デモの時間送りはステージに「デモ」の印を付け、期間が過ぎると結果が確定する", () => {
    const { store } = storeAt();
    store.load();
    store.skipTime(R.stageHours);
    const v = buildStrategySession(store.load(), store.peekNow());
    expect(v.current.run.demo_time).toBe(true);
    expect(v.current.outcome.final).toBe(true);
    expect(v.current.outcome.winner).toBeNull(); // どちらも0点で引き分け
  });

  it("従来の Block Race・陣取りのデータに触れない", () => {
    localStorage.setItem(STORAGE_KEY, "old-block-race");
    localStorage.setItem("drone-territory-local", "jintori");
    const { store } = storeAt();
    store.load();
    store.addDemoFlight("a1", 15);
    store.wipe();
    expect(localStorage.getItem(STORAGE_KEY)).toBe("old-block-race");
    expect(localStorage.getItem("drone-territory-local")).toBe("jintori");
    expect(localStorage.getItem(STRATEGY_STORAGE_KEY)).toBeNull();
  });
});

describe("バランス（シミュレーション）", () => {
  it("爆弾の巻き添えがあるので、ゴールの実際の最小は 87pt（1個ずつなら 50pt）", () => {
    const fast = simulate(R, DEF, 0);
    expect(fast.goal).toBe(true);
    expect(fast.spent).toBe(87);
  });

  it("使用枠 100pt では寄り道がほぼできない。120pt なら数個できる", () => {
    const at100 = simulate({ ...R, spendCap: 100 }, DEF, 99);
    const at120 = simulate(R, DEF, 99);
    expect(at100.broken - simulate({ ...R, spendCap: 100 }, DEF, 0).broken).toBeLessThanOrEqual(2);
    expect(at120.goal).toBe(true);
    expect(at120.broken).toBeGreaterThan(at100.broken + 2);
  });

  it("初期設定では、ゴールを無視して壊すだけの攻略が最善にならない", () => {
    const total = breakableTotal(boardStage(DEF, owner("A")));
    const r = STRATEGY_CONFIG;
    const fast = simulate(r, DEF, 0);
    const ignore = simulate(r, DEF, 0, false);
    for (const rate of [15, 30, 60, 120]) {
      expect(scorePlan(r, fast, rate, total).total).toBeGreaterThan(scorePlan(r, ignore, rate, total).total);
    }
  });
});

describe("画面（#/block-race-strategy）", () => {
  const ctx = { navigate: () => {}, back: () => {} };
  afterEach(() => {
    screen.unmount();
    vi.useRealTimers();
  });

  it("両チームの盤面を出し、相手の盤面は見るだけ", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    expect(document.querySelectorAll(".br-board-wrap .br-cell").length).toBe(169);
    expect(document.querySelectorAll(".brs-rival-wrap .br-cell").length).toBe(169);
    expect(document.querySelectorAll(".brs-rival-wrap [data-key]").length).toBe(0);
    expect(document.querySelector(".brs-stagebar")!.textContent).toContain("残り");
    (document.querySelector(".brs-rival-toggle") as HTMLElement).click();
    expect(document.querySelector(".brs-boards")!.classList.contains("is-rival-open")).toBe(true);
  });

  it("飛行 → 爆弾 → 使用枠と破壊数が増える。相手の盤面は変わらない", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    (document.querySelector('.br-board-wrap .br-cell[data-key="0,2"]') as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    (document.querySelector(".br-bomb-btn:not([disabled])") as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    const data = JSON.parse(localStorage.getItem(STRATEGY_STORAGE_KEY)!);
    expect(data.actions).toHaveLength(1);
    expect(data.actions[0].board_id).toBe("team:A");
    expect(document.querySelector(".br-team-A .brs-cap")!.textContent).toMatch(/使用 [1-9]/);
    expect(document.querySelector(".br-team-B .brs-cap")!.textContent).toContain("使用 0");
  });

  it("時間を進めて期間が終わると結果が出る（デモの印つき）", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    for (let i = 0; i < 7; i++) (document.querySelector('[data-skip="24"]') as HTMLElement).click();
    const win = document.querySelector(".br-win") as HTMLElement;
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain("DRAW");
    expect(document.querySelector(".brs-demo")).not.toBeNull();
  });

  it("メニューから開ける（従来版の入口も残る）", async () => {
    joinTeam("A");
    setDisplayName("テスト");
    const went: string[] = [];
    await menu.mount(document.body, { navigate: (id: string) => went.push(id), back: () => {} } as never);
    (document.querySelector(".block-race-strategy-entry") as HTMLElement).click();
    (document.querySelector(".block-race-entry") as HTMLElement).click();
    expect(went).toEqual(["block-race-strategy", "block-race"]);
    menu.unmount();
  });
});
