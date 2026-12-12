import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sample from "../scenario/sample.json";
import type { Scenario } from "../src/shared/scenario";
import type { ActionPayload, ActionType, ClientAttachment, ClientMessage, Pending } from "../src/shared/types";
import { Game } from "../src/worker/game";
import { createInitialState } from "../src/worker/initialState";
import { filterStateFor } from "../src/worker/projection";

const scenario = sample as unknown as Scenario;
const gm: ClientAttachment = { role: "gm", playerId: "gm", displayName: "GM" };
const p1: ClientAttachment = { role: "pl", playerId: "p1", displayName: "一" };
const p2: ClientAttachment = { role: "pl", playerId: "p2", displayName: "二" };

/** 出目を予約できる卓。予約がなければ 50 を出す */
function table(connected: string[] = []) {
  let ids = 0;
  const queue: number[] = [];
  const game = new Game(createInitialState(scenario, 0), {
    scenario,
    rng: () => queue.shift() ?? 0.45,
    now: () => 1000,
    newId: () => `id${++ids}`,
    connectedPlayerIds: () => connected,
  });
  game.addPlayer("p1", "一");
  game.addPlayer("p2", "二");
  return {
    game,
    send: (who: ClientAttachment, msg: ClientMessage) => game.handle(who, msg),
    /** 次の d100（ボーナスなし）の出目 */
    d100: (roll: number) => queue.push(((roll % 10 || 10) - 0.5) / 10, ((Math.floor((roll % 100) / 10) || 10) - 0.5) / 10),
    raw: (value: number, sides: number) => queue.push((value - 0.5) / sides),
    view: (who: ClientAttachment) => filterStateFor(game.state, who, scenario, []),
    actor: (id: string) => game.state.actors.find((a) => a.actorId === id)!,
    pending: <K extends Pending["kind"]>(kind: K) =>
      game.state.pendings.find((p) => p.kind === kind) as Extract<Pending, { kind: K }>,
    reserve: (who: ClientAttachment, actorId: string, actionType: ActionType, payload: Partial<ActionPayload> = {}, isSecret = false) =>
      game.handle(who, { type: "action:reserve", actorId, actionType, payload: { summary: "", ...payload }, isSecret }),
  };
}

