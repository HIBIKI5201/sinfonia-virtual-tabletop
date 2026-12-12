import { getSkillValue } from "../../shared/coc";
import type { ScenarioChase } from "../../shared/scenario";
import type { Actor, ChaseParticipant, ChaseState, CheckResult, EscortMode } from "../../shared/types";
import { makeCheck, type Rng } from "./dice";

export interface NamedCheck {
  actorId: string;
  check: CheckResult;
}

/** 開始時の CON ロール: イクストリーム以上 +1 / 成功 0 / 失敗 -1 */
export function conModifier(check: CheckResult): -1 | 0 | 1 {
  if (!check.success) return -1;
  return check.level === "extreme" || check.level === "critical" ? 1 : 0;
}

export function routeOf(chase: ChaseState, def: ScenarioChase) {
  return def.routes.find((r) => r.id === chase.routeId) ?? null;
}

export function goalSpot(def: ScenarioChase): number {
  return Math.max(...def.spots.map((s) => s.index));
}

/** 自分の移動アクションを持つ参加者か（運ばれている・置いていかれた護衛対象は持たない） */
export function isActive(chase: ChaseState, p: ChaseParticipant): boolean {
  return !chase.escort || p.actorId !== chase.escort.actorId || chase.escort.mode === "walk";
}

/** MOV と移動アクション数を計算し直す。移動アクション = 1 +（自分の MOV − 最も遅い参加者の MOV） */
export function recompute(chase: ChaseState, actors: Actor[], def: ScenarioChase): ChaseState {
  const byId = new Map(actors.map((a) => [a.actorId, a]));
  const route = routeOf(chase, def);
  const escort = chase.escort;
  const penalty = (id: string) =>
    escort?.mode === "carry" && escort.carriers.includes(id) && !route?.ignoreCarryPenalty ? 1 : 0;

  const moved = chase.participants.map((p) => ({
    ...p,
    mov: Math.max(1, (byId.get(p.actorId)?.mov ?? 8) + p.conMod - penalty(p.actorId)),
  }));
  const slowest = Math.min(...moved.filter((p) => isActive(chase, p)).map((p) => p.mov));
  const carried = escort !== null && (escort.mode === "carry" || escort.mode === "support");
  const carrierSpots = carried ? moved.filter((p) => escort.carriers.includes(p.actorId)).map((p) => p.spot) : [];
  return {
    ...chase,
    participants: moved.map((p) => {
      if (isActive(chase, p)) return { ...p, actions: 1 + p.mov - slowest };
      return { ...p, actions: 0, spot: carrierSpots.length > 0 ? Math.min(...carrierSpots) : p.spot };
    }),
  };
}

export function actionsLeft(p: ChaseParticipant): number {
  return p.stun > 0 ? 0 : Math.max(0, p.actions - p.loss - p.used);
}

export function validateEscort(mode: EscortMode, carriers: string[]): void {
  if (mode === "carry" && carriers.length !== 1) throw new Error("背負う・支える担当者を1人選んでください。");
  if (mode === "support" && carriers.length !== 2) throw new Error("支える担当者を2人選んでください。");
}

/** ラウンド開始処理。追手の濃霧チェックと、発作による移動アクション減を適用する */
export function beginRound(
  chase: ChaseState,
  actors: Actor[],
  def: ScenarioChase,
  rng: Rng
): { chase: ChaseState; fogChecks: NamedCheck[] } {
  const byId = new Map(actors.map((a) => [a.actorId, a]));
  const fogChecks: NamedCheck[] = [];
  const skillName = def.pursuerFogSkill;
  const participants = chase.participants.map((p) => {
    const actor = byId.get(p.actorId);
    if (!actor) return { ...p, loss: 0 };
    if (p.side === "runner") {
      return { ...p, loss: actor.effects.filter((e) => e.kind === "chase_action").length };
    }
    const check = makeCheck({ kind: "chase", skillName, value: getSkillValue(actor, skillName) }, rng);
    fogChecks.push({ actorId: p.actorId, check });
    return { ...p, loss: check.success ? 0 : 1 };
  });
  return { chase: recompute({ ...chase, participants }, actors, def), fogChecks };
}

