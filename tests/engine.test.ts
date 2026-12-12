import { describe, expect, it } from "vitest";
import sample from "../scenario/sample.json";
import { getSkillValue, normalizeSkillName } from "../src/shared/coc";
import { parseIacharaCocofoliaJson } from "../src/shared/iacharaParser";
import type { Scenario } from "../src/shared/scenario";
import type { Actor, CheckResult, SuccessLevel, Weapon } from "../src/shared/types";
import * as chase from "../src/worker/engine/chaseEngine";
import { applyDamage, resolveMelee, rollDamage } from "../src/worker/engine/combatEngine";
import * as dice from "../src/worker/engine/dice";
import { applyDissonanceFailure, consumeEffects } from "../src/worker/engine/dissonanceEngine";
import { applySanLoss, sanCheck } from "../src/worker/engine/sanity";
import { buildPc } from "../src/worker/initialState";

const scenario = sample as unknown as Scenario;

/** 出したい目を順に返す乱数。[目, 面数] で指定する */
function rigged(...rolls: [value: number, sides: number][]): dice.Rng {
  const queue = rolls.map(([value, sides]) => (value - 0.5) / sides);
  return () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("乱数の指定が足りません");
    return next;
  };
}

/** d100 の目を rollD100 の振り順（1の位 → 10の位）に直す */
function d100(roll: number, ...otherTens: number[]): [number, number][] {
  const units = roll % 10;
  const tens = Math.floor((roll % 100) / 10);
  return [units, tens, ...otherTens].map((n) => [n === 0 ? 10 : n, 10]);
}

const pc = (patch: Partial<Actor> = {}): Actor => ({ ...buildPc("p1", "テスト"), ...patch });
const check = (level: SuccessLevel): CheckResult => ({
  kind: "combat",
  skillName: "x",
  value: 50,
  difficulty: "regular",
  target: 50,
  bonus: 0,
  tens: [0],
  units: 0,
  roll: 0,
  level,
  success: !["failure", "fumble"].includes(level),
  pushed: false,
  luckSpent: 0,
});

describe("成功度", () => {
  it.each([
    [1, 10, "critical"],
    [10, 50, "extreme"],
    [11, 50, "hard"],
    [25, 50, "hard"],
    [26, 50, "regular"],
    [50, 50, "regular"],
    [51, 50, "failure"],
    [99, 50, "failure"],
    [100, 50, "fumble"],
    [95, 49, "failure"],
    [96, 49, "fumble"],
    [100, 99, "fumble"],
  ] as const)("出目%i 技能%i → %s", (roll, value, level) => {
    expect(dice.successLevel(roll, value)).toBe(level);
  });

  it("ハード以上では、必要値が50未満かどうかでファンブル域が決まる", () => {
    expect(dice.successLevel(96, 80, "hard")).toBe("fumble");
    expect(dice.successLevel(96, 80, "regular")).toBe("failure");
  });

  it("技能値が足りなくても 01 は必ず成功する", () => {
    const result = dice.makeCheck({ kind: "skill", skillName: "x", value: 3, difficulty: "extreme" }, rigged(...d100(1)));
    expect(result.success).toBe(true);
  });
});

describe("ボーナス・ペナルティダイス", () => {
  it("ボーナスは低い方、ペナルティは高い方を採る", () => {
    expect(dice.rollD100(1, rigged(...d100(75, 2))).roll).toBe(25);
    expect(dice.rollD100(-1, rigged(...d100(25, 7))).roll).toBe(75);
  });
  it("00 と 0 の組は 100 として比べる", () => {
    expect(dice.rollD100(1, rigged(...d100(100, 3))).roll).toBe(30);
    expect(dice.rollD100(-1, rigged(...d100(30, 0))).roll).toBe(100);
  });
  it("2個を超えない", () => {
    expect(dice.rollD100(5, rigged(...d100(95, 5, 3))).tens).toHaveLength(3);
  });
});

