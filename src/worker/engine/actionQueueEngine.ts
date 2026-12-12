import { getSkillValue } from "../../shared/coc";
import type { ActionQueueItem, Actor, SessionMode } from "../../shared/types";

/** DEX が基本。戦闘・チェイスで銃器を構えていれば +50 */
export function priorityScore(actor: Actor, mode: SessionMode, firearmReady: boolean): number {
  return actor.stats.dex + (mode !== "exploration" && firearmReady ? 50 : 0);
}

function tieBreakSkill(item: ActionQueueItem, actor: Actor | undefined): number {
  if (!actor) return 0;
  const skill =
    item.actionType === "attack"
      ? actor.weapons[item.payload.weaponIndex ?? 0]?.skill
      : item.payload.skillName;
  return skill ? getSkillValue(actor, skill) : 0;
}

/** 優先度降順 → 技能値降順 → PC優先 → 宣言順。探索で「宣言順」設定なら宣言順のみ */
export function sortForResolution(
  items: ActionQueueItem[],
  actors: Actor[],
  mode: SessionMode,
  explorationSort: "declared" | "dex"
): ActionQueueItem[] {
  const byId = new Map(actors.map((a) => [a.actorId, a]));
  return items
    .map((i) => (i.status === "queued" ? { ...i, status: "locked" as const } : i))
    .sort((a, b) => {
      if (mode === "exploration" && explorationSort === "declared") return a.order - b.order;
      const actorA = byId.get(a.actorId);
      const actorB = byId.get(b.actorId);
      return (
        b.priorityScore - a.priorityScore ||
        tieBreakSkill(b, actorB) - tieBreakSkill(a, actorA) ||
        Number(actorA?.isNpc ?? true) - Number(actorB?.isNpc ?? true) ||
        a.order - b.order
      );
    });
}

export function nextLocked(items: ActionQueueItem[]): ActionQueueItem | null {
  return items.find((i) => i.status === "locked") ?? null;
}