export function startChase(
  input: { runnerIds: string[]; pursuerIds: string[]; escortPresent: boolean },
  actors: Actor[],
  def: ScenarioChase,
  rng: Rng
): { chase: ChaseState; conChecks: NamedCheck[] } {
  const byId = new Map(actors.map((a) => [a.actorId, a]));
  const conChecks: NamedCheck[] = [];
  const join = (actorId: string, side: "runner" | "pursuer"): ChaseParticipant => {
    const actor = byId.get(actorId);
    if (!actor) throw new Error("チェイス参加者が見つかりません。");
    const check = makeCheck({ kind: "con", skillName: "CON", value: actor.stats.con }, rng);
    conChecks.push({ actorId, check });
    return {
      actorId,
      side,
      conMod: conModifier(check),
      spot: side === "runner" ? def.runnerStart : def.pursuerStart,
      mov: actor.mov,
      actions: 1,
      used: 0,
      loss: 0,
      stun: 0,
    };
  };
  const runnerIds = [...new Set(input.runnerIds)].filter((id) => id !== def.escortActorId);
  const pursuerIds = [...new Set(input.pursuerIds)].filter((id) => !runnerIds.includes(id));
  if (runnerIds.length === 0) throw new Error("逃走側の探索者を選んでください。");
  if (pursuerIds.length === 0) throw new Error("追手を選んでください。");
  const chase: ChaseState = {
    round: 1,
    participants: [
      ...runnerIds.map((id) => join(id, "runner")),
      ...(input.escortPresent ? [join(def.escortActorId, "runner")] : []),
      ...pursuerIds.map((id) => join(id, "pursuer")),
    ],
    escort: input.escortPresent ? { actorId: def.escortActorId, mode: "walk", carriers: [] } : null,
    routeId: null,
    strikeMode: "auto",
    eventFired: false,
    goalReached: false,
  };
  return { chase: recompute(chase, actors, def), conChecks };
}

/** 次ラウンドへ。使いすぎた移動アクションは借りとして持ち越す */
export function advanceRound(chase: ChaseState): ChaseState {
  return {
    ...chase,
    round: chase.round + 1,
    participants: chase.participants.map((p) => ({
      ...p,
      used: Math.max(0, p.used - Math.max(0, p.actions - p.loss)),
      loss: 0,
      stun: Math.max(0, p.stun - 1),
    })),
  };
}

/** 追手に1ラウンド分の行動を失わせる。このラウンドですでに動いた追手は次ラウンドを失う */
export function stunPursuers(chase: ChaseState): ChaseState {
  return {
    ...chase,
    participants: chase.participants.map((p) =>
      p.side === "pursuer" ? { ...p, stun: Math.max(p.stun, p.used > 0 ? 2 : 1) } : p
    ),
  };
}

export function pushBackPursuers(chase: ChaseState): ChaseState {
  return {
    ...chase,
    participants: chase.participants.map((p) =>
      p.side === "pursuer" ? { ...p, spot: Math.max(0, p.spot - 1) } : p
    ),
  };
}

export function updateParticipant(
  chase: ChaseState,
  actorId: string,
  patch: Partial<ChaseParticipant>
): ChaseState {
  return {
    ...chase,
    participants: chase.participants.map((p) => (p.actorId === actorId ? { ...p, ...patch } : p)),
  };
}

/** 逃走側の全員がゴールしたか（運ばれている・置いていった護衛対象と行動不能者は除く） */
export function allRunnersFinished(
  chase: ChaseState,
  def: ScenarioChase,
  isDown: (actorId: string) => boolean
): boolean {
  const goal = goalSpot(def);
  const runners = chase.participants.filter(
    (p) => p.side === "runner" && isActive(chase, p) && !isDown(p.actorId)
  );
  return runners.length > 0 && runners.every((p) => p.spot >= goal);
}
