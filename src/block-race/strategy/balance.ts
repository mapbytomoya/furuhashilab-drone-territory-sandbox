// 戦略版のバランス検証（シミュレーション）。純粋な関数だけ。
//
// 実際のルール（従来版 engine の checkBomb：爆風が当たったブロックは、使えるポイントの範囲で全部壊れる）で
// 爆弾を置いていき、攻略のしかたごとに「何pt使って」「何個壊して」「ゴールできたか」を求める。
// そこに「チームが1日に稼ぐポイント」を仮定して、ゴールの日時と得点を計算する。
// 結果は docs/experiments/block-race-strategy.md の「バランスの検証」に載せている。
//
// 注意：最善手を全部調べるのではなく、1手ずつ良さそうな所に置く「貪欲法」。
// 実際の上手な人はもう少し効率よく攻略できる可能性がある（＝数字は目安）。
import type { TeamId } from "../config";
import type { OpenedCell, RaceState } from "../engine";
import { checkBomb, cheapestRoute, dropFor, hasReachedGoal, reachableRegion } from "../engine";
import type { CellKey, Stage } from "../stage";
import { tileAt } from "../stage";
import type { StrategyConfig } from "./config";
import { destructionScore, speedAt } from "./engine";
import type { StrategyStageDef } from "./stage";
import { boardStage } from "./stage";

const T0 = "2026-01-05T00:00:00.000Z";

export type Plan = {
  spent: number;   // 使ったポイント
  broken: number;  // 壊したブロック数
  goal: boolean;   // ゴールできたか
  dropped: number; // 拾ったポイント
  bombs: number;   // 置いた爆弾の数
};

type Pos = { opened: Record<CellKey, OpenedCell>; spent: number; broken: number; dropped: number; bombs: number; path: CellKey[] };

type Opt = { at: CellKey; cost: number; keys: CellKey[] };

/** 盤面の持ち主のチーム（出発点の基地のマスに入っている） */
function ownerOf(stage: Stage): TeamId {
  return tileAt(stage, stage.bases.A)!.team ?? "A";
}

function raceState(opened: Record<CellKey, OpenedCell>, budget: number): RaceState {
  const t = { points: budget, earned: 0, spent: 0, broken: 0, opened: 0, dropped: 0 };
  return { opened, teams: { A: t, B: t }, players: {}, winner: null, wonAt: null, winningPlayer: null, timeline: [], invalid: [] };
}

function optionsAt(stage: Stage, rules: StrategyConfig, p: Pos): Opt[] {
  const budget = rules.spendCap - p.spent;
  const region = reachableRegion(stage, rules, p.opened, ownerOf(stage));
  const st = raceState(p.opened, budget);
  const out: Opt[] = [];
  for (const at of region) {
    const c = checkBomb(stage, rules, st, ownerOf(stage), at, region);
    if (c.ok) out.push({ at, cost: c.cost, keys: c.targets.map((h) => h.key) });
  }
  return out;
}

function apply(stage: Stage, rules: StrategyConfig, seed: string, p: Pos, o: Opt): Pos {
  const opened = { ...p.opened };
  let dropped = p.dropped;
  for (const k of o.keys) {
    opened[k] = { team: ownerOf(stage), player_id: "p", at: T0 };
    dropped += dropFor(rules, seed, k, tileAt(stage, k)!.kind);
  }
  return { opened, spent: p.spent + o.cost, broken: p.broken + o.keys.length, dropped, bombs: p.bombs + 1, path: [...p.path, o.at] };
}

const reached = (stage: Stage, rules: StrategyConfig, p: Pos) => hasReachedGoal(stage, reachableRegion(stage, rules, p.opened, ownerOf(stage)));

/**
 * いちばん安くゴールを目指す（速攻型）。A* 探索で「使うポイントが最小」の爆弾の置き方を探す。
 * 見積もり（ヒューリスティック）は従来版の最安ルート（1個ずつ壊す前提の値）。
 * 爆弾は巻き添えでブロックを余分に壊すことがあるので、実際の値はこれ以上になる＝見積もりとして正しい（過大にならない）。
 * 調べる局面の数に上限があり、超えたらそこまでで一番よかったものを返す（null なら届かない）。
 */
