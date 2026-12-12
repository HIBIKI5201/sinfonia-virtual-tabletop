import {
  DIFFICULTY_LABELS,
  LEVEL_LABELS,
  REACTION_LABELS,
  UNARMED,
  getSkillValue,
  isStatName,
  normalizeSkillName,
} from "../shared/coc";
import type { Scenario } from "../shared/scenario";
import type {
  ActionQueueItem,
  Actor,
  AttackContext,
  ChaseState,
  CheckContext,
  CheckKind,
  CheckResult,
  ClientAttachment,
  ClientMessage,
  Difficulty,
  FxSequence,
  FxStep,
  LogEntry,
  MasterRoomState,
  Pending,
  Reaction,
  SessionState,
  Token,
  Visibility,
  Vote,
} from "../shared/types";
import { nextLocked, priorityScore, sortForResolution } from "./engine/actionQueueEngine";
import * as chaseEngine from "./engine/chaseEngine";
import { applyDamage, isIncapacitated, resolveMelee, rollDamage } from "./engine/combatEngine";
import { canPush, die, luckCost, makeCheck, rollDice, spendLuck, type Rng } from "./engine/dice";
import { applyDissonanceFailure, consumeEffects } from "./engine/dissonanceEngine";
import { addFlag, sanCheck } from "./engine/sanity";
import { buildNpc, buildPc, createInitialState, sceneAudio } from "./initialState";
import { canView } from "./projection";
import * as v from "./validate";

const PUBLIC: Visibility = { type: "public" };
const GM_ONLY: Visibility = { type: "gm_only" };
/** クライアントが受け取ってから再生を始めるまでの余裕 */
const FX_LEAD_MS = 400;
const MAX_LOGS = 300;
const NO_GROWTH = ["信用", "クトゥルフ神話"];

export interface GameDeps {
  scenario: Scenario;
  rng: Rng;
  now: () => number;
  newId: () => string;
  /** 接続中の PL。全員の予約確定を検知するために使う */
  connectedPlayerIds: () => string[];
}

type Sender = ClientAttachment;
type PendingInput = Pending extends infer P ? (P extends Pending ? Omit<P, "id"> : never) : never;

/**
 * 盤面の真の状態を変更する唯一の場所。I/O を持たないので単体テストできる。
 * 途中で例外を投げることがあるため、呼び出し側は状態のコピーを渡すこと。
 */
export class Game {
  readonly fx: FxSequence[] = [];

  constructor(
    public state: MasterRoomState,
    private readonly deps: GameDeps
  ) {}

  // ---------- 基本操作 ----------

  private get session(): SessionState {
    return this.state.session;
  }

  private findActor(actorId: string): Actor {
    const actor = this.state.actors.find((a) => a.actorId === actorId);
    if (!actor) throw new Error("対象キャラクターが見つかりません。");
    return actor;
  }

  private saveActor(actor: Actor): Actor {
    this.state.actors = this.state.actors.map((a) => (a.actorId === actor.actorId ? actor : a));
    return actor;
  }

  private findToken(tokenId: string): Token {
    const token = this.state.tokens.find((t) => t.tokenId === tokenId);
    if (!token) throw new Error("コマが見つかりません。");
    return token;
  }

  private saveToken(token: Token): void {
    this.state.tokens = this.state.tokens.map((t) => (t.tokenId === token.tokenId ? token : t));
  }

  private findAction(actionId: string): ActionQueueItem {
    const item = this.state.actionQueue.find((i) => i.actionId === actionId);
    if (!item) throw new Error("予約が見つかりません。");
    return item;
  }

  private saveAction(item: ActionQueueItem): void {
    this.state.actionQueue = this.state.actionQueue.map((i) => (i.actionId === item.actionId ? item : i));
  }

  private get pcs(): Actor[] {
    return this.state.actors.filter((a) => a.ownerPlayerId !== null);
  }

  private ownerOf(actor: Actor): string {
    return actor.ownerPlayerId ?? "gm";
  }

  private requireGm(sender: Sender): void {
    if (sender.role !== "gm") throw new Error("GM権限が必要です。");
  }

  private requireControl(sender: Sender, actor: Actor): void {
    if (sender.role !== "gm" && actor.ownerPlayerId !== sender.playerId) {
      throw new Error("自分の探索者だけ操作できます。");
    }
  }

  private requireChase(): ChaseState {
    if (!this.state.chase) throw new Error("チェイスが始まっていません。");
    return this.state.chase;
  }

  /** 秘匿情報の公開範囲。GM は常に閲覧できる */
  private privateTo(...playerIds: string[]): Visibility {
    const ids = [...new Set(playerIds)].filter((id) => id !== "gm");
    return ids.length > 0 ? { type: "allow", playerIds: ids } : GM_ONLY;
  }

  private visibilityOf(item: ActionQueueItem, ...others: string[]): Visibility {
    return item.isSecret ? this.privateTo(item.playerId, ...others) : PUBLIC;
  }

  log(message: string, options: Partial<Pick<LogEntry, "type" | "senderName" | "visibility" | "check" | "createdAt">> = {}): void {
    this.state.logs.push({
      logId: this.deps.newId(),
      // 未来の時刻を入れると、クライアントはその時刻まで表示しない（演出の先バレ防止）
      createdAt: options.createdAt ?? this.deps.now(),
      senderName: options.senderName ?? "SYSTEM",
      type: options.type ?? "system",
      message,
      ...(options.check ? { check: options.check } : {}),
      visibility: options.visibility ?? PUBLIC,
    });
    if (this.state.logs.length > MAX_LOGS) this.state.logs = this.state.logs.slice(-MAX_LOGS);
  }

  private addPending(input: PendingInput): void {
    this.state.pendings.push({ ...input, id: this.deps.newId() } as Pending);
  }

  private takePending<K extends Pending["kind"]>(
    sender: Sender,
    pendingId: string,
    kind: K
  ): Extract<Pending, { kind: K }> {
    const pending = this.state.pendings.find((p) => p.id === pendingId);
    if (!pending || pending.kind !== kind) throw new Error("この選択はすでに処理されています。");
    if (sender.role !== "gm" && pending.playerId !== sender.playerId) {
      throw new Error("この選択に回答する権限がありません。");
    }
    this.state.pendings = this.state.pendings.filter((p) => p.id !== pendingId);
    return pending as Extract<Pending, { kind: K }>;
  }

  private playFx(steps: FxStep[], offset = 0): void {
    if (steps.length === 0) return;
    this.fx.push({ id: this.deps.newId(), startAt: this.deps.now() + FX_LEAD_MS + offset, steps });
  }

  // ---------- プレイヤー ----------

  addPlayer(playerId: string, name: string): void {
    if (this.state.actors.some((a) => a.ownerPlayerId === playerId)) return;
    const pc = buildPc(playerId, name);
    const index = this.pcs.length;
    this.state.actors.push(pc);
    this.state.tokens.push({
      tokenId: `tok_${playerId}`,
      sceneId: null,
      actorId: pc.actorId,
      label: name,
      x: 34 + index * 8,
      y: 68,
      secretX: null,
      secretY: null,
      visibility: PUBLIC,
    });
    this.log(`${name} が参加しました。`);
  }

  removePlayer(playerId: string): void {
    const ids = new Set(this.state.actors.filter((a) => a.ownerPlayerId === playerId).map((a) => a.actorId));
    this.state.actors = this.state.actors.filter((a) => !ids.has(a.actorId));
    this.state.tokens = this.state.tokens.filter((t) => !t.actorId || !ids.has(t.actorId));
    this.state.actionQueue = this.state.actionQueue.filter((i) => !ids.has(i.actorId));
    const involves = (p: Pending) => {
      const attack = p.kind === "reaction" ? p.attack : p.kind === "roll" && p.ctx.t === "attack" ? p.ctx.attack : null;
      return ids.has(p.actorId) || (attack !== null && (ids.has(attack.attackerId) || ids.has(attack.defenderId)));
    };
    this.state.pendings = this.state.pendings.filter((p) => p.playerId !== playerId && !involves(p));
    if (this.state.chase) {
      const chase = this.state.chase;
      const participants = chase.participants.filter((p) => !ids.has(p.actorId));
      const carriers = chase.escort?.carriers.filter((id) => !ids.has(id)) ?? [];
      const escort =
        chase.escort && carriers.length !== chase.escort.carriers.length
          ? { ...chase.escort, mode: "walk" as const, carriers: [] }
          : chase.escort;
      this.state.chase = participants.some((p) => p.side === "runner")
        ? chaseEngine.recompute({ ...chase, participants, escort }, this.state.actors, this.deps.scenario.chase)
        : null;
    }
    this.syncActiveAction();
  }

  // ---------- 判定 ----------

