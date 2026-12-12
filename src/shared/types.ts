import type { ParsedIacharaActor } from "./iacharaParser";
import type { Scenario } from "./scenario";

export type Role = "gm" | "pl";
export type SessionMode = "exploration" | "combat" | "chase";
export type RoundPhase = "declaration" | "resolution";

export type Visibility =
  | { type: "public" }
  | { type: "gm_only" }
  | { type: "allow"; playerIds: string[] };

export interface ClientAttachment {
  role: Role;
  playerId: string;
  displayName: string;
}

// ---------- 判定 ----------
export type SuccessLevel = "critical" | "extreme" | "hard" | "regular" | "failure" | "fumble";
export type Difficulty = "regular" | "hard" | "extreme";
/** 判定の種別。幸運消費・プッシュの可否はこの種別で決まる */
export type CheckKind = "skill" | "combat" | "chase" | "dissonance" | "luck" | "san" | "con";

export interface CheckResult {
  kind: CheckKind;
  skillName: string;
  value: number;
  difficulty: Difficulty;
  target: number;
  bonus: number;
  tens: number[];
  units: number;
  roll: number;
  level: SuccessLevel;
  success: boolean;
  pushed: boolean;
  luckSpent: number;
}

// ---------- キャラクター ----------
export interface ActorStats {
  str: number;
  con: number;
  siz: number;
  dex: number;
  app: number;
  int: number;
  pow: number;
  edu: number;
}

export interface Weapon {
  name: string;
  skill: string;
  damage: string;
  firearm: boolean;
  /** 貫通武器か（イクストリーム成功時: 最大値＋ダメージロール） */
  impale: boolean;
}

/** 一時的な発作などで付く補正 */
export interface ActorEffect {
  id: string;
  name: string;
  description: string;
  kind: "penalty" | "bonus" | "chase_action";
  /** 対象技能。空配列なら全技能 */
  skills: string[];
  /** 残り回数。null はラウンド終了まで */
  uses: number | null;
  luckCostToClear: number | null;
  conAfter: boolean;
}

export interface Actor {
  actorId: string;
  ownerPlayerId: string | null;
  name: string;
  avatarUrl: string | null;
  isNpc: boolean;
  isEnemy: boolean;
  stats: ActorStats;
  skills: Record<string, number>;
  weapons: Weapon[];
  hp: number;
  maxHp: number;
  mp: number;
  san: number;
  startSan: number;
  luck: number;
  mov: number;
  db: string;
  build: number;
  armor: number;
  statusFlags: string[];
  effects: ActorEffect[];
  earplugs: boolean;
  /** 成功して成長チェックが付いた技能 */
  growthChecks: string[];
  /** このラウンドで反撃・回避した回数（2回目以降の近接攻撃はボーナスダイス） */
  reactionsThisRound: number;
  variantId: string | null;
}

/** 他人に見せるキャラクター情報。detail は GM と本人だけに入る */
export interface ActorView {
  actorId: string;
  ownerPlayerId: string | null;
  name: string;
  avatarUrl: string | null;
  isNpc: boolean;
  isEnemy: boolean;
  statusFlags: string[];
  vitals: { hp: number; maxHp: number; mp: number; san: number; luck: number; mov: number; dex: number } | null;
  detail: Actor | null;
}

export interface Token {
  tokenId: string;
  /** null はどのシーンにも表示（探索者コマ） */
  sceneId: string | null;
  actorId: string | null;
  label: string;
  x: number;
  y: number;
  /** 秘匿移動中の真の座標（GM と本人だけに届く） */
  secretX: number | null;
  secretY: number | null;
  visibility: Visibility;
}

// ---------- 行動キュー ----------
export type ActionType =
  | "move"
  | "secret_move"
  | "investigate"
  | "skill"
  | "attack"
  | "chase_move"
  | "counter_noise"
  | "item"
  | "other";

export type ActionStatus = "queued" | "locked" | "resolved" | "cancelled";

export interface ActionPayload {
  summary: string;
  skillName?: string;
  difficulty?: Difficulty;
  bonus?: number;
  targetId?: string;
  weaponIndex?: number;
  x?: number;
  y?: number;
  steps?: number;
  branchId?: string;
  hasFirearmReady?: boolean;
}

export interface ActionQueueItem {
  actionId: string;
  round: number;
  order: number;
  actorId: string;
  playerId: string;
  displayName: string;
  actionType: ActionType;
  payload: ActionPayload;
  isSecret: boolean;
  priorityScore: number;
  status: ActionStatus;
  resultText: string | null;
}

export interface ActionView {
  actionId: string;
  actorId: string;
  displayName: string;
  status: ActionStatus;
  isMasked: boolean;
  /** 伏せている間は null */
  detail: ActionQueueItem | null;
}

// ---------- 割り込み ----------
export type Reaction = "fight_back" | "dodge" | "none";