describe("幸運消費とプッシュ", () => {
  const roll = (kind: CheckResult["kind"], value: number, result: number, difficulty: CheckResult["difficulty"] = "regular") =>
    dice.makeCheck({ kind, skillName: "x", value, difficulty }, rigged(...d100(result)));

  it("必要な成功度までの差がコストになる", () => {
    expect(dice.luckCost(roll("skill", 50, 62))).toBe(12);
    expect(dice.luckCost(roll("skill", 50, 40, "hard"))).toBe(15);
    const spent = dice.spendLuck(roll("skill", 50, 40, "hard"));
    expect(spent).toMatchObject({ success: true, level: "hard", luckSpent: 15 });
  });
  it("幸運・正気度・ファンブル・プッシュ後には使えない", () => {
    expect(dice.luckCost(roll("luck", 50, 62))).toBeNull();
    expect(dice.luckCost(roll("san", 50, 62))).toBeNull();
    expect(dice.luckCost(roll("skill", 40, 97))).toBeNull();
    expect(dice.luckCost({ ...roll("skill", 50, 62), pushed: true })).toBeNull();
  });
  it("不協和音は幸運だけ、戦闘とチェイスもプッシュ不可", () => {
    expect(dice.canPush(roll("skill", 50, 62))).toBe(true);
    for (const kind of ["dissonance", "combat", "chase"] as const) {
      expect(dice.canPush(roll(kind, 50, 62))).toBe(false);
      expect(dice.luckCost(roll(kind, 50, 62))).toBe(12);
    }
  });
});

describe("ダイス式", () => {
  it("和・差・定数を扱う", () => {
    expect(dice.rollDice("2d6+1+1d4", rigged([3, 6], [4, 6], [2, 4]))).toBe(10);
    expect(dice.rollDice("1d3-1", rigged([1, 3]))).toBe(0);
    expect(dice.maxDice("2d6+1+1d4")).toBe(17);
    expect(dice.maxDice("-2")).toBe(-2);
  });
  it("不正な式を拒否する", () => {
    for (const bad of ["", "abc", "1d", "999d6", "1d6;", "1d0", "1".repeat(50)]) {
      expect(() => dice.rollDice(bad, Math.random), bad).toThrow();
    }
  });
});

describe("戦闘", () => {
  const knife: Weapon = { name: "ナイフ", skill: "x", damage: "1d4", firearm: false, impale: true };
  const rifle: Weapon = { name: "ライフル", skill: "x", damage: "2d6+1", firearm: true, impale: true };
  const fist: Weapon = { name: "素手", skill: "x", damage: "1d3", firearm: false, impale: false };

  it("同じ成功度なら、反撃には攻撃側・回避には防御側が勝つ", () => {
    expect(resolveMelee(check("hard"), check("hard"), "fight_back")).toBe("attacker");
    expect(resolveMelee(check("hard"), check("hard"), "dodge")).toBe("none");
    expect(resolveMelee(check("regular"), check("hard"), "fight_back")).toBe("defender");
    expect(resolveMelee(check("failure"), check("failure"), "fight_back")).toBe("none");
    expect(resolveMelee(check("regular"), null, "none")).toBe("attacker");
  });
  it("イクストリームでは貫通武器に追加ロールが乗る", () => {
    expect(rollDamage(knife, "+1d4", true, rigged([2, 4])).total).toBe(4 + 4 + 2);
    expect(rollDamage(fist, "+1d4", true, rigged()).total).toBe(7);
  });
  it("銃器に DB は乗らない", () => {
    expect(rollDamage(rifle, "+1d4", false, rigged([1, 6], [1, 6])).total).toBe(3);
  });
  it("装甲で減らしてから重症を判定する", () => {
    const target = pc({ hp: 13, maxHp: 13, armor: 4 });
    expect(applyDamage(target, 10, false, rigged()).actor).toMatchObject({ hp: 7, statusFlags: [] });
    const hard = applyDamage(target, 11, false, rigged(...d100(99)));
    expect(hard.actor.hp).toBe(6);
    expect(hard.actor.statusFlags).toEqual(["重症", "転倒", "気絶"]);
  });
  it("HP0 は、重症があれば瀕死、なければ気絶", () => {
    expect(applyDamage(pc({ hp: 2 }), 3, false, rigged()).actor.statusFlags).toEqual(["気絶"]);
    expect(applyDamage(pc({ hp: 6 }), 6, false, rigged()).actor.statusFlags).toContain("瀕死");
    expect(applyDamage(pc(), 11, false, rigged()).actor.statusFlags).toEqual(["死亡"]);
  });
});