  /** 発作の補正を反映して判定し、ログに残す */
  private check(
    actorId: string,
    skillName: string,
    kind: CheckKind,
    options: { difficulty?: Difficulty; bonus?: number; pushed?: boolean; visibility?: Visibility } = {}
  ): CheckResult {
    const source = this.findActor(actorId);
    const effects = consumeEffects(source, skillName);
    this.saveActor(effects.actor);
    const check = makeCheck(
      {
        kind,
        skillName,
        value: getSkillValue(source, skillName),
        difficulty: options.difficulty,
        bonus: (options.bonus ?? 0) + effects.bonus,
        pushed: options.pushed,
      },
      this.deps.rng
    );
    const visibility = options.visibility ?? PUBLIC;
    const applied = effects.applied.length > 0 ? `（${effects.applied.map((e) => e.name).join("・")}）` : "";
    this.log(`${describeCheck(check)}${applied}`, {
      type: visibility.type === "public" ? "dice" : "secret",
      senderName: source.name,
      visibility,
      check,
    });
    if (effects.applied.some((e) => e.conAfter)) this.fatigueCheck(actorId, visibility);
    return check;
  }

  private fatigueCheck(actorId: string, visibility: Visibility): void {
    const actor = this.findActor(actorId);
    const con = makeCheck({ kind: "con", skillName: "CON", value: actor.stats.con }, this.deps.rng);
    this.log(`反動の ${describeCheck(con)}${con.success ? "" : "：疲労"}`, {
      type: "dice",
      senderName: actor.name,
      visibility,
      check: con,
    });
    if (!con.success) this.saveActor(addFlag(actor, "疲労"));
  }

  /** 失敗した探索者に幸運消費・プッシュを選ばせる。選べないなら即確定 */
  private offer(check: CheckResult, actorId: string, ctx: CheckContext, actionId: string | null, secret: boolean): void {
    const actor = this.findActor(actorId);
    if (actor.ownerPlayerId && !check.success) {
      const cost = luckCost(check);
      const affordable = cost !== null && cost <= actor.luck ? cost : null;
      const push = canPush(check);
      if (affordable !== null || push) {
        this.addPending({
          kind: "roll",
          playerId: actor.ownerPlayerId,
          actorId,
          actionId,
          secret,
          check,
          luckCost: affordable,
          canPush: push,
          ctx,
        });
        return;
      }
    }
    this.settle(check, actorId, ctx);
  }

  private recordGrowth(actorId: string, check: CheckResult): void {
    const actor = this.findActor(actorId);
    if (!actor.ownerPlayerId || !check.success || check.luckSpent > 0 || check.bonus > 0) return;
    if (isStatName(check.skillName)) return;
    const key = normalizeSkillName(check.skillName);
    if (NO_GROWTH.includes(key) || actor.growthChecks.some((s) => normalizeSkillName(s) === key)) return;
    this.saveActor({ ...actor, growthChecks: [...actor.growthChecks, check.skillName] });
  }

  /** 判定の結果が確定したあとの処理 */
  private settle(check: CheckResult, actorId: string, ctx: CheckContext): void {
    this.recordGrowth(actorId, check);
    switch (ctx.t) {
      case "adhoc":
        return;
      case "queue":
        return this.completeAction(ctx.actionId, `〈${check.skillName}〉${LEVEL_LABELS[check.level]}`);
      case "attack": {
        const attack = { ...ctx.attack };
        if (ctx.side === "attack") {
          attack.attackCheck = check;
          attack.attackSettled = true;
        } else {
          attack.defenseCheck = check;
          attack.defenseSettled = true;
        }
        return this.advanceAttack(attack);
      }
      case "hazard":
        return this.settleHazard(check, actorId, ctx);
      case "dissonance":
        return this.settleDissonance(check, actorId, ctx.output);
      case "counter":
        return this.settleCounter(check, ctx.actionId);
    }
  }

  private answerRoll(sender: Sender, pendingId: string, choice: "luck" | "push" | "accept"): void {
    const pending = this.takePending(sender, pendingId, "roll");
    const actor = this.findActor(pending.actorId);
    const visibility = pending.secret ? this.privateTo(pending.playerId) : PUBLIC;
    if (choice === "luck") {
      if (pending.luckCost === null || actor.luck < pending.luckCost) throw new Error("幸運が足りません。");
      const check = spendLuck(pending.check);
      this.saveActor({ ...actor, luck: actor.luck - check.luckSpent });
      this.log(`幸運を${check.luckSpent}点消費し、〈${check.skillName}〉を${LEVEL_LABELS[check.level]}にした`, {
        type: "dice",
        senderName: actor.name,
        visibility,
        check,
      });
      return this.settle(check, actor.actorId, pending.ctx);
    }
    if (choice === "push") {
      if (!pending.canPush) throw new Error("この判定はプッシュできません。");
      const check = this.check(actor.actorId, pending.check.skillName, pending.check.kind, {
        difficulty: pending.check.difficulty,
        bonus: pending.check.bonus,
        pushed: true,
        visibility,
      });
      return this.settle(check, actor.actorId, pending.ctx);
    }
    this.settle(pending.check, actor.actorId, pending.ctx);
  }

  // ---------- 正気度 ----------

  private requestSan(
    actors: Actor[],
    input: { lossSuccess: string; lossFail: string; reason: string; notBefore: number }
  ): void {
    for (const actor of actors) {
      if (!actor.ownerPlayerId || actor.statusFlags.includes("死亡")) continue;
      this.addPending({
        kind: "san",
        playerId: actor.ownerPlayerId,
        actorId: actor.actorId,
        actionId: null,
        secret: false,
        ...input,
      });
    }
  }

  private answerSan(sender: Sender, pendingId: string): void {
    const pending = this.takePending(sender, pendingId, "san");
    const actor = this.findActor(pending.actorId);
    const result = sanCheck(actor, pending.lossSuccess, pending.lossFail, this.deps.rng);
    this.saveActor(result.actor);
    const notes = result.notes.length > 0 ? ` ／ ${result.notes.join(" ／ ")}` : "";
    this.log(`${describeCheck(result.check)}：SAN -${result.loss}（残り${result.actor.san}）${notes}`, {
      type: "dice",
      senderName: actor.name,
      check: result.check,
    });
  }

  // ---------- 行動キュー ----------

  private get roundQueue(): ActionQueueItem[] {
    return this.state.actionQueue.filter((i) => i.round === this.session.round);
  }

  private syncActiveAction(): void {
    this.session.activeActionId =
      this.session.phase === "resolution" ? (nextLocked(this.roundQueue)?.actionId ?? null) : null;
  }

  private reserve(sender: Sender, msg: Extract<ClientMessage, { type: "action:reserve" }>): void {
    if (this.session.phase !== "declaration") throw new Error("解決フェーズ中は予約できません。");
    const actor = this.findActor(v.str(msg.actorId, 80));
    this.requireControl(sender, actor);
    if (isIncapacitated(actor)) throw new Error(`${actor.name} は行動不能です。`);
    if (this.roundQueue.some((i) => i.actorId === actor.actorId && i.status !== "cancelled")) {
      throw new Error("このラウンドはすでに予約済みです。変更するには取り下げてください。");
    }
    const actionType = v.actionType(msg.actionType);
    const payload = v.actionPayload(msg.payload);
    const order = this.state.actionQueue.reduce((n, i) => Math.max(n, i.order), 0) + 1;
    this.state.actionQueue.push({
      actionId: this.deps.newId(),
      round: this.session.round,
      order,
      actorId: actor.actorId,
      playerId: this.ownerOf(actor),
      displayName: actor.name,
      actionType,
      payload,
      isSecret: Boolean(msg.isSecret) || actionType === "secret_move",
      priorityScore: priorityScore(actor, this.session.mode, Boolean(payload.hasFirearmReady)),
      status: "queued",
      resultText: null,
    });
  }

  private ownedQueuedAction(sender: Sender, actionId: string): ActionQueueItem {
    if (this.session.phase !== "declaration") throw new Error("解決フェーズ中は変更できません。");
    const item = this.findAction(v.str(actionId, 80));
    this.requireControl(sender, this.findActor(item.actorId));
    return item;
  }

  /** 接続中の全 PL と GM の予約が確定したら自動で解決へ移る */
  private beginIfEveryoneLocked(): void {
    const queue = this.roundQueue;
    const connected = new Set(this.deps.connectedPlayerIds());
    const waiting = this.pcs.filter((a) => connected.has(a.ownerPlayerId!) && !isIncapacitated(a));
    if (waiting.length === 0 || queue.some((i) => i.status === "queued")) return;
    if (!waiting.every((a) => queue.some((i) => i.actorId === a.actorId && i.status === "locked"))) return;
    // 戦闘・チェイスでは GM 側（敵）の予約を待つ
    if (this.session.mode !== "exploration" && !queue.some((i) => i.playerId === "gm")) return;
    this.beginResolution();
  }

