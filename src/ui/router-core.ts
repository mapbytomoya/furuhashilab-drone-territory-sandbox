// ルーターの純粋な部分（画面モジュールを import しないので、単体テストから軽く読める）。
import type { MemberInfo } from "../store/me";

export type ScreenId =
  | "intro"
  | "team"
  | "name"
  | "home"
  | "register"
  | "menu"
  | "howto"
  | "stats-me"
  | "stats-team"
  | "stats-history"
  // 実験モード（experiment/block-race）。既存の陣取りとは独立した画面。
  | "block-race"
  // 実験モードの改良版（experiment/block-race-strategy）。チーム別の同一盤面・使用枠・総合得点
  | "block-race-strategy";

export const SCREEN_IDS: ScreenId[] = [
  "intro",
  "team",
  "name",
  "home",
  "register",
  "menu",
  "howto",
  "stats-me",
  "stats-team",
  "stats-history",
  "block-race",
  "block-race-strategy",
];

/**
 * 起動時の行き先を決める。
 * - メンバー情報がまだない → intro
 * - チームだけ決めて名前がまだ → name（閉じても name から再開できる）
 * - 名前まで決まっている → home
 */
export function decideStartScreen(me: MemberInfo | null): ScreenId {
  if (!me) return "intro";
  if (!me.display_name) return "name";
  return "home";
}

/**
 * ハッシュ（"#/home" など）から画面 ID を取り出す。該当しなければ null。
 * "#/name?edit" のようにクエリが付くことがあるので、"?" 以降は切り落としてから照合する。
 */
export function parseHash(hash: string): ScreenId | null {
  const id = hash.split("?")[0].replace(/^#\/?/, "");
  return (SCREEN_IDS as string[]).includes(id) ? (id as ScreenId) : null;
}

/** ハッシュのクエリ（"?" 以降）を取り出す。画面のモード切り替え（例：name の変更用）に使う。 */
export function parseHashQuery(hash: string): string {
  const q = hash.split("?")[1];
  return q ?? "";
}