describe("秘匿情報のフィルタリング", () => {
  it("予約中は準備状況だけを見せ、秘匿かどうかも GM の予約の有無も漏らさない", () => {
    const t = table();
    t.reserve(p1, "pc_p1", "investigate", { summary: "金庫をこっそり開ける", skillName: "鍵開け" }, true);
    t.reserve(gm, "enemy_pursuer", "move", { summary: "背後に回る" });
    const other = t.view(p2);
    expect(other.actionQueue).toHaveLength(1);
    expect(other.actionQueue[0]).toEqual({
      actionId: expect.any(String),
      actorId: "pc_p1",
      displayName: "一",
      status: "queued",
      isMasked: true,
      detail: null,
    });
    expect(JSON.stringify(other)).not.toContain("金庫");
    expect(JSON.stringify(other)).not.toContain("背後");
    expect(t.view(p1).actionQueue[0].detail?.payload.summary).toContain("金庫");
    expect(t.view(gm).actionQueue).toHaveLength(2);
  });

  it("解決フェーズでは秘匿行動とそのログを存在ごと除外する", () => {
    const t = table();
    t.reserve(p1, "pc_p1", "investigate", { summary: "金庫をこっそり開ける", skillName: "鍵開け" }, true);
    t.send(gm, { type: "action:begin_resolution" });
    expect(t.view(p2).actionQueue).toEqual([]);
    expect(t.view(p2).session.activeActionId).toBeNull();
    t.d100(40);
    t.send(gm, { type: "action:resolve_next" });
    expect(t.view(p2).waitingFor).toEqual([]);
    t.send(p1, { type: "pending:roll", pendingId: t.pending("roll").id, choice: "accept" });
    expect(JSON.stringify(t.view(p2))).not.toMatch(/金庫|鍵開け/);
    expect(JSON.stringify(t.view(p1))).toContain("鍵開け");
  });

  it("秘匿移動の座標は本人と GM だけに届く", () => {
    const t = table();
    t.send(p1, { type: "token:move", tokenId: "tok_p1", x: 12.5, y: 87.5, isSecretMove: true });
    const tokenOf = (who: ClientAttachment) => t.view(who).tokens.find((x) => x.tokenId === "tok_p1")!;
    expect(tokenOf(p1).secretX).toBe(12.5);
    expect(tokenOf(gm).secretX).toBe(12.5);
    expect(tokenOf(p2).secretX).toBeNull();
    expect(JSON.stringify(t.view(p2))).not.toContain("87.5");
    t.send(p1, { type: "token:reveal", tokenId: "tok_p1" });
    expect(tokenOf(p2).x).toBe(12.5);
  });

  it("未公開のコマ・敵の能力・資料・他シーンの情報を PL に送らない", () => {
    const t = table();
    t.send(gm, { type: "scene:switch", sceneId: "chase" });
    const json = JSON.stringify(t.view(p1));
    expect(json).not.toContain("enemy_pursuer");
    expect(json).not.toContain("日誌");
    expect(json).not.toContain("夜明け");
    expect(json).not.toContain("gmNote");
    const guide = t.view(p1).actors.find((a) => a.actorId === "npc_guide")!;
    expect(guide).toMatchObject({ vitals: null, detail: null });
    t.send(gm, { type: "token:set_visibility", tokenId: "chase_pursuer", visibility: { type: "allow", playerIds: ["p1"] } });
    expect(t.view(p1).tokens.some((x) => x.tokenId === "chase_pursuer")).toBe(true);
    expect(t.view(p2).tokens.some((x) => x.tokenId === "chase_pursuer")).toBe(false);
  });

  it("資料を1人だけに公開でき、ログもその人だけに届く", () => {
    const t = table();
    t.send(gm, { type: "clue:unlock", clueId: "clue_a", visibility: { type: "allow", playerIds: ["p1"] } });
    expect(t.view(p1).clues.map((c) => c.clueId)).toContain("clue_a");
    expect(t.view(p1).clues.every((c) => c.unlockedFor.type === "public")).toBe(true);
    expect(JSON.stringify(t.view(p2))).not.toContain("日誌");
  });
});

describe("権限", () => {
  it("PL は GM 操作と他人の探索者の操作ができない", () => {
    const t = table();
    const denied: ClientMessage[] = [
      { type: "scene:switch", sceneId: "end" },
      { type: "clue:unlock", clueId: "clue_a", visibility: { type: "public" } },
      { type: "dissonance:fire", output: "max" },
      { type: "room:reset" },
      { type: "actor:patch", actorId: "pc_p2", patch: { hp: 1 } },
      { type: "token:move", tokenId: "tok_p2", x: 1, y: 1 },
      { type: "token:move", tokenId: "start_guide", x: 1, y: 1 },
      { type: "roll:skill", actorId: "pc_p2", skillName: "目星", difficulty: "regular", bonus: 0, secret: false },
    ];
    for (const msg of denied) expect(() => t.send(p1, msg), msg.type).toThrow();
    expect(() => t.send(p1, { type: "nope" } as unknown as ClientMessage)).toThrow();
  });
  it("他人への割り込みには回答できない", () => {
    const t = table();
    t.send(gm, { type: "san:request", actorIds: ["pc_p1"], lossSuccess: "0", lossFail: "1", reason: "" });
    expect(() => t.send(p2, { type: "pending:san", pendingId: t.pending("san").id })).toThrow();
    expect(t.view(p2).waitingFor).toEqual(["一"]);
  });
  it("不正な入力を拒否する", () => {
    const t = table();
    expect(() => t.send(p1, { type: "actor:patch", actorId: "pc_p1", patch: { hp: "x" as never } })).toThrow();
    expect(() => t.send(p1, { type: "roll:expr", expr: "99999d99999", secret: false })).toThrow();
    t.send(p1, { type: "token:move", tokenId: "tok_p1", x: 9999, y: -5 });
    expect(t.game.state.tokens.find((x) => x.tokenId === "tok_p1")).toMatchObject({ x: 100, y: 0 });
  });
});

