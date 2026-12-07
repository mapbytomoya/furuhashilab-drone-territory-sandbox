// Block Race の端末内保存（localStorage）。
//
// 既存の陣取りの保存（"drone-territory-local"）とは別のキーに置き、互いに干渉しない。
// 持つのは「出来事」だけ（飛行ログ・ブロック破壊・ステージの開始）。
// 盤面やポイントは保存せず、毎回 engine で再生して作る（既存の LocalStore と同じ考え方）。
//
// 個人の記録を失わないために：
// - 飛行ログと破壊の出来事は、ステージをやり直しても消さない（ステージ ID を付けて残す）
// - 「新しいステージ」は、新しいステージ ID と開始時刻を足すだけ
import type { FlightRecord } from "../flightlog/types";
import { BLOCK_RACE_CONFIG, DEMO_ROSTER } from "./config";
import type { BlockRaceConfig, Player, TeamId } from "./config";
import type { BreakEvent } from "./engine";
import type { RaceLog } from "./points";
import { newId, safeStorage } from "./env";
import { recordIssue } from "./diagnostics";

export const STORAGE_KEY = "drone-territory-block-race-v1";

export type StageRun = {
  id: string;
  stage_id: string;
  started_at: string;
  /** 各チームのドローン（爆弾を置く役）がいるマス。表示用で、ルールの判定には使わない */
  drones?: Partial<Record<TeamId, string>>;
};

export type RaceData = {
  roster: Player[];
  logs: RaceLog[];
  breaks: (BreakEvent & { run_id: string })[];
  runs: StageRun[];
};

type Clock = () => Date;

export type AddResult = { ok: true } | { ok: false; reason: "duplicate" | "overlap" | "unknown_player" };



export class RaceStore {
  private clock: Clock;
  private lastMs = 0;

  constructor(
    private storage: Storage = safeStorage(),
    private config: BlockRaceConfig = BLOCK_RACE_CONFIG,
    clock?: Clock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** 出来事の順番が入れ替わらないよう、同じミリ秒でも必ず進む時刻を返す */
  private now(): string {
    const ms = Math.max(this.clock().getTime(), this.lastMs + 1);
    this.lastMs = ms;
    return new Date(ms).toISOString();
  }

  load(): RaceData {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (raw) {
        const d = JSON.parse(raw) as RaceData;
        if (d.runs?.length) return d;
      }
    } catch {
      /* 壊れていたら作り直す */
    }
    // 初回は作った内容をすぐ保存する（ステージ ID が読み込みのたびに変わらないように）
    const d = this.fresh();
    // 初回の保存に失敗しても遊べるようにする（理由は動作チェックで見せる）
    try {
      this.save(d);
    } catch (e) {
      recordIssue("storage", `保存できませんでした：${e instanceof Error ? e.message : String(e)}`);
    }
    return d;
  }

  private fresh(): RaceData {
    return {
      roster: DEMO_ROSTER.map((p) => ({ ...p })),
      logs: [],
      breaks: [],
      runs: [{ id: newId(), stage_id: this.config.stageId, started_at: this.now() }],
    };
  }

  /** 保存。失敗したら例外（呼んだ側で「保存できなかった」と知らせる） */
  private save(d: RaceData): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(d));
  }

  currentRun(d: RaceData = this.load()): StageRun {
    return d.runs[d.runs.length - 1];
  }

  /**
   * デモ用：その人が m 分飛んだことにする。
   * 1日の上限（既存ルール）に引っかからないよう、その人のデモ飛行は1件ごとに1日ずつ前の日付にする。
   * 登録時刻（created_at）は今なので、今のステージのポイントとして数えられる。
   */
  addDemoFlight(playerId: string, minutes: number): AddResult {
    const d = this.load();
    const p = d.roster.find((x) => x.id === playerId);
    if (!p) return { ok: false, reason: "unknown_player" };
    const nth = d.logs.filter((l) => l.user_id === playerId && l.demo).length;
    const start = new Date(this.clock().getTime() - (nth + 1) * 24 * 3600 * 1000);
    start.setUTCHours(1, 0, 0, 0); // 日本時間の午前10時ごろ
    const end = new Date(start.getTime() + minutes * 60 * 1000);
    d.logs.push({
      id: newId(),
      user_id: p.id,
      team_id: p.team,
      file_sha256: `demo-${newId()}`,
      started_at: start.toISOString(),
      ended_at: end.toISOString(),
      duration_sec: minutes * 60,
      created_at: this.now(),
      demo: true,
    });
    this.save(d);
    return { ok: true };
  }

  /** 既存の飛行ログ解析（src/flightlog）で読んだ記録を登録する。重複・時間の重なりは既存と同じ基準で弾く */
  addFlightRecord(playerId: string, record: FlightRecord): AddResult {
    const d = this.load();
    const p = d.roster.find((x) => x.id === playerId);
    if (!p) return { ok: false, reason: "unknown_player" };
    const active = d.logs.filter((l) => !l.voided_at);
    if (active.some((l) => l.file_sha256 === record.file_sha256)) return { ok: false, reason: "duplicate" };
    const overlap = active
      .filter((l) => l.user_id === p.id)
      .some((l) => record.started_at < l.ended_at && record.ended_at > l.started_at);
    if (overlap) return { ok: false, reason: "overlap" };
    d.logs.push({
      id: newId(),
      user_id: p.id,
      team_id: p.team,
      file_sha256: record.file_sha256,
      started_at: record.started_at,
      ended_at: record.ended_at,
      duration_sec: record.duration_sec,
      created_at: this.now(),
    });
    this.save(d);
    return { ok: true };
  }

  /** ブロック破壊の出来事を1件保存する。可否はエンジンの再生で判定する（既存の claim と同じ方式） */
  addBreak(playerId: string, team: TeamId, cellKey: string): void {
    const d = this.load();
    d.breaks.push({
      id: newId(),
      run_id: this.currentRun(d).id,
      player_id: playerId,
      team_id: team,
      cell_key: cellKey,
      created_at: this.now(),
    });
    this.save(d);
  }

  /** 爆弾を置いた出来事を1件保存する。何が壊れるかはエンジンの再生で決まる */
  addBomb(playerId: string, team: TeamId, cellKey: string): void {
    const d = this.load();
    d.breaks.push({
      id: newId(),
      run_id: this.currentRun(d).id,
      player_id: playerId,
      team_id: team,
      cell_key: cellKey,
      created_at: this.now(),
      kind: "bomb",
    });
    this.save(d);
  }

  /** ドローンの位置を覚えておく（画面を開き直しても同じ場所から） */
  setDrone(team: TeamId, cellKey: string): void {
    const d = this.load();
    const run = this.currentRun(d);
    run.drones = { ...run.drones, [team]: cellKey };
    this.save(d);
  }

  /** 新しいステージを始める。飛行ログ・破壊の記録（個人の記録）は消さない */
  startNewRun(): void {
    const d = this.load();
    d.runs.push({ id: newId(), stage_id: this.config.stageId, started_at: this.now() });
    this.save(d);
  }

  /** デモのデータをすべて消す（個人の記録も消える） */
  wipe(): void {
    this.storage.removeItem(STORAGE_KEY);
  }
}
