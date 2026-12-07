// Block Race（実験版）のエンジンと盤面のテスト。
// 依頼時に挙げた必須の確認項目：
// - ポイント不足時に破壊できない
// - 破壊不能な壁は破壊できない
// - 自陣からつながっていないブロックは破壊できない
// - 同じブロックの二重破壊でポイントが消費されない
// - 初期状態でゴールに到達できない
// - 両チームの最小ゴール到達コストが等しい
// - ゴール到達時に正しく勝利判定される
import { describe, expect, it } from "vitest";
import { BLOCK_RACE_CONFIG, DEMO_ROSTER } from "../src/block-race/config";
import type { BlockRaceConfig, TeamId } from "../src/block-race/config";
import type { BreakEvent, EarnEvent } from "../src/block-race/engine";
import {
  checkBreak, cheapestRoute, hasReachedGoal, reachableRegion, replayRace, shortestRoute,
} from "../src/block-race/engine";
import { allKeys, isPointSymmetric, parseStage, tileAt } from "../src/block-race/stage";
import { classicStage as stage } from "../src/block-race/stages/classic";

const cfg = BLOCK_RACE_CONFIG;
const BRICK = cfg.blockCost.brick;

let seq = 0;
function at(n: number): string {
  return new Date(Date.UTC(2026, 5, 1, 0, 0, n)).toISOString();
}
function earn(team: TeamId, pts: number, n: number, player = team === "A" ? "a1" : "b1"): EarnEvent {
  return { id: `e${seq++}`, player_id: player, team_id: team, created_at: at(n), earned: pts, minutes: pts };
}
function brk(team: TeamId, key: string, n: number, player = team === "A" ? "a1" : "b1"): BreakEvent {
  return { id: `b${seq++}`, player_id: player, team_id: team, cell_key: key, created_at: at(n) };
}

describe("盤面（クラシック 13×13）", () => {
  it("左上が Team A、右下が Team B の基地、中央がゴール", () => {
    expect(stage.bases.A).toBe("0,0");
    expect(stage.bases.B).toBe(`${stage.rows - 1},${stage.cols - 1}`);
    expect(stage.goal).toBe(`${(stage.rows - 1) / 2},${(stage.cols - 1) / 2}`);
  });

  it("180度回転対称（公平性）", () => {
    expect(isPointSymmetric(stage)).toBe(true);
  });

  it("安全地帯は両チーム同じ広さ", () => {
    const count = (t: TeamId) => allKeys(stage).filter((k) => tileAt(stage, k)!.kind === "safe" && tileAt(stage, k)!.team === t).length;
    expect(count("A")).toBe(count("B"));
    expect(count("A")).toBeGreaterThan(0);
  });

  it("初期状態ではどちらもゴールに到達できない（ブロックを壊さずに着ける道がない）", () => {
    for (const t of ["A", "B"] as TeamId[]) {
      const region = reachableRegion(stage, cfg, {}, t);
      expect(hasReachedGoal(stage, region)).toBe(false);
      const route = cheapestRoute(stage, cfg, {}, t);
      expect(route.cost).toBeGreaterThan(0);
      expect(route.blocks.length).toBeGreaterThan(0);
    }
  });

  it("両チームの最小ゴール到達コストが等しい", () => {
    const a = cheapestRoute(stage, cfg, {}, "A");
    const b = cheapestRoute(stage, cfg, {}, "B");
    expect(Number.isFinite(a.cost)).toBe(true);
    expect(a.cost).toBe(b.cost);
    expect(a.steps).toBe(b.steps);
  });

  it("ブロックの値段を変えても両チームの最小コストは等しい（対称性による）", () => {
    for (const blockCost of [{ brick: 3, hard: 10 }, { brick: 5, hard: 15 }, { brick: 7, hard: 8 }]) {
      const c: BlockRaceConfig = { ...cfg, blockCost };
      expect(cheapestRoute(stage, c, {}, "A").cost).toBe(cheapestRoute(stage, c, {}, "B").cost);
    }
  });

  it("最短（マス数）のルートと最安（ポイント）のルートが一致しない", () => {
    const cheap = cheapestRoute(stage, cfg, {}, "A");
    const short = shortestRoute(stage, cfg, {}, "A");
    expect(short.steps).toBeLessThan(cheap.steps);
    expect(cheap.cost).toBeLessThan(short.cost);
  });
});