describe("予約 → 順次解決", () => {
  it("接続中の全員が確定すると自動で解決へ移る", () => {
    const t = table(["p1", "p2"]);
    t.reserve(p1, "pc_p1", "other", { summary: "待つ" });
    t.reserve(p2, "pc_p2", "other", { summary: "待つ" });
    const [a, b] = t.game.state.actionQueue;
    t.send(p1, { type: "action:lock", actionId: a.actionId });
    expect(t.game.state.session.phase).toBe("declaration");
    t.send(p2, { type: "action:lock", actionId: b.actionId });
    expect(t.game.state.session.phase).toBe("resolution");
  });

  it("戦闘は DEX 順、銃器準備は +50。探索の既定は宣言順", () => {
    const t = table();
    t.actor("pc_p1").stats = { ...t.actor("pc_p1").stats, dex: 80 };
    t.reserve(p2, "pc_p2", "other", { hasFirearmReady: true });
    t.reserve(p1, "pc_p1", "other");
    t.send(gm, { type: "session:set_mode", mode: "combat" });
    for (const i of [...t.game.state.actionQueue]) t.send(gm, { type: "action:withdraw", actionId: i.actionId });
    t.reserve(p1, "pc_p1", "other");
    t.reserve(p2, "pc_p2", "other", { hasFirearmReady: true });
    t.send(gm, { type: "action:begin_resolution" });
    expect(t.game.state.actionQueue.map((i) => i.actorId)).toEqual(["pc_p2", "pc_p1"]);
  });

  it("失敗時に幸運消費を選べ、幸運が減る。成長チェックは付かない", () => {
    const t = table();
    t.reserve(p1, "pc_p1", "skill", { skillName: "目星" });
    t.send(gm, { type: "action:begin_resolution" });
    t.d100(30);
    t.send(gm, { type: "action:resolve_next" });
    expect(t.pending("roll")).toMatchObject({ luckCost: 5, canPush: true });
    expect(() => t.send(gm, { type: "action:resolve_next" })).toThrow("回答待ち");
    expect(() => t.send(gm, { type: "action:next_round" })).toThrow("回答待ち");
    t.send(p1, { type: "pending:roll", pendingId: t.pending("roll").id, choice: "luck" });
    expect(t.actor("pc_p1")).toMatchObject({ luck: 45, growthChecks: [] });
    expect(t.game.state.actionQueue[0].status).toBe("resolved");
  });

  it("プッシュの結果は最終で、再び選択肢は出ない", () => {
    const t = table();
    t.d100(60);
    t.send(p1, { type: "roll:skill", actorId: "pc_p1", skillName: "目星", difficulty: "regular", bonus: 0, secret: false });
    t.d100(70);
    t.send(p1, { type: "pending:roll", pendingId: t.pending("roll").id, choice: "push" });
    expect(t.game.state.pendings).toEqual([]);
  });

  it("近接攻撃は防御側にだけ選択を出し、反撃が勝てば攻撃側が傷つく", () => {
    const t = table();
    t.reserve(p1, "pc_p1", "attack", { targetId: "enemy_pursuer" });
    t.send(gm, { type: "action:begin_resolution" });
    t.send(gm, { type: "action:resolve_next" });
    const reaction = t.pending("reaction");
    expect(reaction.playerId).toBe("gm");
    expect(t.view(p1).pendings).toEqual([]);
    t.d100(20); // 攻撃 25 以下: レギュラー
    t.d100(5); // 反撃: イクストリーム
    t.raw(2, 3);
    t.send(gm, { type: "pending:reaction", pendingId: reaction.id, reaction: "fight_back" });
    expect(t.actor("pc_p1").hp).toBe(10 - 2);
    expect(t.actor("enemy_pursuer").hp).toBe(12);
  });

  it("銃撃には反撃できず、遮蔽に成功すると射手にペナルティダイス", () => {
    const t = table();
    t.reserve(gm, "enemy_pursuer", "attack", { targetId: "pc_p1", weaponIndex: 0 });
    t.send(gm, { type: "action:begin_resolution" });
    t.send(gm, { type: "action:resolve_next" });
    const reaction = t.pending("reaction");
    expect(reaction).toMatchObject({ playerId: "p1", options: ["dodge", "none"] });
    expect(() => t.send(p1, { type: "pending:reaction", pendingId: reaction.id, reaction: "fight_back" })).toThrow();
  });

  it("先に倒れた相手への攻撃は、再選択かキャンセルを求める", () => {
    const t = table();
    t.reserve(p1, "pc_p1", "attack", { targetId: "enemy_pursuer" });
    t.send(gm, { type: "actor:damage", actorId: "enemy_pursuer", amount: 99, ignoreArmor: true });
    t.send(gm, { type: "action:begin_resolution" });
    t.send(gm, { type: "action:resolve_next" });
    t.send(p1, {
      type: "action:revise",
      pendingId: t.pending("reselect").id,
      actionType: "skill",
      payload: { summary: "手当てに切り替える", skillName: "応急手当" },
    });
    t.d100(10);
    t.send(gm, { type: "action:resolve_next" });
    expect(t.game.state.actionQueue[0]).toMatchObject({ status: "resolved", actionType: "skill" });
    expect(t.actor("pc_p1").growthChecks).toEqual(["応急手当"]);
  });
});