  private beginResolution(): void {
    if (this.session.phase === "resolution") throw new Error("すでに解決フェーズです。");
    const queue = this.roundQueue;
    if (queue.length === 0) throw new Error("予約がありません。");
    const sorted = sortForResolution(queue, this.state.actors, this.session.mode, this.session.explorationSort);
    this.setRoundQueue(sorted);
    this.session.phase = "resolution";
    this.syncActiveAction();
    this.log(`ラウンド${this.session.round}の予約を締め切りました。順番に解決します。`, { type: "action" });
  }

  private setRoundQueue(items: ActionQueueItem[]): void {
    this.state.actionQueue = [...this.state.actionQueue.filter((i) => i.round !== this.session.round), ...items];
  }

  private completeAction(actionId: string, resultText: string, status: "resolved" | "cancelled" = "resolved"): void {
    const item = this.findAction(actionId);
    this.saveAction({ ...item, status, resultText });
    const label = status === "cancelled" ? "中止" : "解決";
    this.log(`[${label}] ${item.payload.summary || "行動"} → ${resultText}`, {
      type: item.isSecret ? "secret" : "action",
      senderName: item.displayName,
      visibility: this.visibilityOf(item),
    });
    this.syncActiveAction();
  }

  private askReselect(item: ActionQueueItem, reason: string): void {
    this.addPending({
      kind: "reselect",
      playerId: item.playerId,
      actorId: item.actorId,
      actionId: item.actionId,
      secret: item.isSecret,
      reason,
    });
  }

  private resolveNext(note: string, cancel: boolean): void {
    if (this.session.phase !== "resolution") throw new Error("解決フェーズではありません。");
    const item = nextLocked(this.roundQueue);
    if (!item) throw new Error("未解決の行動はありません。");
    if (this.state.pendings.some((p) => p.actionId === item.actionId)) {
      throw new Error("この行動は回答待ちです。");
    }
    if (cancel) return this.completeAction(item.actionId, note || "前提の変化により中止", "cancelled");

    const actor = this.findActor(item.actorId);
    if (isIncapacitated(actor)) return this.completeAction(item.actionId, "行動不能のため中止", "cancelled");
    if (note) {
      this.log(note, { type: "action", senderName: "GM", visibility: this.visibilityOf(item) });
    }
    const { payload } = item;
    switch (item.actionType) {
      case "attack":
        return this.startAttack(item);
      case "chase_move":
        if (!this.state.chase) return this.askReselect(item, "チェイスが終了しています。");
        return this.stepChase(item.actionId, payload.steps ?? 1, payload.branchId ?? null);
      case "counter_noise":
        return this.startCounter(item);
      case "move":
      case "secret_move":
        this.applyQueuedMove(item);
        return this.completeAction(item.actionId, note || "移動完了");
      default: {
        if (!payload.skillName) return this.completeAction(item.actionId, note || "完了");
        const kind = { exploration: "skill", combat: "combat", chase: "chase" } as const;
        const check = this.check(actor.actorId, payload.skillName, kind[this.session.mode], {
          difficulty: payload.difficulty,
          bonus: payload.bonus,
          visibility: this.visibilityOf(item),
        });
        this.offer(check, actor.actorId, { t: "queue", actionId: item.actionId }, item.actionId, item.isSecret);
      }
    }
  }

  private applyQueuedMove(item: ActionQueueItem): void {
    const { x, y } = item.payload;
    if (x === undefined || y === undefined) return;
    const token = this.state.tokens.find(
      (t) => t.actorId === item.actorId && (t.sceneId === null || t.sceneId === this.session.activeSceneId)
    );
    if (!token) return;
    this.saveToken(
      item.isSecret ? { ...token, secretX: x, secretY: y } : { ...token, x, y, secretX: null, secretY: null }
    );
  }

  private nextRound(): void {
    if (this.state.pendings.some((p) => p.actionId !== null)) {
      throw new Error("回答待ちの行動があります。GMが代わりに回答するか、行動を中止してください。");
    }
    for (const item of this.roundQueue) {
      if (item.status === "queued" || item.status === "locked") {
        this.saveAction({ ...item, status: "cancelled", resultText: "ラウンド終了" });
      }
    }
    this.session.round += 1;
    this.session.phase = "declaration";
    this.session.activeActionId = null;
    // 直前の2ラウンドだけ残す
    this.state.actionQueue = this.state.actionQueue.filter((i) => i.round >= this.session.round - 2);
    // 適用済みのラウンド限定発作を外し、未適用のものを今ラウンドに適用する
    const inChase = this.state.chase !== null;
    this.state.actors = this.state.actors.map((a) => ({
      ...a,
      reactionsThisRound: 0,
      effects: a.effects
        .filter((e) => e.kind !== "chase_action" || e.uses !== null)
        .map((e) => (e.kind === "chase_action" && inChase ? { ...e, uses: null } : e)),
    }));
    this.log(`ラウンド${this.session.round}の行動予約を開始しました。`);
    if (this.state.chase) this.beginChaseRound(chaseEngine.advanceRound(this.state.chase));
  }

  // ---------- 戦闘 ----------

  private startAttack(item: ActionQueueItem): void {
    const attacker = this.findActor(item.actorId);
    const defender = this.state.actors.find((a) => a.actorId === item.payload.targetId);
    if (!defender || defender.actorId === attacker.actorId) {
      return this.askReselect(item, "攻撃対象が見つかりません。");
    }
    if (isIncapacitated(defender)) {
      return this.askReselect(item, `${defender.name} はすでに行動不能です。`);
    }
    const weapon = attacker.weapons[item.payload.weaponIndex ?? 0] ?? UNARMED;
    const outnumbered = !weapon.firearm && defender.reactionsThisRound > 0 ? 1 : 0;
    this.addPending({
      kind: "reaction",
      playerId: this.ownerOf(defender),
      actorId: defender.actorId,
      actionId: item.actionId,
      secret: item.isSecret,
      attackerName: attacker.name,
      options: weapon.firearm ? ["dodge", "none"] : ["fight_back", "dodge", "none"],
      attack: {
        actionId: item.actionId,
        attackerId: attacker.actorId,
        defenderId: defender.actorId,
        weapon,
        bonus: (item.payload.bonus ?? 0) + outnumbered,
        reaction: null,
        attackCheck: null,
        defenseCheck: null,
        attackSettled: false,
        defenseSettled: false,
      },
    });
  }

  private answerReaction(sender: Sender, pendingId: string, reaction: Reaction): void {
    const pending = this.takePending(sender, pendingId, "reaction");
    if (!pending.options.includes(reaction)) throw new Error("その対応は選べません。");
    const defender = this.findActor(pending.attack.defenderId);
    if (reaction !== "none") {
      this.saveActor({ ...defender, reactionsThisRound: defender.reactionsThisRound + 1 });
    }
    this.advanceAttack({ ...pending.attack, reaction });
  }

  /** 攻撃を1段ずつ進める。判定ごとに幸運消費の割り込みが入りうる */
  private advanceAttack(attack: AttackContext): void {
    const item = this.findAction(attack.actionId);
    const attacker = this.findActor(attack.attackerId);
    const defender = this.findActor(attack.defenderId);
    const visibility = this.visibilityOf(item, this.ownerOf(defender));
    const { weapon } = attack;
    const reaction = attack.reaction ?? "none";

    const rollDefense = () => {
      const skill = reaction === "dodge" ? "回避" : (defender.weapons.find((w) => !w.firearm)?.skill ?? UNARMED.skill);
      const check = this.check(defender.actorId, skill, "combat", { visibility });
      this.offer(check, defender.actorId, { t: "attack", side: "defense", attack }, item.actionId, item.isSecret);
    };

    // 銃撃への回避は「遮蔽へ飛び込む」。先に判定し、成功なら射手にペナルティダイス
    if (weapon.firearm && reaction === "dodge" && !attack.defenseSettled) return rollDefense();
    if (!attack.attackSettled) {
      const cover = weapon.firearm && attack.defenseCheck?.success ? -1 : 0;
      const check = this.check(attacker.actorId, weapon.skill, "combat", {
        bonus: attack.bonus + cover,
        visibility,
      });
      return this.offer(check, attacker.actorId, { t: "attack", side: "attack", attack }, item.actionId, item.isSecret);
    }
    const attackCheck = attack.attackCheck!;
    const needDefense =
      !weapon.firearm && (reaction === "fight_back" || (reaction === "dodge" && attackCheck.success));
    if (needDefense && !attack.defenseSettled) return rollDefense();

    const winner = weapon.firearm
      ? attackCheck.success
        ? "attacker"
        : "none"
      : resolveMelee(attackCheck, attack.defenseCheck, reaction);
    const stance = reaction === "none" ? "" : `（${defender.name}：${REACTION_LABELS[reaction]}）`;
    if (winner === "none") return this.completeAction(item.actionId, `${defender.name} に命中せず${stance}`);

    const [striker, victim] = winner === "attacker" ? [attacker, defender] : [defender, attacker];
    const used = winner === "attacker" ? weapon : (defender.weapons.find((w) => !w.firearm) ?? UNARMED);
    const extreme =
      winner === "attacker" && (attackCheck.level === "extreme" || attackCheck.level === "critical");
    const text = this.hit(striker, victim.actorId, used, extreme);
    this.completeAction(item.actionId, `${winner === "defender" ? "反撃成功。" : ""}${text}`);
  }

