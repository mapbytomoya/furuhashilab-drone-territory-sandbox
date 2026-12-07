// Block Race 戦略版：「自陣（自分のチーム）」の選択と、その保存。
//
// 最初に開いたときに「あなたのチームは？」を出す。選んだチームの盤面だけを操作でき、
// 相手チームの盤面は見るだけになる（ゼミのメンバーが自分のスマホで遊ぶとき用）。
// ミーティングのデモなど、1台で両チームを動かしたいときは「1台で両チームを操作する」をオンにする。
//
// 保存先はゲームの記録（出来事）とは別のキー。端末ごとの表示の設定なので、ゲームの結果には影響しない。
import type { Player, TeamId } from "../../block-race/config";
import { TEAM_IDS } from "../../block-race/config";
import { safeStorage } from "../../block-race/env";
import { SPRITES } from "../../block-race/sprites";

export const STRATEGY_PREFS_KEY = "drone-territory-block-race-strategy-prefs-v1";

export type TeamPrefs = {
  /** 自陣のチーム */
  team: TeamId;
  /** 操作する人（自陣のデモ部員） */
  player: string;
  /** デモ用：1台で両チームを操作する（オフなら相手の盤面は見るだけ） */
  bothTeams: boolean;
};

const TEAM_LABEL: Record<TeamId, string> = { A: "Team A", B: "Team B" };

export function loadPrefs(storage: Storage = safeStorage()): TeamPrefs | null {
  try {
    const raw = storage.getItem(STRATEGY_PREFS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<TeamPrefs>;
    if (p.team !== "A" && p.team !== "B") return null;
    return { team: p.team, player: typeof p.player === "string" ? p.player : "", bothTeams: p.bothTeams === true };
  } catch {
    return null;
  }
}

export function savePrefs(p: TeamPrefs, storage: Storage = safeStorage()): void {
  try {
    storage.setItem(STRATEGY_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* 保存できなくても、この画面を開いている間は選んだとおりに動く */
  }
}

export function clearPrefs(storage: Storage = safeStorage()): void {
  try {
    storage.removeItem(STRATEGY_PREFS_KEY);
  } catch {
    /* 何もしない */
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * 「あなたのチームは？」の画面を開く。チームと自分（デモ部員）を選んで「はじめる」で onDone。
 * current があれば、それを選んだ状態で開く（チームを選び直すとき）。
 */
export function openTeamPicker(
  parent: HTMLElement,
  roster: Player[],
  current: TeamPrefs | null,
  onDone: (p: TeamPrefs) => void,
): HTMLElement {
  let team: TeamId | null = current?.team ?? null;
  let player = current?.player ?? "";
  let both = current?.bothTeams ?? false;
  const el = document.createElement("div");
  el.className = "br-win brs-pick";
  parent.append(el);

  const draw = () => {
    const members = team ? roster.filter((p) => p.team === team) : [];
    if (team && !members.some((p) => p.id === player)) player = members[0]?.id ?? "";
    const cards = TEAM_IDS.map((t) => {
      const n = roster.filter((p) => p.team === t).length;
      const on = team === t;
      return `
        <button class="brs-pick-team br-team-${t}${on ? " is-on" : ""}" data-pick="${t}" aria-pressed="${on}">
          <span class="brs-pick-drone" style="background-image:${SPRITES.drone[t]}"></span>
          <b>${TEAM_LABEL[t]}</b>
          <small>${n}人</small>
        </button>`;
    }).join("");
    const chips = members.map((p) => `
      <button class="br-chip br-team-${p.team}${player === p.id ? " is-on" : ""}" data-pick-player="${p.id}" aria-pressed="${player === p.id}">${esc(p.name)}</button>`).join("");
    el.innerHTML = `
      <div class="br-win-card brs-pick-card${team ? ` br-team-${team}` : ""}" role="dialog" aria-label="自陣を選ぶ">
        <div class="brs-pick-title">あなたのチームは？</div>
        <p class="brs-pick-lead">選んだチーム（自陣）の盤面だけを操作できます。相手チームの盤面は見るだけです。</p>
        <div class="brs-pick-teams" role="group" aria-label="チーム">${cards}</div>
        ${team ? `<div class="brs-pick-sub">あなたは？</div><div class="br-chips brs-pick-people">${chips}</div>` : ""}
        <label class="br-toggle brs-pick-both"><input type="checkbox" class="brs-pick-both-input"${both ? " checked" : ""}> 1台で両チームを操作する（デモ用）</label>
        <button class="br-btn br-ok brs-pick-go"${team ? "" : " disabled"}>${team ? `${TEAM_LABEL[team]} ではじめる` : "チームを選んでください"}</button>
      </div>`;
  };

  el.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button") as HTMLElement | null;
    if (!b) return;
    if (b.dataset.pick) { team = b.dataset.pick as TeamId; draw(); return; }
    if (b.dataset.pickPlayer) { player = b.dataset.pickPlayer; draw(); return; }
    if (b.matches(".brs-pick-go") && team) {
      const p: TeamPrefs = { team, player, bothTeams: both };
      savePrefs(p);
      el.remove();
      onDone(p);
    }
  });
  el.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.matches(".brs-pick-both-input")) both = t.checked;
  });
  draw();
  return el;
}