describe("不協和音", () => {
  it("耳栓は資料の公開後だけ使え、プッシュはできない", () => {
    const t = table();
    expect(() => t.send(p1, { type: "actor:earplugs", actorId: "pc_p1", on: true })).toThrow();
    t.send(gm, { type: "clue:unlock", clueId: "clue_a", visibility: { type: "public" } });
    t.send(p1, { type: "actor:earplugs", actorId: "pc_p1", on: true });
    t.d100(60); // p1 の1の位と10の位
    t.raw(7, 10); // p1 のボーナスダイス
    t.d100(40); // p2 は成功
    t.send(gm, { type: "dissonance:fire", output: "normal" });
    const roll = t.pending("roll");
    expect(roll.check).toMatchObject({ bonus: 1, kind: "dissonance", roll: 60 });
    expect(roll.canPush).toBe(false);
    expect(t.game.fx.at(-1)!.steps.some((s) => s.kind === "cutin" && s.cutin.kind === "glitch")).toBe(true);
    const san = t.actor("pc_p1").san;
    t.raw(3, 4);
    t.raw(5, 6);
    t.send(p1, { type: "pending:roll", pendingId: roll.id, choice: "accept" });
    expect(t.actor("pc_p1").san).toBe(san - 3);
    expect(t.actor("pc_p1").effects[0].skills).toContain("跳躍");
  });
});