  private hit(striker: Actor, victimId: string, weapon: AttackContext["weapon"], extreme: boolean): string {
    const damage = rollDamage(weapon, striker.db, extreme, this.deps.rng);
    const result = applyDamage(this.findActor(victimId), damage.total, false, this.deps.rng);
    this.saveActor(result.actor);
    const notes = result.notes.length > 0 ? ` ／ ${result.notes.join(" ／ ")}` : "";
    return `${result.actor.name} に${weapon.name}で${result.dealt}ダメージ（${damage.detail}）${notes}`;
  }

  // ---------- 不協和音 ----------

  private countermeasureKnownTo(playerId: string): boolean {
    if (playerId === "gm") return true;
    const clue = this.state.clues.find((c) => c.clueId === this.deps.scenario.dissonance.countermeasureClueId);
    return clue !== undefined && canView(clue.unlockedFor, { role: "pl", playerId, displayName: "" });
  }

  private fireDissonance(output: "normal" | "max"): void {
    const { name } = this.deps.scenario.dissonance;
    this.session.dissonanceActive = true;
    this.log(`${name}が発生（${output === "max" ? "最大出力：POWハード" : "通常出力：POWレギュラー"}）`);
    this.playFx([
      { at: 0, kind: "cutin", cutin: { kind: "glitch", ms: 1800 } },
      { at: 0, kind: "se", id: "tinnitus" },
      { at: 150, kind: "se", id: "discord" },
    ]);
    for (const actor of this.pcs) {
      if (isIncapacitated(actor)) continue;
      const check = this.check(actor.actorId, "POW", "dissonance", {
        difficulty: output === "max" ? "hard" : "regular",
        bonus: actor.earplugs ? 1 : 0,
      });
      this.offer(check, actor.actorId, { t: "dissonance", output }, null, false);
    }
  }

  private settleDissonance(check: CheckResult, actorId: string, output: "normal" | "max"): void {
    const actor = this.findActor(actorId);
    if (check.success) {
      this.log("激しい耳鳴りに耐え、理性を保った", { type: "dice", senderName: actor.name });
      return;
    }
    const { scenario, newId, rng } = this.deps;
    const result = applyDissonanceFailure(actor, output, scenario.dissonance, newId, rng);
    let next = result.actor;
    const runner = this.state.chase?.participants.find((p) => p.actorId === actorId);
    const canApplyNow = runner !== undefined && chaseEngine.actionsLeft(runner) > 0;
    const gained = next.effects.some((e) => e.kind === "chase_action" && !actor.effects.some((o) => o.id === e.id));
    if (gained) {
      // uses: null = 今ラウンドに適用済み / 1 = 次のチェイスラウンドで適用
      next = {
        ...next,
        effects: next.effects.map((e) => (e.kind === "chase_action" ? { ...e, uses: canApplyNow ? null : 1 } : e)),
      };
      if (canApplyNow) {
        this.state.chase = chaseEngine.updateParticipant(this.state.chase!, actorId, { loss: runner.loss + 1 });
      }
    }
    this.saveActor(next);
    const notes = result.notes.length > 0 ? ` ／ ${result.notes.join(" ／ ")}` : "";
    this.log(
      `SAN -${result.loss}（残り${next.san}）／ 一時的発作 1d6=${result.seizure.roll}「${result.seizure.name}」${result.seizure.description}${notes}`,
      { type: "dice", senderName: actor.name }
    );
  }

  private startCounter(item: ActionQueueItem): void {
    const { counterSkills } = this.deps.scenario.dissonance;
    const actor = this.findActor(item.actorId);
    if (!this.countermeasureKnownTo(item.playerId)) {
      return this.completeAction(item.actionId, "対抗手段がまだ分からない", "cancelled");
    }
    const skill = this.pickSkill(actor, counterSkills, item.payload.skillName);
    const escort = this.state.chase?.escort;
    const helped = escort && escort.mode !== "left" && !isIncapacitated(this.findActor(escort.actorId)) ? 1 : 0;
    const check = this.check(actor.actorId, skill, this.state.chase ? "chase" : "skill", {
      bonus: (item.payload.bonus ?? 0) + helped,
      visibility: this.visibilityOf(item),
    });
    this.offer(check, actor.actorId, { t: "counter", actionId: item.actionId }, item.actionId, item.isSecret);
  }

  private settleCounter(check: CheckResult, actionId: string): void {
    if (!check.success) return this.completeAction(actionId, "逆位相ノイズの調整に失敗");
    this.session.dissonanceActive = false;
    let text = "ノイズを相殺した";
    if (this.state.chase) {
      this.state.chase = chaseEngine.pushBackPursuers(this.state.chase);
      text += "。追手の索敵を乱し、距離を1マス広げた";
      if (this.state.chase.strikeMode === "on_success" && this.state.chase.eventFired) this.strike(0);
    }
    this.completeAction(actionId, text);
  }

  // ---------- チェイス ----------

  private pickSkill(actor: Actor, allowed: string[], requested?: string): string {
    const key = requested ? normalizeSkillName(requested) : null;
    const match = allowed.find((s) => normalizeSkillName(s) === key);
    return match ?? allowed.reduce((best, s) => (getSkillValue(actor, s) > getSkillValue(actor, best) ? s : best));
  }

  private beginChaseRound(chase: ChaseState): void {
    const result = chaseEngine.beginRound(chase, this.state.actors, this.deps.scenario.chase, this.deps.rng);
    this.state.chase = result.chase;
    for (const { actorId, check } of result.fogChecks) {
      this.log(`濃霧の中の索敵 ${describeCheck(check)}${check.success ? "" : "：移動アクション -1"}`, {
        type: "secret",
        senderName: this.findActor(actorId).name,
        visibility: GM_ONLY,
        check,
      });
    }
  }

  private startChase(msg: Extract<ClientMessage, { type: "chase:start" }>): void {
    const { chase, conChecks } = chaseEngine.startChase(
      {
        runnerIds: v.strList(msg.runnerIds, 10),
        pursuerIds: v.strList(msg.pursuerIds, 8),
        escortPresent: Boolean(msg.escortPresent),
      },
      this.state.actors,
      this.deps.scenario.chase,
      this.deps.rng
    );
    this.session.mode = "chase";
    this.log("チェイス開始。CONロールで移動率を補正します。");
    for (const { actorId, check } of conChecks) {
      const actor = this.findActor(actorId);
      const mod = chaseEngine.conModifier(check);
      this.log(`${describeCheck(check)}：MOV ${mod > 0 ? "+1" : mod}`, {
        type: "dice",
        senderName: actor.name,
        visibility: actor.isEnemy ? GM_ONLY : PUBLIC,
        check,
      });
    }
    this.beginChaseRound(chase);
    this.state.actors = this.state.actors.map((a) => ({
      ...a,
      effects: a.effects.map((e) => (e.kind === "chase_action" ? { ...e, uses: null } : e)),
    }));
  }

  private spendAndAdvance(actorId: string, extraCost: number): void {
    const def = this.deps.scenario.chase;
    const before = this.requireChase();
    const p = before.participants.find((x) => x.actorId === actorId)!;
    const spot = Math.min(chaseEngine.goalSpot(def), p.spot + 1);
    let chase = chaseEngine.updateParticipant(before, actorId, { spot, used: p.used + 1 + extraCost });
    chase = chaseEngine.recompute(chase, this.state.actors, def);
    this.state.chase = chase;
    if (p.side === "runner" && spot === def.eventSpot && !chase.eventFired) this.fireChaseEvent();
    this.checkGoal();
  }

  private checkGoal(): void {
    const chase = this.state.chase;
    if (!chase || chase.goalReached) return;
    const isDown = (id: string) => isIncapacitated(this.findActor(id));
    if (!chaseEngine.allRunnersFinished(chase, this.deps.scenario.chase, isDown)) return;
    this.state.chase = { ...chase, goalReached: true };
    this.log("探索者たちはゴール地点へ到達した！");
  }

  private fireChaseEvent(): void {
    const def = this.deps.scenario.chase;
    this.state.chase = { ...this.requireChase(), eventFired: true };
    const duration = this.runMacro(def.eventMacroId, 0);
    if (this.state.chase.strikeMode === "auto") this.strike(duration);
  }

