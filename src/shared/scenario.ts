import type { ActorStats, CheckKind, Cutin, Weapon } from "./types";

/** シナリオ JSON の型。本文は scenario/*.json に置き、Worker だけが読み込む */
export interface Scenario {
  id: string;
  title: string;
  scenes: ScenarioScene[];
  actors: ScenarioActor[];
  tokens: ScenarioToken[];
  clues: ScenarioClue[];
  macros: ScenarioMacro[];
  dissonance: ScenarioDissonance;
  chase: ScenarioChase;
  finalChoice: { id: string; label: string }[];
  endings: ScenarioEnding[];
}

export interface ScenarioScene {
  sceneId: string;
  code: string;
  title: string;
  subtitle: string;
  location: string;
  background: string;
  defaultMode: "exploration" | "combat" | "chase";
  fog: number;
  bgm: string | null;
  ambient: string | null;
  metronome: number | null;
  /** シーン切替と同時に全員へ公開する資料 */
  autoUnlock: string[];
  clueIds: string[];
  macroIds: string[];
  pins: { pinId: string; label: string; x: number; y: number; skills: string[]; gmNote: string }[];
  gmNotes: string[];
}

export interface ScenarioActor {
  actorId: string;
  name: string;
  isEnemy: boolean;
  stats: ActorStats;
  skills: Record<string, number>;
  weapons: Weapon[];
  hp: number;
  mp: number;
  san: number;
  luck: number;
  mov: number;
  db: string;
  build: number;
  armor: number;
  variants: { id: string; label: string; hp: number; mov: number; statusFlags: string[] }[];
}

export interface ScenarioToken {
  tokenId: string;
  sceneId: string;
  actorId: string;
  label: string;
  x: number;
  y: number;
  hidden: boolean;
}

export interface ScenarioClue {
  clueId: string;
  title: string;
  category: "handout" | "clue";
  contentMarkdown: string;
  imageUrl: string | null;
  gmNote: string;
}

export type MacroStep =
  | { at: number; kind: "silence"; ms: number }
  | { at: number; kind: "se"; id: string }
  | { at: number; kind: "cutin"; cutin: Cutin }
  | { at: number; kind: "shake"; ms: number }
  | { at: number; kind: "bgm"; id: string | null }
  | { at: number; kind: "ambient"; id: string | null }
  | { at: number; kind: "metronome"; bpm: number | null }
  | { at: number; kind: "san"; lossSuccess: string; lossFail: string; reason: string };

export interface ScenarioMacro {
  macroId: string;
  label: string;
  steps: MacroStep[];
}

export interface DissonanceRow {
  roll: number;
  name: string;
  description: string;
  kind: "penalty" | "bonus" | "chase_action" | "san";
  skills: string[];
  luckCostToClear: number | null;
  conAfter: boolean;
}

export interface ScenarioDissonance {
  name: string;
  normalLoss: string;
  maxLoss: string;
  /** 耳栓・逆位相ノイズを解禁する資料 */
  countermeasureClueId: string;
  counterSkills: string[];
  table: DissonanceRow[];
}

export interface ChaseBranch {
  id: string;
  label: string;
  skills: string[];
  onSuccess: "none" | "push_back";
  onFail: "delay" | "gunfire";
}

export interface ScenarioChaseSpot {
  index: number;
  name: string;
  description: string;
  /** PL には伏せる説明 */
  gmNote: string;
  danger: boolean;
  /** barrier: 失敗すると通れない / hazard: 通れるが移動アクションを余分に 1 消費 */
  obstacle: { type: "barrier" | "hazard"; skills: string[] } | null;
  branches: ChaseBranch[];
}

export interface ScenarioChase {
  sceneId: string;
  nextSceneId: string;
  runnerStart: number;
  pursuerStart: number;
  pursuerIds: string[];
  escortActorId: string;
  /** 追手が毎ラウンド振る技能。失敗すると移動アクション -1 */
  pursuerFogSkill: string;
  eventSpot: number;
  eventMacroId: string;
  strikeMacroId: string;
  spots: ScenarioChaseSpot[];
  routes: {
    id: string;
    label: string;
    description: string;
    /** 全障害物でこの技能も使えるようにする */
    extraSkills: string[];
    /** 護衛対象が同行しているときの初期リード */
    escortLead: number;
    ignoreCarryPenalty: boolean;
    failGunfire: boolean;
  }[];
}

export interface ScenarioEnding {
  endingId: string;
  label: string;
  cutin: Cutin;
  sanRecovery: string | null;
  escortBonus: string | null;
  bgm: string | null;
  ambient: string | null;
}

/** 幸運消費・プッシュロールの可否（CoC 第7版） */
export const CHECK_RULES: Record<CheckKind, { luck: boolean; push: boolean }> = {
  skill: { luck: true, push: true },
  combat: { luck: true, push: false },
  chase: { luck: true, push: false },
  dissonance: { luck: true, push: false },
  luck: { luck: false, push: false },
  san: { luck: false, push: false },
  con: { luck: false, push: false },
};
