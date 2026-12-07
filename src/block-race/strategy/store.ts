// 戦略版の端末内保存（localStorage）。
//
// 従来の Block Race（"drone-territory-block-race-v1"）・陣取り（"drone-territory-local"）とは別のキー。
// 持つのは「出来事」だけ：飛行ログ・盤面への操作（爆弾・ゴールの宣言）・ステージの開始・デモの時間送り。
// 盤面・ポイント・破壊数・得点は保存せず、毎回再生して作る。
//
// - ステージには開始時点のルール（rules）を丸ごと写して持つ。あとで設定ファイルを変えても、
//   過去のステージの得点は変わらない
// - デモの「時間を進める」は clock_skips に残し、そのステージは demo_time = true にする
//   （実際の競技成績と区別するため）
import type { FlightRecord } from "../../flightlog/types";
import { DEMO_ROSTER } from "../config";
import type { Player } from "../config";
import type { RaceLog } from "../points";
import { newId, safeStorage } from "../env";
import { recordIssue } from "../diagnostics";
import { STRATEGY_CONFIG } from "./config";
import type { StrategyConfig } from "./config";
import type { StrategyAction } from "./engine";
import type { BoardOwner } from "./stage";
import { boardId } from "./stage";

export const STRATEGY_STORAGE_KEY = "drone-territory-block-race-strategy-v1";

export type StrategyRun = {
  id: string;
  stage_id: string;
  started_at: string;
  ends_at: string;
  /** ステージ開始時点のルール（設定ファイルを後で変えても、このステージはこの値で計算する） */
  rules: StrategyConfig;
  /** デモの時間送りを使ったステージか（実際の競技成績ではない） */
  demo_time?: boolean;
  /** 各盤面のドローンのいるマス（表示用。ルールの判定には使わない）。キーは boardId */
  drones?: Record<string, string>;
};

export type BoardAction = StrategyAction & { run_id: string; board_id: string };

export type ClockSkip = { id: string; hours: number; real_at: string; run_id: string };

export type StrategyData = {
  version: 1;
  roster: Player[];
  logs: RaceLog[];
  actions: BoardAction[];
  runs: StrategyRun[];
  clock_skips: ClockSkip[];
};

export type AddResult = { ok: true } | { ok: false; reason: "duplicate" | "overlap" | "unknown_player" };

type Clock = () => Date;


const HOUR = 3600 * 1000;

export class StrategyStore {
  private clock: Clock;
  private lastMs = 0;

