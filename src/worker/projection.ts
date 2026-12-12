import type { Scenario } from "../shared/scenario";
import type {
  ActionQueueItem,
  ActionView,
  Actor,
  ActorView,
  ChaseState,
  ChaseView,
  ClientAttachment,
  MasterRoomState,
  ProjectedRoomState,
  SceneView,
  Token,
  Visibility,
} from "../shared/types";

export function canView(visibility: Visibility, viewer: ClientAttachment): boolean {
  if (viewer.role === "gm" || visibility.type === "public") return true;
  return visibility.type === "allow" && visibility.playerIds.includes(viewer.playerId);
}

function projectToken(token: Token, viewer: ClientAttachment, owned: Set<string>): Token | null {
  if (viewer.role === "gm") return token;
  const isOwner = token.actorId !== null && owned.has(token.actorId);
  if (!isOwner && !canView(token.visibility, viewer)) return null;
  // 誰に見せているかという情報自体も PL には渡さない
  const base = { ...token, visibility: { type: "public" } as const };
  return isOwner ? base : { ...base, secretX: null, secretY: null };
}

function projectActor(actor: Actor, viewer: ClientAttachment, visibleActorIds: Set<string>): ActorView | null {
  const full = viewer.role === "gm" || actor.ownerPlayerId === viewer.playerId;
  if (!full && actor.isNpc && !visibleActorIds.has(actor.actorId)) return null;
  return {
    actorId: actor.actorId,
    ownerPlayerId: actor.ownerPlayerId,
    name: actor.name,
    avatarUrl: actor.avatarUrl,
    isNpc: actor.isNpc,
    isEnemy: actor.isEnemy,
    statusFlags: actor.statusFlags,
    vitals:
      full || !actor.isNpc
        ? {
            hp: actor.hp,
            maxHp: actor.maxHp,
            mp: actor.mp,
            san: actor.san,
            luck: actor.luck,
            mov: actor.mov,
            dex: actor.stats.dex,
          }
        : null,
    detail: full ? actor : null,
  };
}

/**
 * 予約フェーズ: 他人の予約は「誰が準備できたか」だけ。秘匿かどうかも伏せる。GM 側の予約は存在ごと隠す。
 * 解決フェーズ: 公開行動は開示し、秘匿行動は存在ごと除外する。
 */
function projectAction(
  item: ActionQueueItem,
  phase: MasterRoomState["session"]["phase"],
  viewer: ClientAttachment
): ActionView | null {
  const base = {
    actionId: item.actionId,
    actorId: item.actorId,
    displayName: item.displayName,
    status: item.status,
  };
  if (viewer.role === "gm" || item.playerId === viewer.playerId) return { ...base, isMasked: false, detail: item };
  if (phase === "declaration") return item.playerId === "gm" ? null : { ...base, isMasked: true, detail: null };
  return item.isSecret ? null : { ...base, isMasked: false, detail: item };
}

function projectScene(master: MasterRoomState, scenario: Scenario): SceneView {
  const scene =
    scenario.scenes.find((s) => s.sceneId === master.session.activeSceneId) ?? scenario.scenes[0];
  return {
    sceneId: scene.sceneId,
    code: scene.code,
    title: scene.title,
    subtitle: scene.subtitle,
    location: scene.location,
    background: scene.background,
    backgroundUrl: master.session.sceneBackgrounds[scene.sceneId] ?? null,
    pins: scene.pins.map(({ pinId, label, x, y, skills }) => ({ pinId, label, x, y, skills })),
  };
}

function projectChase(chase: ChaseState, scenario: Scenario, viewer: ClientAttachment): ChaseView {
  const isGm = viewer.role === "gm";
  return {
    ...chase,
    // 追手の内部値（MOV・足止め残りなど）は GM だけに見せる
    participants: chase.participants.map((p) =>
      isGm || p.side === "runner" ? p : { ...p, conMod: 0, mov: 0, actions: 0, used: 0, loss: 0, stun: 0 }
    ),
    spots: scenario.chase.spots.map((s) => ({
      index: s.index,
      name: s.name,
      description: s.description,
      skills: s.obstacle?.skills ?? [],
      danger: s.danger,
      branches: s.branches.map(({ id, label, skills }) => ({ id, label, skills })),
    })),
    routes: scenario.chase.routes.map(({ id, label, description }) => ({ id, label, description })),
  };
}

/** 真の状態を閲覧者ごとに絞り込む。権限のない情報は送信内容に一切含めない */
export function filterStateFor(
  master: MasterRoomState,
  viewer: ClientAttachment,
  scenario: Scenario,
  connected: ClientAttachment[]
): ProjectedRoomState {
  const isGm = viewer.role === "gm";
  const { session } = master;
  const owned = new Set(master.actors.filter((a) => a.ownerPlayerId === viewer.playerId).map((a) => a.actorId));

  const tokens = master.tokens
    .filter((t) => t.sceneId === null || t.sceneId === session.activeSceneId)
    .map((t) => projectToken(t, viewer, owned))
    .filter((t) => t !== null);
  const visibleActorIds = new Set(tokens.map((t) => t.actorId).filter((id) => id !== null));
  for (const p of master.chase?.participants ?? []) visibleActorIds.add(p.actorId);

  const pendings = master.pendings.filter((p) => isGm || p.playerId === viewer.playerId);
  const nameOf = new Map(master.actors.map((a) => [a.actorId, a.name]));
  const waitingFor = master.pendings
    .filter((p) => !p.secret && p.playerId !== viewer.playerId)
    .map((p) => (p.playerId === "gm" ? "GM" : (nameOf.get(p.actorId) ?? "")));

  const actionQueue = master.actionQueue
    .filter((a) => a.round === session.round)
    .map((a) => projectAction(a, session.phase, viewer))
    .filter((a) => a !== null);
  const activeVisible = actionQueue.some((a) => a.actionId === session.activeActionId);

  const choice = session.finalChoice;
  const ownVotes = choice.votes[viewer.playerId];
  return {
    viewer,
    scenarioTitle: scenario.title,
    session: {
      ...session,
      activeActionId: activeVisible ? session.activeActionId : null,
      sceneBackgrounds: isGm ? session.sceneBackgrounds : {},
      finalChoice: isGm ? choice : { ...choice, votes: ownVotes ? { [viewer.playerId]: ownVotes } : {} },
    },
    scene: projectScene(master, scenario),
    chase: master.chase ? projectChase(master.chase, scenario, viewer) : null,
    actors: master.actors.map((a) => projectActor(a, viewer, visibleActorIds)).filter((a) => a !== null),
    tokens,
    actionQueue,
    pendings,
    waitingFor: [...new Set(waitingFor)],
    clues: master.clues
      .filter((c) => canView(c.unlockedFor, viewer))
      .map((c) => (isGm ? c : { ...c, unlockedFor: { type: "public" } })),
    logs: master.logs
      .filter((l) => canView(l.visibility, viewer))
      .slice(-120)
      .map((l) => (isGm || l.visibility.type === "public" ? l : { ...l, visibility: { type: "allow", playerIds: [viewer.playerId] } })),
    connected,
    choiceItems: isGm || choice.open || choice.result ? scenario.finalChoice : [],
    countermeasureKnown: master.clues.some(
      (c) => c.clueId === scenario.dissonance.countermeasureClueId && canView(c.unlockedFor, viewer)
    ),
  };
}
