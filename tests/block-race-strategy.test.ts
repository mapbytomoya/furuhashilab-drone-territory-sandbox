// @vitest-environment happy-dom
// Block Race 戦略版：チーム別の同一盤面・使用枠・総合得点・期間・保存
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamId } from "../src/block-race/config";
import type { BreakEvent, EarnEvent } from "../src/block-race/engine";
import { STORAGE_KEY } from "../src/block-race/store";
import { cheapestGoalPlan, scorePlan, simulate, simulateOpenFirst } from "../src/block-race/strategy/balance";
import { STRATEGY_CONFIG } from "../src/block-race/strategy/config";
import type { StrategyConfig } from "../src/block-race/strategy/config";
import { outcomeOf, replayBoard, scoreBoard, speedAt } from "../src/block-race/strategy/engine";
import type { BoardScore, StageWindow, StrategyAction } from "../src/block-race/strategy/engine";
import { buildStrategySession } from "../src/block-race/strategy/session";
import { boardStage, breakableTotal, getStrategyStage } from "../src/block-race/strategy/stage";
import type { BoardOwner } from "../src/block-race/strategy/stage";
import { STRATEGY_STORAGE_KEY, StrategyStore } from "../src/block-race/strategy/store";
import * as screen from "../src/ui/screens/block-race-strategy";
import { STRATEGY_PREFS_KEY } from "../src/ui/screens/block-race-strategy-team";
import * as menu from "../src/ui/screens/menu";
import { isPagesDemo } from "../src/block-race/env";
import { pagesDemoRedirect } from "../src/ui/router-core";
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
function play(rules: StrategyConfig, earns: EarnEvent[], acts: StrategyAction[], team: TeamId = "A", seed = "s") {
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

  it("道が開いても自動ではゴールしない。ゴールの操作で確定し、その後の操作は無効", () => {
    const acts = bombs(PLAN, "A", 10, 60);
    const open = play(R, [earn(R.spendCap)], acts);
    expect(open.goalOpen).toBe(true);
    expect(open.goalOpenAt).toBe(acts[acts.length - 1].created_at);
    expect(open.goalAt).toBeNull(); // まだ攻略中（さらに壊すか選べる）
    const goal: StrategyAction = { id: "g", player_id: "a1", team_id: "A", cell_key: "6,6", created_at: at(5000), kind: "goal" };
    const s = play(R, [earn(R.spendCap)], [...acts, goal, ...bombs(["2,0"], "A", 10000)]);
    expect(s.goalAt).toBe(at(5000));
    expect(s.goalBy).toBe("a1");
    expect(s.invalid[s.invalid.length - 1]?.reason).toBe("game_over");
  });

  it("道が開く前のゴールは無効。ゴール前なら道が開いた後も壊せる", () => {
    const early: StrategyAction = { id: "g0", player_id: "a1", team_id: "A", cell_key: "6,6", created_at: at(5), kind: "goal" };
    const acts = bombs(PLAN, "A", 10, 60);
    const s = play(R, [earn(R.spendCap)], [early, ...acts, ...bombs(["0,8"], "A", 9000)]);
    expect(s.invalid[0]).toEqual({ id: "g0", reason: "goal_closed" });
    expect(s.goalAt).toBeNull();
    expect(s.invalid.some((x) => x.id === "b0" && x.reason === "game_over")).toBe(false);
  });

  it("この設定より前に始めたステージ（goalChoice なし）は、道が開いた時点でゴール", () => {
    const old = { ...R, goalChoice: undefined };
    const acts = bombs(PLAN, "A", 10, 60);
    const s = play(old, [earn(R.spendCap)], acts);
    expect(s.goalAt).toBe(acts[acts.length - 1].created_at);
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

describe("バランス：ゴールを選べるルール", () => {
  it("先に道を開けてから壊す攻略は、寄り道型と同じくらい。ゴール無視は1日15pt以上なら最善にならない", () => {
    const open = simulateOpenFirst(STRATEGY_CONFIG, DEF);
    const pioneer = simulate(STRATEGY_CONFIG, DEF, 99);
    expect(open.goal).toBe(true);
    expect(open.spent).toBeLessThanOrEqual(STRATEGY_CONFIG.spendCap);
    expect(Math.abs(open.broken - pioneer.broken)).toBeLessThanOrEqual(2);
    const ignore = simulate(STRATEGY_CONFIG, DEF, 0, false);
    for (const rate of [15, 30, 60]) {
      const best = Math.max(...[simulate(STRATEGY_CONFIG, DEF, 0), pioneer, open].map((p) => scorePlan(STRATEGY_CONFIG, p, rate, 113).total));
      expect(best).toBeGreaterThan(scorePlan(STRATEGY_CONFIG, ignore, rate, 113).total);
    }
  });
});

describe("画面（#/block-race-strategy）", () => {
  const ctx = { navigate: () => {}, back: () => {} };
  beforeEach(() => {
    // この describe はデモの使い方（1台で両チームを操作）で確かめる。自陣の選択は下の describe
    localStorage.setItem(STRATEGY_PREFS_KEY, JSON.stringify({ team: "A", player: "a1", bothTeams: true }));
  });
  afterEach(() => {
    screen.unmount();
    vi.useRealTimers();
  });

  it("両チームの専用の盤面を並べる（同じ配置・同じスタート）。操作しないチームは見るだけ", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    const kinds = (t: string) => [...document.querySelectorAll(`.brs-col-${t} .br-cell`)].map((c) => c.className.replace(/k-(base|safe) /, "").replace(/open-\w/, ""));
    expect(kinds("A")).toHaveLength(169);
    expect(kinds("B")).toHaveLength(169);
    expect(document.querySelectorAll(".brs-col-B [data-key]").length).toBe(0);
    expect(document.querySelector(".brs-col-A .br-drone")!.getAttribute("style")).toContain("left:0%;top:0%");
    expect(document.querySelector(".brs-col-B .br-drone")!.getAttribute("style")).toContain("left:0%;top:0%");
    expect(document.querySelector(".brs-top")!.textContent).toContain("残り");
    expect(document.querySelector(".brs-top")!.textContent).toContain(`各 ${STRATEGY_CONFIG.spendCap}pt`);
    // スマホ用のタブで表示する盤面を切り替える（両チームの合計点はタブに常に出る）
    expect(document.querySelectorAll(".brs-tab").length).toBe(2);
    (document.querySelector('.brs-tab[data-view="B"]') as HTMLElement).click();
    expect((document.querySelector(".brs-arena") as HTMLElement).dataset.view).toBe("B");
    // 「この盤面を操作する」で Team B を操作できる
    (document.querySelector('[data-take="B"]') as HTMLElement).click();
    expect(document.querySelectorAll(".brs-col-B [data-key]").length).toBe(169);
    expect(document.querySelectorAll(".brs-col-A [data-key]").length).toBe(0);
  });

  it("飛行 → 爆弾 → 予算と破壊数が増える。相手の盤面は変わらない", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    expect(document.querySelector(".brs-col-A .brs-legend")!.textContent).toContain("今使える15pt");
    (document.querySelector('.brs-col-A .br-cell[data-key="0,2"]') as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    (document.querySelector(".brs-col-A .brs-ask-ok") as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    const data = JSON.parse(localStorage.getItem(STRATEGY_STORAGE_KEY)!);
    expect(data.actions).toHaveLength(1);
    expect(data.actions[0].board_id).toBe("team:A");
    expect(document.querySelector(".brs-col-A .brs-budget-head")!.textContent).toMatch(/使用済み [1-9]\d* \/ 120pt/);
    expect(document.querySelector(".brs-col-B .brs-budget-head")!.textContent).toContain("使用済み 0 / 120pt");
    expect(document.querySelector(".brs-col-A .brs-sc.is-total")!.textContent).not.toMatch(/TOTAL0/);
    expect(document.querySelectorAll(".brs-col-A .k-open").length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".brs-col-B .k-open").length).toBe(0);
  });

  it("ゴールの道が開いたら、今ゴールするか・さらに壊すかを選べる。ゴールで Speed が確定し、相手は続けられる", () => {
    vi.useFakeTimers();
    const st = new StrategyStore(localStorage, STRATEGY_CONFIG);
    for (let i = 0; i < 4; i++) st.addDemoFlight("a1", 30);
    for (const k of PLAN) st.addBomb("a1", owner("A"), k);
    screen.mount(document.body, ctx);
    const goalBox = () => document.querySelector(".brs-col-A .brs-goal") as HTMLElement;
    expect(goalBox().classList.contains("is-ready")).toBe(true);
    expect(goalBox().textContent).toContain("今ゴールすると");
    expect(document.querySelector(".brs-col-A .br-cell.is-goal-ready")).not.toBeNull();
    expect(document.querySelector(".brs-col-A .brs-sc.is-est")!.textContent).toContain("見込み");
    // まだ壊す → 案内は小さくなるが、ゴールはいつでもできる
    (document.querySelector(".brs-goal-later") as HTMLElement).click();
    expect(goalBox().classList.contains("is-compact")).toBe(true);
    (document.querySelector('[data-goal="A"]') as HTMLElement).click();
    expect(document.querySelector(".br-win")!.textContent).toContain("ゴールしますか");
    (document.querySelector('[data-goal-ok="A"]') as HTMLElement).click();
    vi.advanceTimersByTime(3000);
    const data = JSON.parse(localStorage.getItem(STRATEGY_STORAGE_KEY)!);
    expect(data.actions.filter((a: { kind: string }) => a.kind === "goal")).toHaveLength(1);
    expect(goalBox().classList.contains("is-done")).toBe(true);
    expect(document.querySelector(".brs-col-A .brs-scores")!.textContent).toContain("確定");
    expect(document.querySelector(".br-win")!.textContent).toContain("Team B は攻略を続けられます");
    // 相手チームは続けられる
    (document.querySelector(".br-win-close") as HTMLElement).click();
    (document.querySelector('[data-take="B"]') as HTMLElement).click();
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    (document.querySelector('.brs-col-B .br-cell[data-key="0,2"]') as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    expect(document.querySelector(".brs-col-B .brs-ask-ok")).not.toBeNull();
  });

  it("ステージ終了まで進めると結果が出て、両チームの成績と勝敗の分かれ目を比べられる（デモの印つき）", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    (document.querySelector(".brs-end") as HTMLElement).click();
    (document.querySelector('[data-ok="end"]') as HTMLElement).click();
    const win = document.querySelector(".br-win") as HTMLElement;
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain("DRAW");
    for (const label of ["総合得点", "Speed Score", "ゴール到達", "Destruction Score", "累計破壊数", "累計使用ポイント", "1ptあたりの破壊数", "勝敗の分かれ目", "個人の貢献"]) {
      expect(win.textContent).toContain(label);
    }
    expect(document.querySelector(".brs-demo")).not.toBeNull();
  });

  it("時間を進めた後にリセットしても、次のステージは今から始まり飛行が数えられる", () => {
    const st = new StrategyStore(localStorage, STRATEGY_CONFIG);
    st.skipTime(24 * 6);
    st.addDemoFlight("a1", 10);
    st.wipe();
    const run = st.currentRun();
    expect(Math.abs(Date.parse(run.started_at) - Date.now())).toBeLessThan(60_000);
    st.addDemoFlight("a1", 30);
    const d = st.load();
    expect(buildStrategySession(d, st.peekNow(d)).current.boards.A.state.earned).toBe(30);
  });

  it("時間を進めた後のデモ飛行も、1日の上限で削られずにポイントが入る", () => {
    const st = new StrategyStore(localStorage, STRATEGY_CONFIG);
    for (let i = 0; i < 5; i++) st.addDemoFlight("a1", 30);
    st.skipTime(24 * 3);
    for (let i = 0; i < 5; i++) st.addDemoFlight("a1", 30);
    const d = st.load();
    const v = buildStrategySession(d, st.peekNow(d));
    expect(v.current.boards.A.state.earned).toBe(300);
    expect(v.lifetimeDemo.a1).toEqual({ flights: 10, minutes: 300 });
  });

});

describe("自陣の選択と、相手の盤面は見るだけ", () => {
  const ctx = { navigate: () => {}, back: () => {} };
  const prefs = () => JSON.parse(localStorage.getItem(STRATEGY_PREFS_KEY) ?? "null");
  afterEach(() => {
    screen.unmount();
    vi.useRealTimers();
  });

  it("最初に「あなたのチームは？」が出て、選んだチームだけ操作できる", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    vi.advanceTimersByTime(3000);
    const go = () => document.querySelector(".brs-pick-go") as HTMLButtonElement;
    expect(document.querySelector(".brs-pick")!.textContent).toContain("あなたのチームは？");
    expect(go().disabled).toBe(true);
    (document.querySelector('[data-pick="B"]') as HTMLElement).click();
    expect([...document.querySelectorAll("[data-pick-player]")].map((e) => (e as HTMLElement).dataset.pickPlayer)).toEqual(["b1", "b2", "b3"]);
    (document.querySelector('[data-pick-player="b2"]') as HTMLElement).click();
    go().click();
    expect(document.querySelector(".brs-pick")).toBeNull();
    expect(prefs()).toEqual({ team: "B", player: "b2", bothTeams: false });
    // 自陣（B）だけ操作できる。相手（A）の盤面は見るだけで、切り替えボタンも人の選択も出ない
    expect(document.querySelectorAll(".brs-col-B [data-key]").length).toBe(169);
    expect(document.querySelectorAll(".brs-col-A [data-key]").length).toBe(0);
    expect(document.querySelector('[data-take="A"]')).toBeNull();
    expect(document.querySelector(".brs-col-A .brs-rival")!.textContent).toContain("見るだけ");
    expect(document.querySelector('[data-player="a1"]')).toBeNull();
    expect(document.querySelector(".brs-col-B .brs-op")!.textContent).toContain("B2");
    expect(document.querySelector('.brs-tab[data-view="B"]')!.textContent).toContain("自陣");
    // スマホのタブで相手の盤面を見ることはできる（見るだけ）
    (document.querySelector('.brs-tab[data-view="A"]') as HTMLElement).click();
    expect((document.querySelector(".brs-arena") as HTMLElement).dataset.view).toBe("A");
    expect(document.querySelector(".brs-col-A .brs-viewonly")!.textContent).toContain("相手チームの盤面は見るだけ");
  });

  it("読み込み直しても自陣は残り、選択の画面は出ない", () => {
    vi.useFakeTimers();
    localStorage.setItem(STRATEGY_PREFS_KEY, JSON.stringify({ team: "B", player: "b3", bothTeams: false }));
    screen.mount(document.body, ctx);
    vi.advanceTimersByTime(3000);
    expect(document.querySelector(".brs-pick")).toBeNull();
    expect(document.querySelector(".brs-col-B .brs-op")!.textContent).toContain("B3");
    expect(document.querySelectorAll(".brs-col-A [data-key]").length).toBe(0);
  });

  it("「1台で両チームを操作する」をオンにすると相手も操作でき、オフで自陣に戻る", () => {
    vi.useFakeTimers();
    localStorage.setItem(STRATEGY_PREFS_KEY, JSON.stringify({ team: "A", player: "a1", bothTeams: false }));
    screen.mount(document.body, ctx);
    const toggle = () => document.querySelector(".brs-both-toggle") as HTMLInputElement;
    toggle().checked = true;
    toggle().dispatchEvent(new Event("change", { bubbles: true }));
    expect(prefs().bothTeams).toBe(true);
    (document.querySelector('[data-take="B"]') as HTMLElement).click();
    expect(document.querySelectorAll(".brs-col-B [data-key]").length).toBe(169);
    toggle().checked = false;
    toggle().dispatchEvent(new Event("change", { bubbles: true }));
    expect(document.querySelectorAll(".brs-col-A [data-key]").length).toBe(169);
    expect(document.querySelectorAll(".brs-col-B [data-key]").length).toBe(0);
    expect(document.querySelector('[data-take="B"]')).toBeNull();
  });

  it("「チームを選び直す」で選択の画面が開き、実験版のリセットで自陣の設定も消える", () => {
    vi.useFakeTimers();
    localStorage.setItem(STRATEGY_PREFS_KEY, JSON.stringify({ team: "A", player: "a1", bothTeams: false }));
    screen.mount(document.body, ctx);
    (document.querySelector(".brs-repick") as HTMLElement).click();
    expect(document.querySelector(".brs-pick .brs-pick-team.is-on")!.textContent).toContain("Team A");
    (document.querySelector('[data-pick="B"]') as HTMLElement).click();
    (document.querySelector(".brs-pick-go") as HTMLElement).click();
    expect(prefs().team).toBe("B");
    (document.querySelector(".br-wipe") as HTMLElement).click();
    (document.querySelector('[data-ok="wipe"]') as HTMLElement).click();
    expect(prefs()).toBeNull();
    expect(document.querySelector(".brs-pick")).not.toBeNull();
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

describe("ゼミのメンバーの声を受けた改善", () => {
  const ctx = { navigate: () => {}, back: () => {} };
  beforeEach(() => {
    localStorage.setItem(STRATEGY_PREFS_KEY, JSON.stringify({ team: "A", player: "a1", bothTeams: true }));
  });
  afterEach(() => {
    screen.unmount();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    location.hash = "";
  });
  const actions = () => JSON.parse(localStorage.getItem(STRATEGY_STORAGE_KEY)!).actions as { kind?: string }[];

  it("爆弾のボタンは無く、ブロックをタップすると、使うポイントと増える得点の確認が出る。「置く」で爆弾", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    expect(document.querySelector(".br-bomb-btn")).toBeNull();
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    expect(document.querySelector(".brs-ask")).toBeNull();
    (document.querySelector('.brs-col-A .br-cell[data-key="0,2"]') as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    // ドローンが隣へ移動してから、盤面の上に確認が出る（まだ置かない）
    const ask = document.querySelector(".brs-col-A .brs-ask") as HTMLElement;
    expect(ask).not.toBeNull();
    expect(actions()).toHaveLength(0);
    expect(ask.textContent).toContain("ここに爆弾を置く？");
    expect(ask.textContent).toContain("レンガ×1");
    expect(ask.textContent).toContain("−5pt");
    expect(ask.textContent).toContain("使用 0 → 5 / 120pt");
    expect(ask.textContent).toContain("+10点"); // 50個で 500点 → 1個で 10点
    expect(ask.textContent).toContain("Destruction 0 → 10");
    expect(ask.textContent).toContain("1ptあたり +2.0点");
    expect(ask.textContent).toMatch(/今ゴールなら TOTAL (\d+) → (\d+)/);
    const [, before, after] = ask.textContent!.match(/今ゴールなら TOTAL (\d+) → (\d+)/)!;
    expect(Number(after) - Number(before)).toBe(10);
    (ask.querySelector(".brs-ask-ok") as HTMLElement).click();
    vi.advanceTimersByTime(2000);
    expect(actions()).toHaveLength(1);
    expect(actions()[0].kind).toBe("bomb");
    expect(document.querySelector(".brs-ask")).toBeNull();
    expect(document.querySelector(".brs-col-A .brs-sc.is-total")!.textContent).toContain("10");
  });

  it("「やめる」で確認を閉じる。同じブロックをもう一度タップしても置ける", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    const cell = () => document.querySelector('.brs-col-A .br-cell[data-key="0,2"]') as HTMLElement;
    cell().click();
    vi.advanceTimersByTime(2000);
    (document.querySelector(".brs-ask-no") as HTMLElement).click();
    expect(document.querySelector(".brs-ask")).toBeNull();
    expect(actions()).toHaveLength(0);
    // もう一度タップ → 確認、さらにもう一度 → 爆弾
    cell().click();
    expect(document.querySelector(".brs-ask")).not.toBeNull();
    expect(cell().classList.contains("is-armed")).toBe(true);
    cell().click();
    vi.advanceTimersByTime(2000);
    expect(actions()).toHaveLength(1);
  });

  it("ポイントが足りないときは、確認に理由と必要な飛行が出て、爆弾は置かれない", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    const cell = () => document.querySelector('.brs-col-A .br-cell[data-key="0,2"]') as HTMLElement;
    cell().click();
    vi.advanceTimersByTime(2000);
    const ask = document.querySelector(".brs-ask.is-ng") as HTMLElement;
    expect(ask.textContent).toContain("爆弾を置けません");
    expect(ask.textContent).toContain("あと 5pt");
    expect(ask.querySelector(".brs-ask-ok")).toBeNull();
    cell().click();
    vi.advanceTimersByTime(2000);
    expect(actions()).toHaveLength(0);
    expect(cell().classList.contains("is-armed")).toBe(false);
  });

  it("ゴールへの道が開く爆弾は、確認でそれを知らせる", () => {
    vi.useFakeTimers();
    const st = new StrategyStore(localStorage, STRATEGY_CONFIG);
    for (let i = 0; i < 4; i++) st.addDemoFlight("a1", 30);
    for (const k of PLAN.slice(0, -1)) st.addBomb("a1", owner("A"), k);
    st.setDrone(owner("A"), PLAN[PLAN.length - 1]);
    screen.mount(document.body, ctx);
    // ドローンのマスをタップすると、その場所に置いたときの確認が出る
    const at = PLAN[PLAN.length - 1];
    (document.querySelector(`.brs-col-A .br-cell[data-key="${at}"]`) as HTMLElement).click();
    expect(document.querySelector(".brs-ask")!.textContent).toContain("ゴールへの道が開く！");
  });

  it("画面下の「記録」「デモ用」は押すと開く（操作は最初から開く）。描き直しても開いたまま", () => {
    vi.useFakeTimers();
    screen.mount(document.body, ctx);
    const body = (id: string) => document.querySelector(`[data-fold-body="${id}"]`) as HTMLElement;
    const head = (id: string) => document.querySelector(`[data-fold="${id}"]`) as HTMLElement;
    expect(body("operate").hidden).toBe(false);
    expect(body("records").hidden).toBe(true);
    expect(body("admin").hidden).toBe(true);
    expect(head("records").getAttribute("aria-expanded")).toBe("false");
    head("records").click();
    expect(body("records").hidden).toBe(false);
    expect(head("records").getAttribute("aria-expanded")).toBe("true");
    // 飛行を記録して描き直しても、開いた欄は開いたまま
    (document.querySelector('[data-min="15"]') as HTMLElement).click();
    expect(body("records").hidden).toBe(false);
    expect(body("admin").hidden).toBe(true);
    head("operate").click();
    expect(body("operate").hidden).toBe(true);
  });

  it("勝敗の分かれ目：決め手（Speed と Destruction の点差）と、飛行との関係を分けて書く", () => {
    vi.useFakeTimers();
    const st = new StrategyStore(localStorage, STRATEGY_CONFIG);
    st.addDemoFlight("a1", 30);
    st.addBomb("a1", owner("A"), "0,1");
    screen.mount(document.body, ctx);
    (document.querySelector(".brs-end") as HTMLElement).click();
    (document.querySelector('[data-ok="end"]') as HTMLElement).click();
    const why = document.querySelector(".br-win .brs-why") as HTMLElement;
    expect(why.querySelector(".brs-why-head")!.textContent).toContain("決め手：壊した数（Destruction）");
    expect(why.querySelector(".brs-why-parts")!.textContent).toMatch(/Team A から見た点差：Speed ±0 ＋ Destruction \+\d+ ＝ 合計 \+\d+点/);
    expect(why.textContent).toContain("飛行時間は得点に直接は入りません");
    expect(why.textContent).toContain("Team A の方が多く飛んだ");
  });

  it("公開版（fork の Pages）では、ログインの要る陣取りの画面へ行かず、戻るボタンはもう一方の Block Race を開く", () => {
    expect(pagesDemoRedirect(null)).toBe("block-race-strategy");
    expect(pagesDemoRedirect("intro")).toBe("block-race-strategy");
    expect(pagesDemoRedirect("home")).toBe("block-race-strategy");
    expect(pagesDemoRedirect("block-race")).toBeNull();
    expect(pagesDemoRedirect("block-race-strategy")).toBeNull();
    // 通常のビルド（開発・Vercel）では今までどおり陣取りへ戻る
    expect(isPagesDemo()).toBe(false);
    screen.mount(document.body, ctx);
    expect(document.querySelector(".br-back")!.textContent).toContain("陣取り");
    screen.unmount();
    vi.stubEnv("VITE_BLOCK_RACE_DEMO", "1");
    expect(isPagesDemo()).toBe(true);
    screen.mount(document.body, ctx);
    const back = document.querySelector(".br-back") as HTMLElement;
    expect(back.textContent).toBe("従来版へ");
    back.click();
    expect(location.hash).toBe("#/block-race");
  });
});