  private strike(offset: number): void {
    this.runMacro(this.deps.scenario.chase.strikeMacroId, offset);
    this.state.chase = chaseEngine.stunPursuers(this.requireChase());
    this.log("追手の陣形が崩れた。追手は1ラウンド足止めされる。", {
      type: "action",
      createdAt: this.deps.now() + offset,
    });
  }

  /** 予約された移動を1マスずつ処理する。障害物の判定で中断し、結果確定後に再開する */
  private stepChase(actionId: string, stepsLeft: number, branchId: string | null): void {
    const item = this.findAction(actionId);
    const def = this.deps.scenario.chase;
    const actor = this.findActor(item.actorId);
    const chase = this.requireChase();
    const p = chase.participants.find((x) => x.actorId === actor.actorId);
    if (!p) return this.completeAction(actionId, "チェイスに参加していない", "cancelled");
    if (!chaseEngine.isActive(chase, p)) return this.completeAction(actionId, "護衛されて移動中");

    const goal = chaseEngine.goalSpot(def);
    const place = def.spots.find((s) => s.index === p.spot);
    const where = place ? `マス${p.spot}「${place.name}」` : `マス${p.spot}`;
    if (stepsLeft <= 0 || isIncapacitated(actor) || p.spot >= goal) {
      return this.completeAction(actionId, `${where}に到達`);
    }
    if (chaseEngine.actionsLeft(p) <= 0) {
      return this.completeAction(actionId, `${where}で移動アクションを使い切った`);
    }
    if (p.side === "pursuer") {
      this.spendAndAdvance(actor.actorId, 0);
      return this.stepChase(actionId, stepsLeft - 1, null);
    }
    const route = chaseEngine.routeOf(chase, def);
    const branch = place?.branches.find((b) => b.id === branchId) ?? place?.branches[0] ?? null;
    const skills = branch?.skills ?? place?.obstacle?.skills ?? null;
    if (!skills) {
      this.spendAndAdvance(actor.actorId, 0);
      return this.stepChase(actionId, stepsLeft - 1, null);
    }
    const skill = this.pickSkill(actor, [...skills, ...(route?.extraSkills ?? [])], item.payload.skillName);
    const check = this.check(actor.actorId, skill, "chase", {
      bonus: item.payload.bonus,
      visibility: this.visibilityOf(item),
    });
    this.offer(
      check,
      actor.actorId,
      { t: "hazard", actionId, stepsLeft, branchId: branch?.id ?? null },
      actionId,
      item.isSecret
    );
  }

  private settleHazard(check: CheckResult, actorId: string, ctx: Extract<CheckContext, { t: "hazard" }>): void {
    const def = this.deps.scenario.chase;
    const chase = this.requireChase();
    const p = chase.participants.find((x) => x.actorId === actorId);
    if (!p) return this.completeAction(ctx.actionId, "チェイスから離脱した", "cancelled");
    const place = def.spots.find((s) => s.index === p.spot);
    const branch = place?.branches.find((b) => b.id === ctx.branchId) ?? null;
    const item = this.findAction(ctx.actionId);
    const next = () => this.stepChase(ctx.actionId, ctx.stepsLeft - 1, null);

    if (check.success) {
      if (branch?.onSuccess === "push_back") {
        this.state.chase = chaseEngine.pushBackPursuers(chase);
        this.log("追手を1マス引き離した！", { type: "action", visibility: this.visibilityOf(item) });
      }
      this.spendAndAdvance(actorId, 0);
      return next();
    }
    if (!branch && place?.obstacle?.type === "barrier") {
      this.state.chase = chaseEngine.updateParticipant(chase, actorId, { used: p.used + 1 });
      return next();
    }
    const risky = branch?.onFail === "gunfire" || chaseEngine.routeOf(chase, def)?.failGunfire;
    if (risky && this.activeShooter()) {
      this.addPending({
        kind: "gunfire",
        playerId: item.playerId,
        actorId,
        actionId: ctx.actionId,
        secret: item.isSecret,
        stepsLeft: ctx.stepsLeft,
        branchId: ctx.branchId,
        text: "足元で銃弾が弾けた。このまま進むと撃たれる危険がある。",
      });
      return;
    }
    this.spendAndAdvance(actorId, 1);
    next();
  }

  private activeShooter(): Actor | null {
    for (const p of this.state.chase?.participants ?? []) {
      if (p.side !== "pursuer" || p.stun > 0) continue;
      const actor = this.findActor(p.actorId);
      if (!isIncapacitated(actor) && actor.weapons.some((w) => w.firearm)) return actor;
    }
    return null;
  }

  private answerGunfire(sender: Sender, pendingId: string, choice: "cover" | "risk"): void {
    const pending = this.takePending(sender, pendingId, "gunfire");
    const actionId = pending.actionId!;
    const shooter = this.activeShooter();
    if (choice === "cover" || !shooter) {
      this.log("遮蔽を取りながら進む（移動アクションを余分に1消費）", {
        type: "action",
        senderName: this.findActor(pending.actorId).name,
      });
      this.spendAndAdvance(pending.actorId, 1);
    } else {
      const weapon = shooter.weapons.find((w) => w.firearm)!;
      // 濃霧と移動目標のため、射手には常にペナルティダイス1個
      const shot = this.check(shooter.actorId, weapon.skill, "combat", { bonus: -1 });
      if (shot.success) {
        const extreme = shot.level === "extreme" || shot.level === "critical";
        this.log(this.hit(shooter, pending.actorId, weapon, extreme), { type: "action", senderName: shooter.name });
      }
      if (!isIncapacitated(this.findActor(pending.actorId))) this.spendAndAdvance(pending.actorId, 0);
    }
    this.stepChase(actionId, pending.stepsLeft - 1, null);
  }

  private movePursuers(): void {
    const def = this.deps.scenario.chase;
    for (const { actorId } of this.requireChase().participants.filter((p) => p.side === "pursuer")) {
      if (isIncapacitated(this.findActor(actorId))) continue;
      for (;;) {
        const chase = this.requireChase();
        const p = chase.participants.find((x) => x.actorId === actorId)!;
        const runners = chase.participants.filter(
          (x) => x.side === "runner" && (chase.escort?.mode !== "left" || x.actorId !== chase.escort.actorId)
        );
        const nearest = Math.min(...runners.map((r) => r.spot));
        if (p.spot >= nearest) {
          this.log(`追手がマス${p.spot}で探索者に追いついた！`, { type: "action" });
          break;
        }
        if (chaseEngine.actionsLeft(p) <= 0 || p.spot >= chaseEngine.goalSpot(def)) break;
        this.spendAndAdvance(actorId, 0);
      }
    }
  }

  private setEscort(msg: Extract<ClientMessage, { type: "chase:escort" }>): void {
    const chase = this.requireChase();
    if (!chase.escort) throw new Error("護衛対象がいません。");
    const mode = v.oneOf(msg.mode, ["walk", "carry", "support", "left"] as const, "護衛方法");
    const runnerIds = new Set(
      chase.participants.filter((p) => p.side === "runner" && p.actorId !== chase.escort!.actorId).map((p) => p.actorId)
    );
    const carriers =
      mode === "carry" || mode === "support"
        ? [...new Set(v.strList(msg.carriers, 2))].filter((id) => runnerIds.has(id))
        : [];
    chaseEngine.validateEscort(mode, carriers);
    this.state.chase = chaseEngine.recompute(
      { ...chase, escort: { ...chase.escort, mode, carriers } },
      this.state.actors,
      this.deps.scenario.chase
    );
    const names = carriers.map((id) => this.findActor(id).name).join("・");
    const target = this.findActor(chase.escort.actorId).name;
    const text = {
      walk: `${target} は自力で歩く`,
      carry: `${names} が ${target} を1人で支える（MOV -1）`,
      support: `${names} が ${target} を2人で支える`,
      left: `${target} を置いていく`,
    }[mode];
    this.log(text, { type: "action" });
  }

  private setRoute(routeId: string | null): void {
    const def = this.deps.scenario.chase;
    const chase = this.requireChase();
    const route = routeId === null ? null : def.routes.find((r) => r.id === routeId);
    if (route === undefined) throw new Error("ルートが見つかりません。");
    if (chase.round > 1 || chase.participants.some((p) => p.side === "runner" && p.used > 0)) {
      throw new Error("移動を始めた後はルートを変更できません。");
    }
    const lead = chase.escort && chase.escort.mode !== "left" ? (route?.escortLead ?? 0) : 0;
    this.state.chase = chaseEngine.recompute(
      {
        ...chase,
        routeId: route?.id ?? null,
        participants: chase.participants.map((p) =>
          p.side === "runner" ? { ...p, spot: def.runnerStart + lead } : p
        ),
      },
      this.state.actors,
      def
    );
    this.log(`脱出ルート：${route?.label ?? "標準"}${lead > 0 ? `（初期リード +${lead}）` : ""}`, { type: "action" });
  }

