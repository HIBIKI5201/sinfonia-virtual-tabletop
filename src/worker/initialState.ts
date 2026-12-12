import { UNARMED } from "../shared/coc";
import type { Scenario, ScenarioActor, ScenarioScene } from "../shared/scenario";
import type { Actor, AudioState, MasterRoomState } from "../shared/types";

export function buildNpc(def: ScenarioActor): Actor {
  return {
    actorId: def.actorId,
    ownerPlayerId: null,
    name: def.name,
    avatarUrl: null,
    isNpc: true,
    isEnemy: def.isEnemy,
    stats: def.stats,
    skills: def.skills,
    weapons: def.weapons.length > 0 ? def.weapons : [UNARMED],
    hp: def.hp,
    maxHp: def.hp,
    mp: def.mp,
    san: def.san,
    startSan: def.san,
    luck: def.luck,
    mov: def.mov,
    db: def.db,
    build: def.build,
    armor: def.armor,
    statusFlags: [],
    effects: [],
    earplugs: false,
    growthChecks: [],
    reactionsThisRound: 0,
    variantId: null,
  };
}

export function buildPc(playerId: string, name: string): Actor {
  return {
    actorId: `pc_${playerId}`,
    ownerPlayerId: playerId,
    name,
    avatarUrl: null,
    isNpc: false,
    isEnemy: false,
    stats: { str: 50, con: 50, siz: 50, dex: 50, app: 50, int: 50, pow: 50, edu: 50 },
    skills: {},
    weapons: [UNARMED],
    hp: 10,
    maxHp: 10,
    mp: 10,
    san: 50,
    startSan: 50,
    luck: 50,
    mov: 8,
    db: "0",
    build: 0,
    armor: 0,
    statusFlags: [],
    effects: [],
    earplugs: false,
    growthChecks: [],
    reactionsThisRound: 0,
    variantId: null,
  };
}

export function sceneAudio(scene: ScenarioScene, volumes: AudioState["volumes"], now: number): AudioState {
  return {
    bgm: scene.bgm ? { id: scene.bgm, startedAt: now } : null,
    ambient: scene.ambient ? { id: scene.ambient, startedAt: now } : null,
    metronome: scene.metronome ? { bpm: scene.metronome, startedAt: now } : null,
    volumes,
  };
}

export function createInitialState(scenario: Scenario, now: number): MasterRoomState {
  const first = scenario.scenes[0];
  return {
    session: {
      mode: first.defaultMode,
      phase: "declaration",
      activeSceneId: first.sceneId,
      round: 1,
      activeActionId: null,
      explorationSort: "declared",
      dissonanceActive: false,
      fog: first.fog,
      audio: sceneAudio(first, { bgm: 0.6, ambient: 0.5, metronome: 0.5, se: 0.8 }, now),
      sceneBackgrounds: {},
      finalChoice: { open: false, votes: {}, result: null },
      endingId: null,
    },
    chase: null,
    actors: scenario.actors.map(buildNpc),
    tokens: scenario.tokens.map((t) => ({
      tokenId: t.tokenId,
      sceneId: t.sceneId,
      actorId: t.actorId,
      label: t.label,
      x: t.x,
      y: t.y,
      secretX: null,
      secretY: null,
      visibility: t.hidden ? { type: "gm_only" } : { type: "public" },
    })),
    actionQueue: [],
    pendings: [],
    clues: scenario.clues.map((c) => ({
      clueId: c.clueId,
      title: c.title,
      category: c.category,
      contentMarkdown: c.contentMarkdown,
      imageUrl: c.imageUrl,
      unlockedFor: first.autoUnlock.includes(c.clueId) ? { type: "public" } : { type: "gm_only" },
    })),
    logs: [],
  };
}
