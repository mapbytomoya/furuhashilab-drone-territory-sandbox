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
  checkBomb, checkBreak, cheapestRoute, dropFor, hasReachedGoal, pointRanking, reachableRegion, replayRace, shortestRoute,
} from "../src/block-race/engine";
import { allKeys, isPointSymmetric, parseStage, tileAt } from "../src/block-race/stage";
import { classicStage as stage } from "../src/block-race/stages/classic";

// 決まった点数を確かめるテストでは、ドロップ（たまに出るポイント）を切っておく
const cfg: BlockRaceConfig = { ...BLOCK_RACE_CONFIG, dropChance: 0 };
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
function bomb(team: TeamId, key: string, n: number, player = team === "A" ? "a1" : "b1"): BreakEvent {
  return { ...brk(team, key, n, player), kind: "bomb" };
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

describe("爆弾（ドローンが置いて、上下左右のブロックを壊す）", () => {
  it("安全地帯に置くと、隣のブロックが壊れてポイントが減る", () => {
    // (0,1) の隣：左＝基地、右＝レンガ(0,2)、下＝壁(1,1)
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [bomb("A", "0,1", 2)]);
    expect(s.invalid).toEqual([]);
    expect(s.opened["0,2"].team).toBe("A");
    expect(s.teams.A.points).toBe(100 - BRICK);
    expect(s.teams.A.broken).toBe(1);
  });

  it("爆風が2方向に当たれば2つ壊れる", () => {
    // (0,2) を開けてから (0,2) に置く：右(0,3)・下(1,2) がレンガ
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [bomb("A", "0,1", 2), bomb("A", "0,2", 3)]);
    expect(s.opened["0,3"]).toBeDefined();
    expect(s.opened["1,2"]).toBeDefined();
    expect(s.teams.A.points).toBe(100 - 3 * BRICK);
  });

  it("ポイントが全部には足りないときは、足りる分だけ壊し、残りは壊れない", () => {
    const s = replayRace(stage, cfg, [earn("A", BRICK, 1), earn("A", BRICK + 2, 3)], [bomb("A", "0,1", 2), bomb("A", "0,2", 4)]);
    expect(s.invalid).toEqual([]);
    const opened = ["0,3", "1,2"].filter((k) => s.opened[k]);
    expect(opened).toHaveLength(1);
    expect(s.teams.A.points).toBe(2);
  });

  it("ポイントが1つ分も足りなければ置けず、ポイントも減らない", () => {
    const s = replayRace(stage, cfg, [earn("A", BRICK - 2, 1)], [bomb("A", "0,1", 2)]);
    expect(s.invalid[0].reason).toBe("insufficient_points");
    expect(s.teams.A.points).toBe(BRICK - 2);
    expect(checkBomb(stage, cfg, s, "A", "0,1").shortfall).toBe(2);
  });

  it("自陣の外（ブロックの上・相手の陣地）には置けない", () => {
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [bomb("A", "0,3", 2), bomb("A", stage.bases.B, 3)]);
    expect(s.invalid.map((x) => x.reason)).toEqual(["not_in_region", "not_in_region"]);
    expect(s.teams.A.points).toBe(100);
  });

  it("爆風の届く範囲にブロックがなければ置けない（基地の上は隣が安全地帯だけ）", () => {
    const s = replayRace(stage, cfg, [earn("A", 100, 1)], [bomb("A", stage.bases.A, 2)]);
    expect(s.invalid[0].reason).toBe("no_target");
  });

  it("壊せない壁には爆風が当たっても壊れない", () => {
    const check = checkBomb(stage, cfg, replayRace(stage, cfg, [earn("A", 100, 1)], []), "A", "0,1");
    expect(check.hits.map((h) => h.key)).toEqual(["0,2"]); // 下の壁(1,1)は含まれない
  });

  it("火力（bombRange）を上げると、通れるマスを越えて遠くのブロックに届く", () => {
    const far: BlockRaceConfig = { ...cfg, bombRange: 2 };
    const check = checkBomb(stage, far, replayRace(stage, far, [earn("A", 100, 1)], []), "A", stage.bases.A);
    expect(check.hits.map((h) => h.key).sort()).toEqual(["0,2", "2,0"]);
  });

  it("爆弾でゴールまでの道を開けたら勝ち。決着後の爆弾は無効", () => {
    const mini = parseStage("mini", "mini", ["A a . b B", "# # G # #"]);
    const s = replayRace(mini, cfg, [earn("A", 10, 1), earn("B", 10, 1)], [bomb("A", "0,1", 2), bomb("B", "0,3", 3)]);
    expect(s.winner).toBe("A");
    expect(s.winningPlayer).toBe("a1");
    expect(s.invalid.map((x) => x.reason)).toEqual(["game_over"]);
    expect(s.teams.B.points).toBe(10);
  });
});

describe("ポイントのドロップ", () => {
  it("同じ種とマスなら毎回同じ結果（再生しても変わらない）", () => {
    const c = { ...cfg, dropChance: 0.5 };
    const a = allKeys(stage).map((k) => dropFor(c, "seed-1", k, "brick"));
    const b = allKeys(stage).map((k) => dropFor(c, "seed-1", k, "brick"));
    expect(a).toEqual(b);
    // 種が変わると出る場所も変わる
    expect(allKeys(stage).map((k) => dropFor(c, "seed-2", k, "brick"))).not.toEqual(a);
  });

  it("出る割合はおおよそ dropChance のとおり", () => {
    const c = { ...cfg, dropChance: 0.25 };
    let hit = 0;
    let n = 0;
    for (let i = 0; i < 20; i++) for (const k of allKeys(stage)) { n++; if (dropFor(c, `s${i}`, k, "brick") > 0) hit++; }
    expect(hit / n).toBeGreaterThan(0.18);
    expect(hit / n).toBeLessThan(0.32);
  });

  it("出たポイントは壊したチームに入り、壊した人の「拾った」に記録される", () => {
    const always: BlockRaceConfig = { ...cfg, dropChance: 1 };
    const s = replayRace(stage, always, [earn("A", 20, 1, "a2")], [bomb("A", "0,1", 2, "a3")], DEMO_ROSTER, "seed");
    expect(s.teams.A.points).toBe(20 - BRICK + always.dropPoints.brick);
    expect(s.teams.A.dropped).toBe(always.dropPoints.brick);
    expect(s.players.a3.picked).toBe(always.dropPoints.brick);
    expect(s.players.a2.picked).toBe(0);
  });

  it("ブロックではないマスからは出ない", () => {
    expect(dropFor({ ...cfg, dropChance: 1 }, "s", "0,0", "grass")).toBe(0);
  });
});

describe("ポイント獲得ランキング", () => {
  it("飛行で稼いだ分＋拾った分の多い順", () => {
    const always: BlockRaceConfig = { ...cfg, dropChance: 1 };
    const s = replayRace(stage, always, [earn("A", 10, 1, "a1"), earn("B", 11, 1, "b1")], [bomb("A", "0,1", 2, "a1")], DEMO_ROSTER, "seed");
    const r = pointRanking(s, DEMO_ROSTER);
    expect(r).toHaveLength(DEMO_ROSTER.length);
    expect(r[0].player.id).toBe("a1"); // 10 + 拾った 2 = 12 > 11
    expect(r[0].total).toBe(10 + always.dropPoints.brick);
    expect(r[1].player.id).toBe("b1");
  });
});