describe("チェイス", () => {
  function chaseTable() {
    const t = table();
    t.send(gm, { type: "scene:switch", sceneId: "chase" });
    for (let i = 0; i < 4; i++) t.d100(40); // CON: p1, p2, 案内人, 追手
    t.d100(10); // 濃霧の〈目星〉成功
    t.send(gm, { type: "chase:start", runnerIds: ["pc_p1", "pc_p2"], pursuerIds: ["enemy_pursuer"], escortPresent: true });
    t.send(p1, { type: "chase:escort", mode: "support", carriers: ["pc_p1", "pc_p2"] });
    const spot = (id: string) => t.game.state.chase!.participants.find((p) => p.actorId === id)!;
    const move = (who: ClientAttachment, actorId: string, payload: Partial<ActionPayload> = {}) => {
      t.reserve(who, actorId, "chase_move", payload);
      t.send(gm, { type: "action:begin_resolution" });
      t.send(gm, { type: "action:resolve_next" });
    };
    return { ...t, spot, move };
  }

  it("障壁は突破するまで進めず、幸運で突破すれば進む", () => {
    const t = chaseTable();
    t.d100(60);
    t.move(p1, "pc_p1", { skillName: "STR" });
    expect(t.spot("pc_p1").spot).toBe(2);
    t.send(p1, { type: "pending:roll", pendingId: t.pending("roll").id, choice: "luck" });
    expect(t.spot("pc_p1").spot).toBe(3);
    expect(t.actor("pc_p1").luck).toBe(40);
  });

  it("イベントマスで演出と SAN チェックが起き、追手が足止めされる", () => {
    const t = chaseTable();
    t.send(gm, { type: "chase:set_spot", actorId: "pc_p1", spot: 3 });
    t.d100(5);
    t.move(p1, "pc_p1", { skillName: "ナビゲート" });
    expect(t.spot("pc_p1").spot).toBe(4);
    expect(t.game.state.chase!.eventFired).toBe(true);
    expect(t.game.state.pendings.filter((p) => p.kind === "san")).toHaveLength(2);
    expect(t.spot("enemy_pursuer").stun).toBe(1);
    const cutins = t.game.fx.flatMap((f) => f.steps).filter((s) => s.kind === "cutin").map((s) => s.cutin.kind);
    expect(cutins).toEqual(["apparition", "flash"]);
    expect(t.game.fx[1].startAt).toBeGreaterThan(t.game.fx[0].startAt);
    t.send(gm, { type: "chase:pursuers_move" });
    expect(t.spot("enemy_pursuer").spot).toBe(1);
  });

  it("能動行動モードでは自動で足止めしない", () => {
    const t = chaseTable();
    t.send(gm, { type: "chase:strike_mode", mode: "on_success" });
    t.send(gm, { type: "chase:set_spot", actorId: "pc_p1", spot: 3 });
    t.d100(5);
    t.move(p1, "pc_p1", { skillName: "ナビゲート" });
    expect(t.spot("enemy_pursuer").stun).toBe(0);
  });

  it("川辺は成功で追手を引き離し、橋の失敗は銃撃の予告を挟む", () => {
    const t = chaseTable();
    t.send(gm, { type: "chase:set_spot", actorId: "pc_p1", spot: 5 });
    t.send(gm, { type: "chase:set_spot", actorId: "enemy_pursuer", spot: 4 });
    t.d100(5);
    t.move(p1, "pc_p1", { branchId: "river" });
    expect(t.spot("enemy_pursuer").spot).toBe(3);
    expect(t.spot("pc_p1").spot).toBe(6);

    const u = chaseTable();
    u.send(gm, { type: "chase:set_spot", actorId: "pc_p1", spot: 5 });
    u.d100(99);
    u.move(p1, "pc_p1", { branchId: "bridge" });
    u.send(p1, { type: "pending:roll", pendingId: u.pending("roll")?.id ?? "", choice: "accept" });
    expect(u.actor("pc_p1").hp).toBe(10);
    u.send(p1, { type: "pending:gunfire", pendingId: u.pending("gunfire").id, choice: "cover" });
    expect(u.actor("pc_p1").hp).toBe(10);
    expect(u.spot("pc_p1")).toMatchObject({ spot: 6, used: 2 });
  });

  it("逆位相ノイズは追手を1マス下げる。同行者がいればボーナスダイス", () => {
    const t = chaseTable();
    t.send(gm, { type: "clue:unlock", clueId: "clue_a", visibility: { type: "public" } });
    t.d100(5);
    t.raw(9, 10);
    t.reserve(p1, "pc_p1", "counter_noise", { skillName: "電気修理" });
    t.send(gm, { type: "action:begin_resolution" });
    t.send(gm, { type: "action:resolve_next" });
    expect(t.spot("enemy_pursuer").spot).toBe(0);
    expect(t.game.state.session.dissonanceActive).toBe(false);
  });

  it("運ばれている同行者は担当者と一緒に進み、全員到達でゴールになる", () => {
    const t = chaseTable();
    for (const id of ["pc_p1", "pc_p2"]) t.send(gm, { type: "chase:set_spot", actorId: id, spot: 5 });
    expect(t.spot("npc_guide").spot).toBe(5);
    t.d100(5);
    t.move(p1, "pc_p1", { branchId: "river" });
    expect(t.game.state.chase!.goalReached).toBe(false);
    t.send(gm, { type: "action:next_round" });
    t.d100(5);
    t.move(p2, "pc_p2", { branchId: "river" });
    // 濃霧チェックに1回分の出目を使うため、出目によらず結果だけ確認する
    if (t.pending("roll")) t.send(p2, { type: "pending:roll", pendingId: t.pending("roll").id, choice: "accept" });
    expect(t.spot("pc_p2").spot).toBe(6);
    expect(t.game.state.chase!.goalReached).toBe(true);
  });

  it("途中でチェイスを終えても回答待ちが残らない", () => {
    const t = chaseTable();
    t.d100(60);
    t.move(p1, "pc_p1", { skillName: "STR" });
    t.send(gm, { type: "chase:end" });
    expect(t.game.state.pendings).toEqual([]);
    t.send(gm, { type: "action:next_round" });
  });
});