describe("正気度", () => {
  it("5点以上の喪失でアイデアロール。成功すると一時的狂気", () => {
    const hit = applySanLoss(pc({ san: 60, startSan: 60 }), 5, rigged(...d100(20)));
    expect(hit.actor.statusFlags).toEqual(["一時的狂気"]);
    const safe = applySanLoss(pc({ san: 60, startSan: 60 }), 5, rigged(...d100(90)));
    expect(safe.actor.statusFlags).toEqual([]);
  });
  it("累計で開始時の20%を失うと不定の狂気", () => {
    const first = applySanLoss(pc({ san: 50, startSan: 50 }), 4, rigged());
    expect(first.actor.statusFlags).not.toContain("不定の狂気");
    expect(applySanLoss({ ...first.actor, san: 44 }, 4, rigged()).actor.statusFlags).toContain("不定の狂気");
  });
  it("ファンブルは最大値を失う", () => {
    expect(sanCheck(pc(), "1", "1d6", rigged(...d100(100), ...d100(99))).loss).toBe(6);
  });
});

describe("不協和音", () => {
  const ids = () => "id";
  it("失敗すると正気度喪失と発作を受け、次の対象技能で消費する", () => {
    const { actor, loss } = applyDissonanceFailure(pc(), "normal", scenario.dissonance, ids, rigged([2, 4], [1, 6]));
    expect(loss).toBe(2);
    expect(consumeEffects(actor, "跳躍").bonus).toBe(0);
    const used = consumeEffects(actor, "〈目星〉");
    expect(used.bonus).toBe(-1);
    expect(used.actor.effects).toEqual([]);
  });
  it("発作4は正気度を追加で1失う", () => {
    const { actor, loss } = applyDissonanceFailure(pc(), "normal", scenario.dissonance, ids, rigged([2, 4], [4, 6]));
    expect(loss).toBe(3);
    expect(actor.effects).toEqual([]);
  });
  it("発作3はチェイスの移動アクションに効き、技能判定には影響しない", () => {
    const { actor } = applyDissonanceFailure(pc(), "max", scenario.dissonance, ids, rigged([1, 6], [3, 6]));
    expect(actor.effects[0]).toMatchObject({ kind: "chase_action", luckCostToClear: 10 });
    expect(consumeEffects(actor, "DEX").bonus).toBe(0);
  });
});