export interface AttackContext {
  actionId: string;
  attackerId: string;
  defenderId: string;
  weapon: Weapon;
  bonus: number;
  reaction: Reaction | null;
  attackCheck: CheckResult | null;
  defenseCheck: CheckResult | null;
  attackSettled: boolean;
  defenseSettled: boolean;
}

export type CheckContext =
  | { t: "adhoc"; secret: boolean }
  | { t: "queue"; actionId: string }
  | { t: "attack"; side: "attack" | "defense"; attack: AttackContext }
  | { t: "hazard"; actionId: string; stepsLeft: number; branchId: string | null }
  | { t: "dissonance"; output: "normal" | "max" }
  | { t: "counter"; actionId: string };

export interface PendingBase {
  id: string;
  /** 回答すべきプレイヤー。"gm" は GM */
  playerId: string;
  actorId: string;
  actionId: string | null;
  secret: boolean;
}

export type Pending =
  | (PendingBase & {
      kind: "roll";
      check: CheckResult;
      luckCost: number | null;
      canPush: boolean;
      ctx: CheckContext;
    })
  | (PendingBase & { kind: "reaction"; attack: AttackContext; attackerName: string; options: Reaction[] })
  | (PendingBase & { kind: "san"; reason: string; lossSuccess: string; lossFail: string; notBefore: number })
  | (PendingBase & { kind: "gunfire"; stepsLeft: number; branchId: string | null; text: string })
  | (PendingBase & { kind: "reselect"; reason: string });

// ---------- チェイス ----------
export interface ChaseParticipant {
  actorId: string;
  side: "runner" | "pursuer";
  conMod: -1 | 0 | 1;
  spot: number;
  mov: number;
  actions: number;
  used: number;
  /** ラウンド限定の移動アクション減（濃霧・発作など） */
  loss: number;
  stun: number;
}

export type EscortMode = "walk" | "carry" | "support" | "left";

export interface ChaseState {
  round: number;
  participants: ChaseParticipant[];
  escort: { actorId: string; mode: EscortMode; carriers: string[] } | null;
  routeId: string | null;
  /** 中間イベント後の足止めを自動で付けるか、能動行動の成功時だけにするか */
  strikeMode: "auto" | "on_success";
  eventFired: boolean;
  goalReached: boolean;
}

// ---------- 演出 ----------
export type CutinKind = "title" | "radio" | "glitch" | "apparition" | "flash" | "ending";

export interface Cutin {
  kind: CutinKind;
  title?: string;
  subtitle?: string;
  ms: number;
}

export type FxStep =
  | { at: number; kind: "silence"; ms: number }
  | { at: number; kind: "se"; id: string }
  | { at: number; kind: "cutin"; cutin: Cutin }
  | { at: number; kind: "shake"; ms: number };

export interface FxSequence {
  id: string;
  /** サーバー時刻（ms）。この時刻を 0 として steps を再生する */
  startAt: number;
  steps: FxStep[];
}

export interface AudioState {
  bgm: { id: string; startedAt: number } | null;
  ambient: { id: string; startedAt: number } | null;
  metronome: { bpm: number; startedAt: number } | null;
  volumes: { bgm: number; ambient: number; metronome: number; se: number };
}

// ---------- セッション ----------
export interface ClueItem {
  clueId: string;
  title: string;
  category: "handout" | "clue";
  contentMarkdown: string;
  imageUrl: string | null;
  unlockedFor: Visibility;
}

export interface LogEntry {
  logId: string;
  createdAt: number;
  senderName: string;
  type: "system" | "chat" | "dice" | "action" | "secret";
  message: string;
  check?: CheckResult;
  visibility: Visibility;
}

export type Vote = "keep" | "discard";

export interface FinalChoiceState {
  open: boolean;
  votes: Record<string, Record<string, Vote>>;
  result: Record<string, Vote> | null;
}

export interface SessionState {
  mode: SessionMode;
  phase: RoundPhase;
  activeSceneId: string;
  round: number;
  activeActionId: string | null;
  explorationSort: "declared" | "dex";
  dissonanceActive: boolean;
  fog: number;
  audio: AudioState;
  sceneBackgrounds: Record<string, string>;
  finalChoice: FinalChoiceState;
  endingId: string | null;
}

export interface PlayerRecord {
  playerId: string;
  name: string;
}

export interface MasterRoomState {
  session: SessionState;
  chase: ChaseState | null;
  actors: Actor[];
  tokens: Token[];
  actionQueue: ActionQueueItem[];
  pendings: Pending[];
  clues: ClueItem[];
  logs: LogEntry[];
}

export interface SceneView {
  sceneId: string;
  code: string;
  title: string;
  subtitle: string;
  location: string;
  background: string;
  backgroundUrl: string | null;
  pins: { pinId: string; label: string; x: number; y: number; skills: string[] }[];
}

export interface ChaseView extends ChaseState {
  spots: {
    index: number;
    name: string;
    description: string;
    skills: string[];
    danger: boolean;
    branches: { id: string; label: string; skills: string[] }[];
  }[];
  routes: { id: string; label: string; description: string }[];
}