describe("最終選択とエンディング", () => {
  it("投票を集計し、同数なら確定しない", () => {
    const t = table();
    t.send(gm, { type: "choice:open", open: true });
    t.send(p1, { type: "choice:vote", itemId: "letter", vote: "keep" });
    t.send(p2, { type: "choice:vote", itemId: "letter", vote: "discard" });
    expect(Object.keys(t.view(p1).session.finalChoice.votes)).toEqual(["p1"]);
    expect(() => t.send(gm, { type: "choice:finalize" })).toThrow();
    t.send(p2, { type: "choice:vote", itemId: "letter", vote: "keep" });
    t.send(gm, { type: "choice:finalize" });
    expect(t.view(p1).session.finalChoice.result).toEqual({ letter: "keep" });
  });
  it("正気度回復と成長チェックを一度だけ適用する", () => {
    const t = table();
    Object.assign(t.actor("pc_p1"), { san: 40, growthChecks: ["目星"] });
    t.raw(4, 6); // 1d6
    t.raw(2, 3); // 同行者 1d3
    t.raw(80, 100); // 成長ロール: 25 を超える
    t.raw(7, 10);
    t.send(gm, { type: "ending:apply", endingId: "A", escortSurvived: true });
    expect(t.actor("pc_p1")).toMatchObject({ san: 46, growthChecks: [], skills: { 目星: 32 } });
    expect(() => t.send(gm, { type: "ending:apply", endingId: "A", escortSurvived: true })).toThrow();
  });
});

describe("シナリオデータの整合性", () => {
  const files = ["scenario/sample.json", "scenario/private.json"].filter((f) => existsSync(f));
  it.each(files)("%s の参照がすべて解決できる", (file) => {
    const s = JSON.parse(readFileSync(file, "utf8")) as Scenario;
    const has = (list: string[], ids: string[], label: string) => {
      for (const id of ids) expect(list, `${label}: ${id}`).toContain(id);
    };
    const clues = s.clues.map((c) => c.clueId);
    const macros = s.macros.map((m) => m.macroId);
    const actors = s.actors.map((a) => a.actorId);
    const scenes = s.scenes.map((x) => x.sceneId);
    for (const scene of s.scenes) {
      has(clues, [...scene.autoUnlock, ...scene.clueIds], scene.sceneId);
      has(macros, scene.macroIds, scene.sceneId);
    }
    has(scenes, [...s.tokens.map((x) => x.sceneId), s.chase.sceneId, s.chase.nextSceneId], "scene");
    has(actors, [...s.tokens.map((x) => x.actorId), ...s.chase.pursuerIds, s.chase.escortActorId], "actor");
    has(macros, [s.chase.eventMacroId, s.chase.strikeMacroId], "chase");
    has(clues, [s.dissonance.countermeasureClueId], "dissonance");
    expect(s.dissonance.table.map((r) => r.roll)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set([...clues, ...macros, ...actors, ...scenes]).size).toBe(
      clues.length + macros.length + actors.length + scenes.length
    );
  });
});