  // ---------- 演出 ----------

  /** マクロを再生し、長さ（ms）を返す */
  private runMacro(macroId: string, offset: number): number {
    const macro = this.deps.scenario.macros.find((m) => m.macroId === macroId);
    if (!macro) throw new Error("演出マクロが見つかりません。");
    const startAt = this.deps.now() + FX_LEAD_MS + offset;
    const steps: FxStep[] = [];
    let duration = 0;
    for (const step of macro.steps) {
      const at = startAt + step.at;
      let length = 0;
      switch (step.kind) {
        case "bgm":
        case "ambient":
          // "none" は「その時刻になったら止める」の意味
          this.session.audio[step.kind] = { id: step.id ?? "none", startedAt: at };
          break;
        case "metronome":
          this.session.audio.metronome = { bpm: step.bpm ?? 0, startedAt: at };
          break;
        case "san":
          this.requestSan(this.pcs, {
            lossSuccess: step.lossSuccess,
            lossFail: step.lossFail,
            reason: step.reason,
            notBefore: at,
          });
          break;
        default:
          steps.push(step);
          length = step.kind === "cutin" ? step.cutin.ms : step.kind === "se" ? 0 : step.ms;
      }
      duration = Math.max(duration, step.at + length);
    }
    this.playFx(steps, offset);
    this.log(`演出：${macro.label}`, { visibility: GM_ONLY });
    return duration;
  }

  // ---------- シーン・エンディング ----------

  private switchScene(sceneId: string): void {
    const scene = this.deps.scenario.scenes.find((s) => s.sceneId === sceneId);
    if (!scene) throw new Error("指定されたシーンが見つかりません。");
    this.state.pendings = this.state.pendings.filter((p) => p.actionId === null);
    this.state.actionQueue = [];
    this.state.tokens = this.state.tokens.map((t) => ({ ...t, secretX: null, secretY: null }));
    if (sceneId !== this.deps.scenario.chase.sceneId) this.state.chase = null;
    Object.assign(this.session, {
      activeSceneId: scene.sceneId,
      mode: scene.defaultMode,
      phase: "declaration",
      round: this.session.round + 1,
      activeActionId: null,
      dissonanceActive: false,
      fog: scene.fog,
      audio: sceneAudio(scene, this.session.audio.volumes, this.deps.now() + FX_LEAD_MS),
    } satisfies Partial<SessionState>);
    this.state.clues = this.state.clues.map((c) =>
      scene.autoUnlock.includes(c.clueId) ? { ...c, unlockedFor: PUBLIC } : c
    );
    this.log(`${scene.code}「${scene.title}」`);
  }

  private finalizeChoice(): void {
    const choice = this.session.finalChoice;
    const result: Record<string, Vote> = {};
    for (const { id, label } of this.deps.scenario.finalChoice) {
      const votes = Object.values(choice.votes).map((b) => b[id]);
      const keep = votes.filter((x) => x === "keep").length;
      const discard = votes.filter((x) => x === "discard").length;
      if (keep === discard) throw new Error(`「${label}」の票が割れています。話し合って決めてください。`);
      result[id] = keep > discard ? "keep" : "discard";
    }
    this.session.finalChoice = { ...choice, open: false, result };
    const text = this.deps.scenario.finalChoice
      .map(({ id, label }) => `${label}：${result[id] === "keep" ? "持ち帰る" : "海へ投棄する"}`)
      .join(" ／ ");
    this.log(`最終選択 — ${text}`);
  }

  private applyEnding(endingId: string, escortSurvived: boolean): void {
    if (this.session.endingId) throw new Error("エンディング処理はすでに適用済みです。");
    const ending = this.deps.scenario.endings.find((e) => e.endingId === endingId);
    if (!ending) throw new Error("エンディングが見つかりません。");
    const now = this.deps.now();
    this.session.endingId = endingId;
    this.session.audio = {
      ...this.session.audio,
      bgm: ending.bgm ? { id: ending.bgm, startedAt: now } : null,
      ambient: ending.ambient ? { id: ending.ambient, startedAt: now } : null,
      metronome: null,
    };
    this.playFx([{ at: 0, kind: "cutin", cutin: ending.cutin }]);
    this.log(ending.label);
    for (const pc of this.pcs) {
      if (pc.statusFlags.includes("死亡")) continue;
      this.recoverAndGrow(pc, ending.sanRecovery, escortSurvived ? ending.escortBonus : null);
    }
  }

  private recoverAndGrow(source: Actor, recovery: string | null, bonus: string | null): void {
    const { rng } = this.deps;
    const parts: string[] = [];
    const skills = { ...source.skills };
    let gain = 0;
    if (recovery) {
      const rolled = rollDice(recovery, rng);
      gain += rolled;
      parts.push(`${recovery}=${rolled}`);
    }
    if (bonus) {
      const rolled = rollDice(bonus, rng);
      gain += rolled;
      parts.push(`同行者生還 ${bonus}=${rolled}`);
    }
    const growth: string[] = [];
    for (const name of source.growthChecks) {
      const before = getSkillValue(source, name);
      const roll = die(100, rng);
      if (roll <= before && roll <= 95) {
        growth.push(`${name} ${roll}/${before} 変化なし`);
        continue;
      }
      const up = die(10, rng);
      const key = Object.keys(skills).find((k) => normalizeSkillName(k) === normalizeSkillName(name)) ?? name;
      skills[key] = before + up;
      growth.push(`${name} ${roll}/${before} → ${before + up}（+${up}）`);
      // 技能が 90% に達したら正気度 2d6 回復
      if (before < 90 && before + up >= 90) {
        const san = rollDice("2d6", rng);
        gain += san;
        parts.push(`${name}90%到達 2d6=${san}`);
      }
    }
    const san = Math.min(99, source.san + gain);
    this.saveActor({ ...source, san, skills, growthChecks: [] });
    if (gain > 0) this.log(`正気度回復 ${parts.join(" ＋ ")}：${source.san} → ${san}`, { type: "dice", senderName: source.name });
    if (growth.length > 0) this.log(`成長チェック：${growth.join(" ／ ")}`, { type: "dice", senderName: source.name });
  }

  // ---------- キャラクター ----------

  private importActor(sender: Sender, msg: Extract<ClientMessage, { type: "actor:import_iachara" }>): void {
    const actor = this.findActor(v.str(msg.actorId, 80));
    this.requireControl(sender, actor);
    const d = msg.data;
    const stat = (value: unknown) => v.int(value, 0, 999, "能力値");
    const patch = v.actorPatch(d);
    const san = patch.san ?? actor.san;
    const next: Actor = {
      ...actor,
      ...patch,
      stats: {
        str: stat(d.stats?.str),
        con: stat(d.stats?.con),
        siz: stat(d.stats?.siz),
        dex: stat(d.stats?.dex),
        app: stat(d.stats?.app),
        int: stat(d.stats?.int),
        pow: stat(d.stats?.pow),
        edu: stat(d.stats?.edu),
      },
      san,
      startSan: san,
      build: v.int(d.build, -2, 20, "ビルド"),
    };
    this.saveActor(next);
    this.relabel(next);
    this.log(
      `探索者「${next.name}」を読み込みました（HP${next.hp} / SAN${next.san} / DEX${next.stats.dex} / MOV${next.mov} / 技能${Object.keys(next.skills).length}件）`
    );
  }

  private relabel(actor: Actor): void {
    if (!actor.ownerPlayerId) return;
    this.state.tokens = this.state.tokens.map((t) => (t.actorId === actor.actorId ? { ...t, label: actor.name } : t));
  }

  private patchActor(sender: Sender, actorId: string, rawPatch: unknown): void {
    const actor = this.findActor(actorId);
    this.requireControl(sender, actor);
    const patch = v.actorPatch(rawPatch);
    const next = { ...actor, ...patch };
    this.saveActor(next);
    if (patch.name) this.relabel(next);
    const changes = (["hp", "mp", "san", "luck"] as const)
      .filter((k) => patch[k] !== undefined && patch[k] !== actor[k])
      .map((k) => `${{ hp: "HP", mp: "MP", san: "SAN", luck: "幸運" }[k]} ${actor[k]}→${next[k]}`);
    if (changes.length > 0) {
      this.log(`${actor.name}：${changes.join(" / ")}`, { visibility: actor.isNpc ? GM_ONLY : PUBLIC });
    }
    if (this.state.chase && patch.mov !== undefined) {
      this.state.chase = chaseEngine.recompute(this.state.chase, this.state.actors, this.deps.scenario.chase);
    }
  }