describe("ブロックの破壊", () => {
  it("ポイント不足のときは壊せず、ポイントも減らない", () => {
    const s = replayRace(stage, cfg, [earn("A", BRICK - 1, 1)], [brk("A", "0,2", 2)]);
    expect(s.opened["0,2"]).toBeUndefined();
    expect(s.teams.A.points).toBe(BRICK - 1);
    expect(s.invalid[0].reason).toBe("insufficient_points");
    const check = checkBreak(stage, cfg, s, "A", "0,2");
    expect(check.ok).toBe(false);
    expect(check.shortfall).toBe(1);
  });

  it("壊せない壁は壊せない", () => {
    expect(tileAt(stage, "1,1")!.kind).toBe("wall");
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [brk("A", "1,1", 2)]);
    expect(s.opened["1,1"]).toBeUndefined();
    expect(s.teams.A.points).toBe(100);
    expect(s.invalid[0].reason).toBe("wall");
  });

  it("自陣からつながっていないブロックは壊せない", () => {
    expect(tileAt(stage, "0,3")!.kind).toBe("brick");
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [brk("A", "0,3", 2)]);
    expect(s.invalid[0].reason).toBe("not_connected");
    expect(s.teams.A.points).toBe(100);
  });

  it("基地の隣は壊せて、壊したら次のマスが壊せるようになる", () => {
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [brk("A", "0,2", 2), brk("A", "0,3", 3)]);
    expect(s.invalid).toEqual([]);
    expect(s.opened["0,2"].team).toBe("A");
    expect(s.teams.A.points).toBe(100 - 2 * BRICK);
    expect(s.teams.A.broken).toBe(2);
  });

  it("同じブロックを二重に壊してもポイントは1回分しか減らない", () => {
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [brk("A", "0,2", 2), brk("A", "0,2", 3)]);
    expect(s.teams.A.points).toBe(100 - BRICK);
    expect(s.teams.A.broken).toBe(1);
    expect(s.invalid.map((x) => x.reason)).toEqual(["already_open"]);
  });

  it("草地・基地・ゴールはブロックではないので壊せない", () => {
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], []);
    expect(checkBreak(stage, cfg, s, "A", stage.goal).reason).toBe("not_block");
    expect(checkBreak(stage, cfg, s, "A", stage.bases.B).reason).toBe("not_block");
  });

  it("強化ブロックは通常ブロックより高い", () => {
    const hardKey = allKeys(stage).find((k) => tileAt(stage, k)!.kind === "hard")!;
    const s = replayRace(stage, cfg, [], []);
    expect(checkBreak(stage, cfg, s, "A", hardKey).cost).toBe(cfg.blockCost.hard);
    expect(cfg.blockCost.hard).toBeGreaterThan(cfg.blockCost.brick);
  });

  it("誰が稼いだかと、誰が壊したかを分けて記録する", () => {
    const s = replayRace(stage, cfg, [earn("A", 20, 1, "a2")], [brk("A", "0,2", 2, "a3")], DEMO_ROSTER);
    expect(s.players.a2.earned).toBe(20);
    expect(s.players.a2.broken).toBe(0);
    expect(s.players.a3.earned).toBe(0);
    expect(s.players.a3.broken).toBe(1);
    expect(s.players.a3.spent).toBe(BRICK);
  });
});

describe("勝利判定", () => {
  /** そのチームの最安ルートを順に壊す出来事を作る（gap 秒おき） */
  function rushBreaks(team: TeamId, startN: number, gap = 1): BreakEvent[] {
    return cheapestRoute(stage, cfg, {}, team).blocks.map((k, i) => brk(team, k, startN + i * gap));
  }

  it("ゴールまでの道を開通させたチームが勝つ", () => {
    const route = cheapestRoute(stage, cfg, {}, "A");
    const s = replayRace(stage, cfg, [earn("A", route.cost, 1)], rushBreaks("A", 2));
    expect(s.invalid).toEqual([]);
    expect(s.winner).toBe("A");
    expect(s.teams.A.points).toBe(0);
    expect(s.timeline[s.timeline.length - 1].type).toBe("goal");
  });

  it("最後の1つの手前ではまだ勝ちにならない", () => {
    const route = cheapestRoute(stage, cfg, {}, "A");
    const s = replayRace(stage, cfg, [earn("A", route.cost, 1)], rushBreaks("A", 2).slice(0, -1));
    expect(s.winner).toBeNull();
  });

  it("先に開通したチームが勝ち、決着後の破壊は無効でポイントも減らない", () => {
    const costA = cheapestRoute(stage, cfg, {}, "A").cost;
    const costB = cheapestRoute(stage, cfg, {}, "B").cost;
    // A と B が交互に1つずつ壊す（A が先手）。A の最後の1手で決着し、B の最後の1手は決着後になる
    const aBreaks = rushBreaks("A", 100, 2);
    const bBreaks = rushBreaks("B", 101, 2);
    const s = replayRace(stage, cfg, [earn("A", costA, 1), earn("B", costB + 50, 1)], [...aBreaks, ...bBreaks]);
    expect(s.winner).toBe("A");
    const after = s.invalid.filter((x) => x.reason === "game_over");
    expect(after.map((x) => x.id)).toEqual([bBreaks[bBreaks.length - 1].id]);
    // 決着後の1手の分はポイントが減っていない
    const lastB = checkBreak(stage, cfg, { ...s, winner: null }, "B", bBreaks[bBreaks.length - 1].cell_key).cost;
    expect(s.teams.B.spent).toBe(costB - lastB);
    expect(s.teams.B.points).toBe(50 + lastB);
  });
});

describe("相手の開拓路（初期試作では利用不可）", () => {
  // 小さな盤面：A と B の安全地帯の間に1マスのブロック
  const mini = parseStage("mini", "mini", [
    "A a . b B",
    "# # G # #",
  ]);

  it("相手が開けたマスは自陣にならない", () => {
    const s = replayRace(mini, cfg, [earn("B", 10, 1)], [brk("B", "0,2", 2)]);
    // B は (0,2) を開けて、その下のゴールに隣接したので勝ち
    expect(s.winner).toBe("B");
    const regionA = reachableRegion(mini, cfg, s.opened, "A");
    expect(regionA.has("0,2")).toBe(false);
  });

  it("設定で利用可にすると相手の開拓路も通れる", () => {
    const open: BlockRaceConfig = { ...cfg, allowOpponentPath: true };
    const s = replayRace(mini, open, [earn("B", 10, 1)], [brk("B", "0,2", 2)]);
    expect(reachableRegion(mini, open, s.opened, "A").has("0,2")).toBe(true);
  });
});
