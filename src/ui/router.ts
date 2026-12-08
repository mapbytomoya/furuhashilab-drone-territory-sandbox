// 画面の切り替え（ルーター）。
// URL のハッシュ（例 #/home）で画面を切り替える。ハッシュを書き換えると履歴に積まれるので、
// iPhone Safari の戻るジェスチャーで1つ前の画面に戻れる。
//
// 各画面は src/ui/screens/<画面ID>.ts に置き、mount(root, ctx) と unmount() を持つ形にそろえる。
// 純粋な判定（起動時の行き先・ハッシュ解析）は router-core.ts にある。
import { getMe } from "../store/me";
import { isPagesDemo } from "../block-race/env";
import { decideStartScreen, pagesDemoRedirect, parseHash } from "./router-core";
import type { ScreenId } from "./router-core";

import * as intro from "./screens/intro";
import * as team from "./screens/team";
import * as name from "./screens/name";
import * as home from "./screens/home";
import * as register from "./screens/register";
import * as menu from "./screens/menu";
import * as howto from "./screens/howto";
import * as statsMe from "./screens/stats-me";
import * as statsTeam from "./screens/stats-team";
import * as statsHistory from "./screens/stats-history";
import * as blockRace from "./screens/block-race";
import * as blockRaceStrategy from "./screens/block-race-strategy";

export type { ScreenId } from "./router-core";

// 画面に渡す道具。画面はこれを使って別の画面へ移る。
// query は "#/name?edit" のようにモードを添える用途（省略時はハッシュに付けない）。
export type RouterContext = {
  navigate(id: ScreenId, query?: string): void;
  back(): void;
};

// 各画面ファイルがそろえる形。
export type ScreenModule = {
  mount(root: HTMLElement, ctx: RouterContext): void | Promise<void>;
  unmount(): void;
};

const SCREENS: Record<ScreenId, ScreenModule> = {
  intro,
  team,
  name,
  home,
  register,
  menu,
  howto,
  "stats-me": statsMe,
  "stats-team": statsTeam,
  "stats-history": statsHistory,
  "block-race": blockRace,
  "block-race-strategy": blockRaceStrategy,
};

/** ルーターを起動して最初の画面を描く。 */
export function startRouter(root: HTMLElement): void {
  let current: ScreenModule | null = null;

  const ctx: RouterContext = {
    navigate(id: ScreenId, query?: string) {
      // ハッシュを書き換えると hashchange が発火し、履歴にも積まれる（戻るで戻れる）
      location.hash = query ? `#/${id}?${query}` : `#/${id}`;
    },
    back() {
      history.back();
    },
  };

  async function render(id: ScreenId): Promise<void> {
    if (current) current.unmount();
    root.replaceChildren();
    current = SCREENS[id];
    await current.mount(root, ctx);
  }

  function routeFromHash(): void {
    const id = parseHash(location.hash);
    // Block Race だけの公開版：ログインの無い場所なので、陣取りの画面へは行かせず戦略版を開く
    const demoTo = isPagesDemo() ? pagesDemoRedirect(id) : null;
    if (demoTo) {
      location.replace(`#/${demoTo}`);
      return;
    }
    if (!id) {
      // ハッシュが無い／不正なら、起動時の行き先に置き換える（履歴は増やさない）
      const start = decideStartScreen(getMe());
      location.replace(`#/${start}`);
      return;
    }
    void render(id);
  }

  window.addEventListener("hashchange", routeFromHash);
  routeFromHash();
}