  private setVariant(actorId: string, variantId: string | null): void {
    const actor = this.findActor(actorId);
    const def = this.deps.scenario.actors.find((a) => a.actorId === actorId);
    if (!def) throw new Error("状態差分のないキャラクターです。");
    const variant = variantId === null ? null : def.variants.find((x) => x.id === variantId);
    if (variant === undefined) throw new Error("状態差分が見つかりません。");
    const base = buildNpc(def);
    this.saveActor({
      ...actor,
      hp: variant?.hp ?? base.hp,
      mov: variant?.mov ?? base.mov,
      statusFlags: variant?.statusFlags ?? [],
      variantId: variant?.id ?? null,
    });
    if (this.state.chase) {
      this.state.chase = chaseEngine.recompute(this.state.chase, this.state.actors, this.deps.scenario.chase);
    }
  }

  private clearEffect(sender: Sender, msg: Extract<ClientMessage, { type: "actor:clear_effect" }>): void {
    const actor = this.findActor(v.str(msg.actorId, 80));
    this.requireControl(sender, actor);
    const effect = actor.effects.find((e) => e.id === msg.effectId);
    if (!effect) throw new Error("その発作はすでに解除されています。");
    let luck = actor.luck;
    if (msg.payLuck) {
      if (effect.luckCostToClear === null) throw new Error("この発作は幸運では解除できません。");
      if (luck < effect.luckCostToClear) throw new Error("幸運が足りません。");
      luck -= effect.luckCostToClear;
    } else {
      this.requireGm(sender);
    }
    this.saveActor({ ...actor, luck, effects: actor.effects.filter((e) => e.id !== effect.id) });
    const p = this.state.chase?.participants.find((x) => x.actorId === actor.actorId);
    if (this.state.chase && p && effect.kind === "chase_action" && effect.uses === null) {
      this.state.chase = chaseEngine.updateParticipant(this.state.chase, actor.actorId, {
        loss: Math.max(0, p.loss - 1),
      });
    }
    this.log(`「${effect.name}」から立ち直った${msg.payLuck ? `（幸運${effect.luckCostToClear}消費）` : ""}`, {
      senderName: actor.name,
      type: "action",
    });
  }

  setAvatar(actorId: string, url: string): void {
    this.saveActor({ ...this.findActor(actorId), avatarUrl: url });
  }

  setSceneBackground(sceneId: string, url: string): void {
    if (!this.deps.scenario.scenes.some((s) => s.sceneId === sceneId)) throw new Error("シーンが見つかりません。");
    this.session.sceneBackgrounds = { ...this.session.sceneBackgrounds, [sceneId]: url };
  }

  setClueImage(clueId: string, url: string): void {
    this.state.clues = this.state.clues.map((c) => (c.clueId === clueId ? { ...c, imageUrl: url } : c));
  }

  // ---------- コマ ----------

  private moveToken(sender: Sender, msg: Extract<ClientMessage, { type: "token:move" }>): void {
    const token = this.findToken(v.str(msg.tokenId, 80));
    if (sender.role !== "gm") {
      if (!token.actorId) throw new Error("このコマを操作する権限がありません。");
      this.requireControl(sender, this.findActor(token.actorId));
    }
    const x = v.num(msg.x, 0, 100, "座標");
    const y = v.num(msg.y, 0, 100, "座標");
    if (!msg.isSecretMove) return this.saveToken({ ...token, x, y });
    this.saveToken({ ...token, secretX: x, secretY: y });
    this.log(`${token.label} が秘匿移動（${Math.round(x)}, ${Math.round(y)}）`, {
      type: "secret",
      senderName: sender.displayName,
      visibility: this.privateTo(token.actorId ? this.ownerOf(this.findActor(token.actorId)) : "gm"),
    });
  }

  private revealToken(sender: Sender, tokenId: string): void {
    const token = this.findToken(tokenId);
    if (sender.role !== "gm") {
      if (!token.actorId) throw new Error("このコマを操作する権限がありません。");
      this.requireControl(sender, this.findActor(token.actorId));
    }
    if (token.secretX === null || token.secretY === null) return;
    this.saveToken({ ...token, x: token.secretX, y: token.secretY, secretX: null, secretY: null });
  }

  // ---------- メッセージ処理 ----------

  handle(sender: Sender, msg: ClientMessage): void {
    switch (msg.type) {
      // --- PL も使う操作（権限は各処理で確認） ---
      case "token:move":
        return this.moveToken(sender, msg);
      case "token:reveal":
        return this.revealToken(sender, v.str(msg.tokenId, 80));
      case "actor:import_iachara":
        return this.importActor(sender, msg);
      case "actor:patch":
        return this.patchActor(sender, v.str(msg.actorId, 80), msg.patch);
      case "actor:clear_effect":
        return this.clearEffect(sender, msg);
      case "actor:earplugs": {
        const actor = this.findActor(v.str(msg.actorId, 80));
        this.requireControl(sender, actor);
        if (msg.on && !this.countermeasureKnownTo(sender.playerId)) throw new Error("対抗手段がまだ分かりません。");
        this.saveActor({ ...actor, earplugs: Boolean(msg.on) });
        return;
      }
      case "roll:skill": {
        const actor = this.findActor(v.str(msg.actorId, 80));
        this.requireControl(sender, actor);
        const skillName = v.str(msg.skillName, 40, "技能名");
        const key = normalizeSkillName(skillName);
        const kind: CheckKind = key === "幸運" ? "luck" : key === "正気度" ? "san" : this.state.chase ? "chase" : "skill";
        const secret = Boolean(msg.secret);
        const check = this.check(actor.actorId, skillName, kind, {
          difficulty: v.oneOf(msg.difficulty, v.DIFFICULTIES, "難易度"),
          bonus: v.int(msg.bonus, -2, 2, "ボーナス"),
          visibility: secret ? this.privateTo(this.ownerOf(actor)) : PUBLIC,
        });
        return this.offer(check, actor.actorId, { t: "adhoc", secret }, null, secret);
      }
      case "roll:expr": {
        const expr = v.diceExpr(msg.expr);
        const total = rollDice(expr, this.deps.rng);
        return this.log(`${expr} = ${total}`, {
          type: msg.secret ? "secret" : "dice",
          senderName: sender.displayName,
          visibility: msg.secret ? this.privateTo(sender.playerId) : PUBLIC,
        });
      }
      case "action:reserve":
        return this.reserve(sender, msg);
      case "action:lock": {
        const item = this.ownedQueuedAction(sender, msg.actionId);
        if (item.status === "queued") this.saveAction({ ...item, status: "locked" });
        return this.beginIfEveryoneLocked();
      }
      case "action:unlock": {
        const item = this.ownedQueuedAction(sender, msg.actionId);
        if (item.status === "locked") this.saveAction({ ...item, status: "queued" });
        return;
      }
      case "action:withdraw": {
        const item = this.ownedQueuedAction(sender, msg.actionId);
        this.state.actionQueue = this.state.actionQueue.filter((i) => i.actionId !== item.actionId);
        return;
      }
      case "action:revise": {
        const pending = this.takePending(sender, msg.pendingId, "reselect");
        const item = this.findAction(pending.actionId!);
        const actionType = v.actionType(msg.actionType);
        this.saveAction({
          ...item,
          actionType,
          payload: v.actionPayload(msg.payload),
          isSecret: item.isSecret || actionType === "secret_move",
        });
        return;
      }
      case "pending:roll":
        return this.answerRoll(sender, msg.pendingId, v.oneOf(msg.choice, ["luck", "push", "accept"] as const));
      case "pending:reaction":
        return this.answerReaction(
          sender,
          msg.pendingId,
          v.oneOf(msg.reaction, ["fight_back", "dodge", "none"] as const)
        );
      case "pending:san":
        return this.answerSan(sender, msg.pendingId);
      case "pending:gunfire":
        return this.answerGunfire(sender, msg.pendingId, v.oneOf(msg.choice, ["cover", "risk"] as const));
      case "pending:cancel": {
        const pending = this.takePending(sender, msg.pendingId, "reselect");
        return this.completeAction(pending.actionId!, "行動をキャンセルした", "cancelled");
      }
      case "chat:send": {
        const text = v.str(msg.message, 1000, "メッセージ").trim();
        if (!text) return;
        return this.log(text, {
          type: msg.isSecretToGm ? "secret" : "chat",
          senderName: sender.displayName,
          visibility: msg.isSecretToGm ? this.privateTo(sender.playerId) : PUBLIC,
        });
      }
      case "choice:vote": {
        const choice = this.session.finalChoice;
        if (!choice.open) throw new Error("最終選択は受付中ではありません。");
        if (sender.role === "gm") throw new Error("最終選択はPLが行います。");
        if (!this.deps.scenario.finalChoice.some((i) => i.id === msg.itemId)) throw new Error("対象が不正です。");
        const vote = v.oneOf(msg.vote, ["keep", "discard"] as const);
        const mine = { ...choice.votes[sender.playerId], [msg.itemId]: vote };
        this.session.finalChoice = { ...choice, votes: { ...choice.votes, [sender.playerId]: mine } };
        return;
      }
      case "chase:escort":
        // 護衛の担当は探索者側で相談して決める
        return this.setEscort(msg);
      default:
        this.requireGm(sender);
        return this.handleGm(msg);
    }
  }

