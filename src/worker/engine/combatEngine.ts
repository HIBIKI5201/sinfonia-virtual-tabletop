import type { Actor, CheckResult, Reaction, Weapon } from "../../shared/types";
import { levelRank, makeCheck, maxDice, rollDice, type Rng } from "./dice";
import { addFlag } from "./sanity";

export type Winner = "attacker" | "defender" | "none";

/** 近接の対抗。同じ成功度なら、反撃は攻撃側・回避は防御側が勝つ */
export function resolveMelee(attack: CheckResult, defense: CheckResult | null, reaction: Reaction): Winner {
  if (reaction === "none" || !defense) return attack.success ? "attacker" : "none";
  const a = attack.success ? levelRank(attack.level) : -1;
  const d = defense.success ? levelRank(defense.level) : -1;
  if (a < 0 && d < 0) return "none";
  if (reaction === "dodge") return a > d ? "attacker" : "none";
  return a >= d ? "attacker" : "defender";
}

export interface DamageRoll {
  total: number;
  detail: string;
}

/**
 * ダメージ。extreme は「攻撃側がイクストリーム以上で成功した」場合だけ真にする（反撃側は対象外）。
 * 貫通武器は最大値＋もう一度ロール、それ以外は最大値。銃器に DB は乗らない。
 */
export function rollDamage(weapon: Weapon, db: string, extreme: boolean, rng: Rng): DamageRoll {
  const dbExpr = !weapon.firearm && db && db !== "0" ? db : null;
  if (extreme) {
    const max = Math.max(0, maxDice(weapon.damage) + (dbExpr ? maxDice(dbExpr) : 0));
    if (!weapon.impale) return { total: max, detail: `最大値${max}` };
    const extra = rollDice(weapon.damage, rng);
    return { total: max + extra, detail: `貫通 最大値${max}＋${extra}` };
  }
  const base = rollDice(weapon.damage, rng);
  const bonus = dbExpr ? rollDice(dbExpr, rng) : 0;
  return {
    total: Math.max(0, base + bonus),
    detail: dbExpr ? `${weapon.damage}=${base}, DB=${bonus}` : `${weapon.damage}=${base}`,
  };
}

export interface DamageResult {
  actor: Actor;
  dealt: number;
  conCheck: CheckResult | null;
  notes: string[];
}

/** 装甲を引いて HP を減らし、重症・気絶・瀕死・死亡を判定する */
export function applyDamage(source: Actor, raw: number, ignoreArmor: boolean, rng: Rng): DamageResult {
  const dealt = Math.max(0, raw - (ignoreArmor ? 0 : source.armor));
  const notes: string[] = [];
  if (!ignoreArmor && source.armor > 0 && raw > 0) notes.push(`装甲${source.armor}で軽減`);
  let actor: Actor = { ...source, hp: Math.max(0, source.hp - dealt) };
  let conCheck: CheckResult | null = null;
  if (dealt === 0) return { actor, dealt, conCheck, notes };

  if (dealt > source.maxHp) {
    notes.push("最大HPを超える一撃：即死");
    return { actor: addFlag(actor, "死亡"), dealt, conCheck, notes };
  }
  const major = dealt * 2 >= source.maxHp;
  if (major) {
    actor = addFlag(addFlag(actor, "重症"), "転倒");
    notes.push("重症・転倒");
  }
  if (actor.hp === 0) {
    actor = addFlag(actor, "気絶");
    if (actor.statusFlags.includes("重症")) {
      actor = addFlag(actor, "瀕死");
      notes.push("HP0（重症あり）：瀕死");
    } else {
      notes.push("HP0：気絶");
    }
  } else if (major) {
    conCheck = makeCheck({ kind: "con", skillName: "CON", value: actor.stats.con }, rng);
    const result = `CONロール ${conCheck.roll}/${conCheck.value}`;
    if (conCheck.success) {
      notes.push(`${result} 成功：意識を保つ`);
    } else {
      actor = addFlag(actor, "気絶");
      notes.push(`${result} 失敗：気絶`);
    }
  }
  return { actor, dealt, conCheck, notes };
}

export function isIncapacitated(actor: Actor): boolean {
  return actor.statusFlags.some((f) => f === "気絶" || f === "瀕死" || f === "死亡");
}