describe("チェイス", () => {
  const def = scenario.chase;
  const a = pc({ actorId: "a", mov: 8 });
  const b = pc({ actorId: "b", mov: 8 });
  const guide = pc({ actorId: "npc_guide", mov: 5 });
  const enemy = pc({ actorId: "enemy_pursuer", mov: 8 });
  const actors = [a, b, guide, enemy];
  const regular = d100(40);
  const start = (escortPresent: boolean) =>
    chase.startChase(
      { runnerIds: ["a", "b"], pursuerIds: ["enemy_pursuer"], escortPresent },
      actors,
      def,
      rigged(...regular, ...regular, ...regular, ...(escortPresent ? regular : []))
    ).chase;
  const movOf = (state: ReturnType<typeof start>, id: string) => state.participants.find((p) => p.actorId === id)!;

  it("CON ロールで MOV を補正する", () => {
    expect(chase.conModifier(check("extreme"))).toBe(1);
    expect(chase.conModifier(check("regular"))).toBe(0);
    expect(chase.conModifier(check("failure"))).toBe(-1);
  });
  it("初期配置と移動アクション数", () => {
    const state = start(false);
    expect(movOf(state, "a")).toMatchObject({ spot: 2, mov: 8, actions: 1 });
    expect(movOf(state, "enemy_pursuer")).toMatchObject({ spot: 1, actions: 1 });
  });
  it("護衛方法で MOV と移動アクションが変わる", () => {
    const walk = start(true);
    // 自力で歩くと一番遅い参加者（MOV5）が基準になる
    expect(movOf(walk, "a").actions).toBe(4);
    const escort = (mode: "carry" | "support" | "left", carriers: string[]) =>
      chase.recompute({ ...walk, escort: { actorId: "npc_guide", mode, carriers } }, actors, def);
    const carry = escort("carry", ["a"]);
    expect(movOf(carry, "a")).toMatchObject({ mov: 7, actions: 1 });
    expect(movOf(carry, "enemy_pursuer").actions).toBe(2);
    expect(movOf(escort("support", ["a", "b"]), "a")).toMatchObject({ mov: 8, actions: 1 });
    expect(movOf(escort("left", []), "enemy_pursuer").actions).toBe(1);
    expect(() => chase.validateEscort("support", ["a"])).toThrow();
  });
  it("追手は濃霧の〈目星〉に失敗すると移動アクション -1", () => {
    const lost = chase.beginRound(start(false), actors, def, rigged(...d100(80))).chase;
    expect(chase.actionsLeft(movOf(lost, "enemy_pursuer"))).toBe(0);
    const kept = chase.beginRound(start(false), actors, def, rigged(...d100(10))).chase;
    expect(chase.actionsLeft(movOf(kept, "enemy_pursuer"))).toBe(1);
  });
  it("足止めは必ず1ラウンド分の行動を奪う", () => {
    const before = chase.stunPursuers(start(false));
    expect(chase.actionsLeft(movOf(before, "enemy_pursuer"))).toBe(0);
    expect(chase.actionsLeft(movOf(chase.advanceRound(before), "enemy_pursuer"))).toBe(1);
    const acted = chase.stunPursuers(chase.updateParticipant(start(false), "enemy_pursuer", { used: 1 }));
    const next = chase.advanceRound(acted);
    expect(chase.actionsLeft(movOf(next, "enemy_pursuer"))).toBe(0);
    expect(chase.actionsLeft(movOf(chase.advanceRound(next), "enemy_pursuer"))).toBe(1);
  });
  it("使いすぎた移動アクションは次ラウンドへ持ち越す", () => {
    const debt = chase.advanceRound(chase.updateParticipant(start(false), "a", { used: 2 }));
    expect(chase.actionsLeft(movOf(debt, "a"))).toBe(0);
    expect(chase.actionsLeft(movOf(chase.advanceRound(debt), "a"))).toBe(1);
  });
});

describe("技能名といあキャラ取り込み", () => {
  it("表記ゆれを吸収し、未記載の技能は初期値を使う", () => {
    expect(normalizeSkillName("射撃：ライフル")).toBe(normalizeSkillName("射撃（ライフル）"));
    const actor = pc({ skills: { "運転(自動車)": 60 } });
    expect(getSkillValue(actor, "運転（自動車）")).toBe(60);
    expect(getSkillValue(actor, "回避")).toBe(25);
    expect(getSkillValue(actor, "目星")).toBe(25);
    expect(getSkillValue(actor, "アイデア")).toBe(50);
  });
  it("CC と CCB の両方を読み、DB・ビルド・MOV を補う", () => {
    const parsed = parseIacharaCocofoliaJson(
      JSON.stringify({
        kind: "character",
        data: {
          name: "白石 透",
          status: [
            { label: "HP", value: 13, max: 13 },
            { label: "MP", value: 11, max: 11 },
            { label: "SAN", value: 55, max: 99 },
            { label: "幸運", value: 60, max: 99 },
          ],
          params: [
            { label: "STR", value: "70" },
            { label: "CON", value: "60" },
            { label: "SIZ", value: "70" },
            { label: "DEX", value: "65" },
            { label: "INT", value: "75" },
            { label: "POW", value: "55" },
          ],
          commands: "CC<=55 【正気度ロール】\nCC<=70 【目星】\nCCB<=45 【聞き耳】\nCC(1)<=30 【射撃（拳銃）】\n1d3+1d4 【ダメージ】",
        },
      })
    );
    expect(parsed).toMatchObject({ name: "白石 透", hp: 13, san: 55, luck: 60, db: "+1d4", build: 1, mov: 8 });
    expect(parsed.skills).toEqual({ 目星: 70, 聞き耳: 45, "射撃（拳銃）": 30 });
  });
  it("壊れた JSON はわかる言葉で断る", () => {
    expect(() => parseIacharaCocofoliaJson("{")).toThrow("JSON");
    expect(() => parseIacharaCocofoliaJson("{}")).toThrow("キャラクター名");
  });
});