  private handleGm(msg: ClientMessage): void {
    switch (msg.type) {
      case "scene:switch":
        return this.switchScene(v.str(msg.sceneId, 80));
      case "session:set_mode":
        this.session.mode = v.oneOf(msg.mode, ["exploration", "combat", "chase"] as const);
        return;
      case "session:set_sort":
        this.session.explorationSort = v.oneOf(msg.sort, ["declared", "dex"] as const);
        return;
      case "session:set_fog":
        this.session.fog = v.num(msg.fog, 0, 1);
        return;
      case "actor:variant":
        return this.setVariant(v.str(msg.actorId, 80), msg.variantId === null ? null : v.str(msg.variantId, 40));
      case "actor:damage": {
        const actor = this.findActor(v.str(msg.actorId, 80));
        const result = applyDamage(actor, v.int(msg.amount, 0, 200), Boolean(msg.ignoreArmor), this.deps.rng);
        this.saveActor(result.actor);
        const notes = result.notes.length > 0 ? ` ／ ${result.notes.join(" ／ ")}` : "";
        return this.log(`${actor.name} に${result.dealt}ダメージ（HP ${actor.hp}→${result.actor.hp}）${notes}`, {
          type: "action",
          visibility: actor.isNpc ? GM_ONLY : PUBLIC,
        });
      }
      case "token:set_visibility":
        return this.saveToken({ ...this.findToken(v.str(msg.tokenId, 80)), visibility: v.visibility(msg.visibility) });
      case "san:request": {
        const ids = new Set(v.strList(msg.actorIds, 10));
        return this.requestSan(
          this.pcs.filter((a) => ids.has(a.actorId)),
          {
            lossSuccess: v.diceExpr(msg.lossSuccess),
            lossFail: v.diceExpr(msg.lossFail),
            reason: v.str(msg.reason, 120),
            notBefore: 0,
          }
        );
      }
      case "action:begin_resolution":
        return this.beginResolution();
      case "action:resolve_next":
        return this.resolveNext(v.str(msg.resultText ?? "", 500).trim(), Boolean(msg.cancelCurrent));
      case "action:request_reselect": {
        const item = nextLocked(this.roundQueue);
        if (this.session.phase !== "resolution" || !item) throw new Error("解決中の行動がありません。");
        if (this.state.pendings.some((p) => p.actionId === item.actionId)) throw new Error("この行動は回答待ちです。");
        return this.askReselect(item, v.str(msg.reason, 200).trim() || "状況が変わりました。");
      }
      case "action:reorder": {
        const ids = v.strList(msg.orderedActionIds, 50);
        const queue = this.roundQueue;
        if (this.state.pendings.some((p) => p.actionId !== null)) throw new Error("回答待ちの間は並べ替えできません。");
        const rank = (i: ActionQueueItem) => (ids.includes(i.actionId) ? ids.indexOf(i.actionId) : ids.length);
        this.setRoundQueue([...queue].sort((a, b) => rank(a) - rank(b)));
        return this.syncActiveAction();
      }
      case "action:next_round":
        return this.nextRound();
      case "dissonance:fire":
        return this.fireDissonance(v.oneOf(msg.output, ["normal", "max"] as const));
      case "dissonance:stop":
        this.session.dissonanceActive = false;
        return;
      case "chase:start":
        return this.startChase(msg);
      case "chase:end":
        this.requireChase();
        for (const pending of this.state.pendings) {
          if (pending.actionId) this.completeAction(pending.actionId, "チェイス終了により中止", "cancelled");
        }
        this.state.pendings = this.state.pendings.filter((p) => p.actionId === null);
        this.state.chase = null;
        this.session.mode = "exploration";
        return this.log("チェイス終了。");
      case "chase:route":
        return this.setRoute(msg.routeId === null ? null : v.str(msg.routeId, 40));
      case "chase:strike_mode":
        this.state.chase = {
          ...this.requireChase(),
          strikeMode: v.oneOf(msg.mode, ["auto", "on_success"] as const),
        };
        return;
      case "chase:strike":
        this.requireChase();
        return this.strike(0);
      case "chase:set_spot": {
        const spot = v.int(msg.spot, 0, chaseEngine.goalSpot(this.deps.scenario.chase));
        this.state.chase = chaseEngine.recompute(
          chaseEngine.updateParticipant(this.requireChase(), v.str(msg.actorId, 80), { spot }),
          this.state.actors,
          this.deps.scenario.chase
        );
        return;
      }
      case "chase:pursuers_move":
        this.requireChase();
        return this.movePursuers();
      case "clue:unlock": {
        const clue = this.state.clues.find((c) => c.clueId === msg.clueId);
        if (!clue) throw new Error("資料が見つかりません。");
        const unlockedFor = v.visibility(msg.visibility);
        this.state.clues = this.state.clues.map((c) => (c.clueId === clue.clueId ? { ...c, unlockedFor } : c));
        if (unlockedFor.type !== "gm_only") {
          this.log(`資料「${clue.title}」を入手した`, { visibility: unlockedFor });
          this.playFx([{ at: 0, kind: "se", id: "paper" }]);
        }
        return;
      }
      case "audio:set": {
        const channel = v.oneOf(msg.channel, ["bgm", "ambient"] as const);
        this.session.audio[channel] =
          msg.id === null ? null : { id: v.str(msg.id, 40), startedAt: this.deps.now() + FX_LEAD_MS };
        return;
      }
      case "audio:metronome":
        this.session.audio.metronome =
          msg.bpm === null ? null : { bpm: v.num(msg.bpm, 20, 240), startedAt: this.deps.now() + FX_LEAD_MS };
        return;
      case "audio:volume":
        this.session.audio.volumes[v.oneOf(msg.channel, ["bgm", "ambient", "metronome", "se"] as const)] = v.num(
          msg.value,
          0,
          1
        );
        return;
      case "fx:se":
        return this.playFx([{ at: 0, kind: "se", id: v.str(msg.id, 40) }]);
      case "fx:macro":
        this.runMacro(v.str(msg.macroId, 80), 0);
        return;
      case "fx:silence": {
        const ms = v.int(msg.ms, 500, 10000);
        const steps: FxStep[] = [{ at: 0, kind: "silence", ms }];
        if (msg.thenSe) steps.push({ at: ms, kind: "se", id: v.str(msg.thenSe, 40) });
        return this.playFx(steps);
      }
      case "choice:open":
        this.session.finalChoice = msg.open
          ? { open: true, votes: {}, result: null }
          : { ...this.session.finalChoice, open: false };
        return;
      case "choice:finalize":
        return this.finalizeChoice();
      case "ending:apply":
        return this.applyEnding(v.str(msg.endingId, 40), Boolean(msg.escortSurvived));
      case "room:reset":
        return this.reset();
      default:
        throw new Error("未対応の操作です。");
    }
  }

  /** 盤面を最初の状態に戻す。探索者シートは残し、入室し直さなくてよいようにする */
  private reset(): void {
    const pcs = this.pcs;
    const pcIds = new Set(pcs.map((a) => a.actorId));
    const tokens = this.state.tokens.filter((t) => t.actorId && pcIds.has(t.actorId));
    const fresh = createInitialState(this.deps.scenario, this.deps.now());
    fresh.session.sceneBackgrounds = this.session.sceneBackgrounds;
    fresh.actors.push(
      ...pcs.map((a) => ({
        ...a,
        hp: a.maxHp,
        san: a.startSan,
        statusFlags: [],
        effects: [],
        earplugs: false,
        growthChecks: [],
        reactionsThisRound: 0,
      }))
    );
    fresh.tokens.push(...tokens.map((t) => ({ ...t, secretX: null, secretY: null, visibility: PUBLIC })));
    this.state = fresh;
    this.log("セッションを最初の状態に戻しました。");
  }
}

export function describeCheck(check: CheckResult): string {
  const difficulty = check.difficulty === "regular" ? "" : `・${DIFFICULTY_LABELS[check.difficulty]}`;
  const dice = check.bonus === 0 ? "" : `・${check.bonus > 0 ? "ボーナス" : "ペナルティ"}${Math.abs(check.bonus)}`;
  return `〈${check.skillName}〉${check.pushed ? "プッシュ " : ""}${check.roll}/${check.target}${difficulty}${dice} ${LEVEL_LABELS[check.level]}`;
}