  constructor(
    private storage: Storage = safeStorage(),
    private config: StrategyConfig = STRATEGY_CONFIG,
    clock?: Clock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** デモで進めた時間（ミリ秒） */
  private skipMs(d: StrategyData): number {
    return d.clock_skips.reduce((s, k) => s + k.hours * HOUR, 0);
  }

  /** ゲームの「今」（実際の時刻＋デモで進めた時間）。同じミリ秒でも必ず進む */
  now(d: StrategyData = this.load()): string {
    const ms = Math.max(this.clock().getTime() + this.skipMs(d), this.lastMs + 1);
    this.lastMs = ms;
    return new Date(ms).toISOString();
  }

  /** 表示用の「今」（時刻を進めない） */
  peekNow(d: StrategyData = this.load()): string {
    return new Date(Math.max(this.clock().getTime() + this.skipMs(d), this.lastMs)).toISOString();
  }

  load(): StrategyData {
    try {
      const raw = this.storage.getItem(STRATEGY_STORAGE_KEY);
      if (raw) {
        const d = JSON.parse(raw) as StrategyData;
        if (d.version === 1 && d.runs?.length) return d;
      }
    } catch {
      /* 壊れていたら作り直す */
    }
    const d: StrategyData = { version: 1, roster: DEMO_ROSTER.map((p) => ({ ...p })), logs: [], actions: [], runs: [], clock_skips: [] };
    d.runs.push(this.newRun(d));
    // 初回の保存に失敗しても遊べるようにする（理由は動作チェックで見せる）
    try {
      this.save(d);
    } catch (e) {
      recordIssue("storage", `保存できませんでした：${e instanceof Error ? e.message : String(e)}`);
    }
    return d;
  }

  private newRun(d: StrategyData): StrategyRun {
    const started = this.now(d);
    const rules: StrategyConfig = JSON.parse(JSON.stringify(this.config));
    return {
      id: newId(),
      stage_id: rules.stageId,
      started_at: started,
      ends_at: new Date(Date.parse(started) + rules.stageHours * HOUR).toISOString(),
      rules,
    };
  }

  private save(d: StrategyData): void {
    this.storage.setItem(STRATEGY_STORAGE_KEY, JSON.stringify(d));
  }

  currentRun(d: StrategyData = this.load()): StrategyRun {
    return d.runs[d.runs.length - 1];
  }

  /** デモ用：その人が m 分飛んだことにする（その人が飛んでいない日の日付にして、1日の上限を避ける） */
  addDemoFlight(playerId: string, minutes: number): AddResult {
    const d = this.load();
    const p = d.roster.find((x) => x.id === playerId);
    if (!p) return { ok: false, reason: "unknown_player" };
    // その人がまだ飛んでいない日（日本時間）を、今から1日ずつさかのぼって探す。
    // 1件ごとに n 日前にするだけだと、デモの時間送りの後で前の飛行と同じ日になり、
    // 1日の上限で削られてしまうため（ポイントが入らないように見える）
    const dayOf = (iso: string) => new Date(Date.parse(iso) + 9 * HOUR).toISOString().slice(0, 10);
    const used = new Set(d.logs.filter((l) => l.user_id === playerId && !l.voided_at).map((l) => dayOf(l.started_at)));
    const start = new Date(this.peekNow(d));
    start.setUTCHours(1, 0, 0, 0);
    do start.setTime(start.getTime() - 24 * HOUR); while (used.has(dayOf(start.toISOString())));
    d.logs.push({
      id: newId(), user_id: p.id, team_id: p.team, file_sha256: `demo-${newId()}`,
      started_at: start.toISOString(), ended_at: new Date(start.getTime() + minutes * 60000).toISOString(),
      duration_sec: minutes * 60, created_at: this.now(d), demo: true,
    });
    this.save(d);
    return { ok: true };
  }

  /** 飛行ログファイルの記録を登録する（重複・時間の重なりは従来版・既存と同じ基準） */
  addFlightRecord(playerId: string, record: FlightRecord): AddResult {
    const d = this.load();
    const p = d.roster.find((x) => x.id === playerId);
    if (!p) return { ok: false, reason: "unknown_player" };
    const active = d.logs.filter((l) => !l.voided_at);
    if (active.some((l) => l.file_sha256 === record.file_sha256)) return { ok: false, reason: "duplicate" };
    if (active.filter((l) => l.user_id === p.id).some((l) => record.started_at < l.ended_at && record.ended_at > l.started_at)) {
      return { ok: false, reason: "overlap" };
    }
    d.logs.push({
      id: newId(), user_id: p.id, team_id: p.team, file_sha256: record.file_sha256,
      started_at: record.started_at, ended_at: record.ended_at, duration_sec: record.duration_sec, created_at: this.now(d),
    });
    this.save(d);
    return { ok: true };
  }

  /** 盤面に爆弾を置いた出来事を1件保存する。何が壊れるかは再生で決まる */
  addBomb(playerId: string, owner: BoardOwner, cellKey: string): void {
    const d = this.load();
    d.actions.push({
      id: newId(), run_id: this.currentRun(d).id, board_id: boardId(owner),
      player_id: playerId, team_id: owner.team, cell_key: cellKey, created_at: this.now(d), kind: "bomb",
    });
    this.save(d);
  }

  /** ゴールを宣言した出来事を1件保存する（道が開いているかは再生で確かめる） */
  addGoal(playerId: string, owner: BoardOwner, cellKey: string): void {
    const d = this.load();
    d.actions.push({
      id: newId(), run_id: this.currentRun(d).id, board_id: boardId(owner),
      player_id: playerId, team_id: owner.team, cell_key: cellKey, created_at: this.now(d), kind: "goal",
    });
    this.save(d);
  }

  setDrone(owner: BoardOwner, cellKey: string): void {
    const d = this.load();
    const run = this.currentRun(d);
    run.drones = { ...run.drones, [boardId(owner)]: cellKey };
    this.save(d);
  }

  /** デモ用：時間を進める。そのステージは「デモ（時間操作あり）」になる */
  skipTime(hours: number): void {
    const d = this.load();
    const run = this.currentRun(d);
    d.clock_skips.push({ id: newId(), hours, real_at: this.clock().toISOString(), run_id: run.id });
    run.demo_time = true;
    this.save(d);
  }

  /** デモ用：ステージの終了時刻まで時間を進める（ステージ終了のシミュレーション） */
  skipToEnd(): number {
    const d = this.load();
    const left = Date.parse(this.currentRun(d).ends_at) - Date.parse(this.peekNow(d));
    if (left <= 0) return 0;
    const hours = left / HOUR + 1 / 60; // 終了時刻ちょうどを1分だけ越える
    this.skipTime(hours);
    return hours;
  }

  /** 新しいステージ（両チームに同じ初期盤面）。飛行ログ・操作の記録は消さない */
  startNewRun(): void {
    const d = this.load();
    d.runs.push(this.newRun(d));
    this.save(d);
  }

  /** 戦略版のデモデータだけを消す（従来版・陣取りのデータは消さない） */
  wipe(): void {
    this.storage.removeItem(STRATEGY_STORAGE_KEY);
    // デモで進めた時刻を覚えたままだと、次のステージが未来から始まり、飛行が数えられなくなる
    this.lastMs = 0;
  }
}