export interface ProjectedRoomState {
  viewer: ClientAttachment;
  scenarioTitle: string;
  session: SessionState;
  scene: SceneView;
  chase: ChaseView | null;
  actors: ActorView[];
  tokens: Token[];
  actionQueue: ActionView[];
  pendings: Pending[];
  /** 回答待ちの相手（本人以外にも名前だけ見せる） */
  waitingFor: string[];
  clues: ClueItem[];
  logs: LogEntry[];
  connected: ClientAttachment[];
  choiceItems: { id: string; label: string }[];
  countermeasureKnown: boolean;
}

// ---------- プロトコル ----------
export type ActorPatch = Partial<
  Pick<
    Actor,
    "name" | "hp" | "maxHp" | "mp" | "san" | "luck" | "mov" | "db" | "armor" | "statusFlags" | "skills" | "weapons"
  >
>;

export type ClientMessage =
  | { type: "scene:switch"; sceneId: string }
  | { type: "session:set_mode"; mode: SessionMode }
  | { type: "session:set_sort"; sort: "declared" | "dex" }
  | { type: "session:set_fog"; fog: number }
  | { type: "actor:import_iachara"; actorId: string; data: ParsedIacharaActor }
  | { type: "actor:patch"; actorId: string; patch: ActorPatch }
  | { type: "actor:variant"; actorId: string; variantId: string | null }
  | { type: "actor:earplugs"; actorId: string; on: boolean }
  | { type: "actor:clear_effect"; actorId: string; effectId: string; payLuck: boolean }
  | { type: "actor:damage"; actorId: string; amount: number; ignoreArmor: boolean }
  | { type: "token:move"; tokenId: string; x: number; y: number; isSecretMove?: boolean }
  | { type: "token:reveal"; tokenId: string }
  | { type: "token:set_visibility"; tokenId: string; visibility: Visibility }
  | { type: "roll:skill"; actorId: string; skillName: string; difficulty: Difficulty; bonus: number; secret: boolean }
  | { type: "roll:expr"; expr: string; secret: boolean }
  | { type: "san:request"; actorIds: string[]; lossSuccess: string; lossFail: string; reason: string }
  | { type: "action:reserve"; actorId: string; actionType: ActionType; payload: ActionPayload; isSecret: boolean }
  | { type: "action:revise"; pendingId: string; actionType: ActionType; payload: ActionPayload }
  | { type: "action:lock"; actionId: string }
  | { type: "action:unlock"; actionId: string }
  | { type: "action:withdraw"; actionId: string }
  | { type: "action:begin_resolution" }
  | { type: "action:resolve_next"; resultText?: string; cancelCurrent?: boolean }
  | { type: "action:request_reselect"; reason: string }
  | { type: "action:reorder"; orderedActionIds: string[] }
  | { type: "action:next_round" }
  | { type: "pending:roll"; pendingId: string; choice: "luck" | "push" | "accept" }
  | { type: "pending:reaction"; pendingId: string; reaction: Reaction }
  | { type: "pending:san"; pendingId: string }
  | { type: "pending:gunfire"; pendingId: string; choice: "cover" | "risk" }
  | { type: "pending:cancel"; pendingId: string }
  | { type: "dissonance:fire"; output: "normal" | "max" }
  | { type: "dissonance:stop" }
  | { type: "chase:start"; runnerIds: string[]; pursuerIds: string[]; escortPresent: boolean }
  | { type: "chase:end" }
  | { type: "chase:escort"; mode: EscortMode; carriers: string[] }
  | { type: "chase:route"; routeId: string | null }
  | { type: "chase:strike_mode"; mode: "auto" | "on_success" }
  | { type: "chase:strike" }
  | { type: "chase:set_spot"; actorId: string; spot: number }
  | { type: "chase:pursuers_move" }
  | { type: "clue:unlock"; clueId: string; visibility: Visibility }
  | { type: "chat:send"; message: string; isSecretToGm?: boolean }
  | { type: "audio:set"; channel: "bgm" | "ambient"; id: string | null }
  | { type: "audio:metronome"; bpm: number | null }
  | { type: "audio:volume"; channel: keyof AudioState["volumes"]; value: number }
  | { type: "fx:se"; id: string }
  | { type: "fx:macro"; macroId: string }
  | { type: "fx:silence"; ms: number; thenSe?: string }
  | { type: "choice:open"; open: boolean }
  | { type: "choice:vote"; itemId: string; vote: Vote }
  | { type: "choice:finalize" }
  | { type: "ending:apply"; endingId: string; escortSurvived: boolean }
  | { type: "player:remove"; playerId: string }
  | { type: "room:reset" };

export type ServerMessage =
  | { type: "state:sync"; state: ProjectedRoomState; serverNow: number }
  | { type: "gm:scenario"; scenario: Scenario; players: PlayerRecord[] }
  | { type: "fx"; fx: FxSequence; serverNow: number }
  | { type: "error"; message: string };