function rush(stage: Stage, rules: StrategyConfig, seed: string, start: Pos, limit = 4000): Pos | null {
  const keyOf = (p: Pos) => Object.keys(p.opened).sort().join(";");
  const h = (p: Pos) => cheapestRoute(stage, rules, p.opened, ownerOf(stage)).cost;
  type Node = { p: Pos; f: number; rest: number };
  const open: Node[] = [{ p: start, f: start.spent + h(start), rest: h(start) }];
  const seen = new Map<string, number>([[keyOf(start), start.spent]]);
  for (let n = 0; n < limit && open.length; n++) {
    // f が最小（同じなら残りが少ない）を取り出す。局面は高々数千なので配列で十分
    let bi = 0;
    for (let i = 1; i < open.length; i++) {
      const x = open[i], y = open[bi];
      if (x.f < y.f || (x.f === y.f && x.rest < y.rest)) bi = i;
    }
    const cur = open.splice(bi, 1)[0];
    if (reached(stage, rules, cur.p)) return cur.p;
    const done = new Set<string>();
    for (const o of optionsAt(stage, rules, cur.p)) {
      const sig = [...o.keys].sort().join(";");
      if (done.has(sig)) continue; // 同じブロックが壊れる置き場所は1つだけ調べる
      done.add(sig);
      const nxt = apply(stage, rules, seed, cur.p, o);
      const k = keyOf(nxt);
      if ((seen.get(k) ?? Infinity) <= nxt.spent) continue;
      seen.set(k, nxt.spent);
      const rest = h(nxt);
      if (!Number.isFinite(rest) || nxt.spent + rest > rules.spendCap) continue;
      open.push({ p: nxt, f: nxt.spent + rest, rest });
    }
  }
  return null;
}

/**
 * 今の盤面から、爆弾を使ってゴールまで行くのに最低いくら要るか（巻き添えも含めた実際の値の目安）。
 * 使用枠の中で届かなければ null。探索の量に上限があるので、まれに実際より高めに出ることがある。
 */
export function bombGoalCost(stage: Stage, rules: StrategyConfig, opened: Record<CellKey, OpenedCell>, spent: number, limit = 1500): number | null {
  const start: Pos = { opened, spent, broken: 0, dropped: 0, bombs: 0, path: [] };
  if (reached(stage, rules, start)) return 0;
  const p = rush(stage, rules, "", start, limit);
  return p ? p.spent - spent : null;
}

/** 初期盤面から、いちばん安くゴールする爆弾の置き場所の列（テストとデモ用）。届かなければ null */
export function cheapestGoalPlan(rules: StrategyConfig, def: StrategyStageDef, team: TeamId = "A"): CellKey[] | null {
  const stage = boardStage(def, { kind: "team", team });
  return rush(stage, rules, "", { opened: {}, spent: 0, broken: 0, dropped: 0, bombs: 0, path: [] })?.path ?? null;
}

/** 決まった順に爆弾を置き直す（置けない所は飛ばす）。寄り道のあとで速攻の計画がいくらで済むかを見る */
function follow(stage: Stage, rules: StrategyConfig, seed: string, start: Pos, plan: CellKey[]): Pos {
  let p = start;
  for (const at of plan) {
    if (reached(stage, rules, p)) break;
    const o = optionsAt(stage, rules, p).find((x) => x.at === at);
    if (o) p = apply(stage, rules, seed, p, o);
  }
  return p;
}

/**
 * 攻略のしかたを1つシミュレーションする。
 * extra：ゴールの前に寄り道して壊すブロックの目標数（0 = 速攻型、大きいほど開拓型）。
 * goal=false：ゴールを目指さず、使用枠いっぱいまで壊すだけ（ゴール無視型）。
 *
 * 進め方：まず「いちばん安くゴールする置き方」（速攻の計画）を A* で1回だけ求める。
 * 寄り道は、そのあと速攻の計画をなぞってもゴールまで使用枠に収まるときだけする
 * （寄り道で先に開いたマスは計画を安くするだけで、高くはしない）。
 */
export function simulate(rules: StrategyConfig, def: StrategyStageDef, extra: number, goal = true, seed = "balance"): Plan {
  const stage = boardStage(def, { kind: "team", team: "A" });
  const start: Pos = { opened: {}, spent: 0, broken: 0, dropped: 0, bombs: 0, path: [] };
  const fast = goal ? rush(stage, rules, seed, start) : null;
  const plan = fast?.path ?? [];
  const finish = (p: Pos) => (goal ? follow(stage, rules, seed, p, plan) : p);
  let p = start;
  while (p.broken < extra || !goal) {
    // 1pt あたりの破壊数が多い順に試す
    const opts = optionsAt(stage, rules, p).sort((a, b) => b.keys.length / b.cost - a.keys.length / a.cost || a.cost - b.cost);
    let chosen: Pos | null = null;
    for (const o of opts) {
      const after = apply(stage, rules, seed, p, o);
      if (reached(stage, rules, after)) continue; // 寄り道のつもりでゴールしてしまう手は除く
      if (goal && !reached(stage, rules, finish(after))) continue;
      chosen = after;
      break;
    }
    if (!chosen) break;
    p = chosen;
  }
  if (goal) p = finish(p);
  return { spent: p.spent, broken: p.broken, goal: reached(stage, rules, p), dropped: p.dropped, bombs: p.bombs };
}

/**
 * 道を先に開けてから壊す（ゴールを選べるルール用）。
 * まず速攻の計画どおりにゴールへの道を開け、ゴールは宣言せずに、残りの使用枠で extra 個まで
 * 1pt あたりの破壊数が多い所から壊していく。ゴールの宣言は最後の爆弾のあと（＝ Speed はそこで決まる）。
 * 道が開くとゴールの周りのブロックにも手が届くので、寄り道（simulate）より効率よく壊せることがある。
 */
export function simulateOpenFirst(rules: StrategyConfig, def: StrategyStageDef, extra = Infinity, seed = "balance"): Plan {
  const stage = boardStage(def, { kind: "team", team: "A" });
  const start: Pos = { opened: {}, spent: 0, broken: 0, dropped: 0, bombs: 0, path: [] };
  const fast = rush(stage, rules, seed, start);
  if (!fast) return { spent: 0, broken: 0, goal: false, dropped: 0, bombs: 0 };
  let p = follow(stage, rules, seed, start, fast.path);
  const base = p.broken;
  while (p.broken - base < extra) {
    const opts = optionsAt(stage, rules, p).sort((a, b) => b.keys.length / b.cost - a.keys.length / a.cost || a.cost - b.cost);
    if (!opts.length) break;
    p = apply(stage, rules, seed, p, opts[0]);
  }
  return { spent: p.spent, broken: p.broken, goal: true, dropped: p.dropped, bombs: p.bombs };
}

/**
 * 1日に rate pt 稼ぐチームが、その攻略をしたときの得点。
 * 飛んで稼ぐ必要がある量 = 使った分 − 拾った分（拾ったポイントは保有に戻るので、その分は飛ばなくてよい）。
 * 期間内に稼ぎきれないときは、期間内に稼げた割合だけ壊せたものとし、ゴールは0点とする（目安）。
 */
export function scorePlan(rules: StrategyConfig, plan: Plan, ratePerDay: number, breakable: number) {
  const stageDays = rules.stageHours / 24;
  const need = Math.max(0, plan.spent - plan.dropped);
  const days = need / ratePerDay;
  const inTime = days < stageDays;
  const broken = inTime ? plan.broken : Math.floor((plan.broken * ratePerDay * stageDays) / Math.max(1, need));
  const end = new Date(Date.parse(T0) + rules.stageHours * 3600000).toISOString();
  const at = new Date(Date.parse(T0) + days * 86400000).toISOString();
  const speed = plan.goal && inTime ? speedAt(rules, { started_at: T0, ends_at: end }, at) : 0;
  const destruction = destructionScore(rules, { broken, breakable });
  return { days, inTime, broken, speed, destruction, total: speed + destruction };
}
