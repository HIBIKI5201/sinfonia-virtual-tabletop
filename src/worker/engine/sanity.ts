import type { Actor, CheckResult } from "../../shared/types";
import { makeCheck, maxDice, rollDice, type Rng } from "./dice";

export interface SanLossResult {
  actor: Actor;
  loss: number;
  ideaCheck: CheckResult | null;
  notes: string[];
}

export function addFlag(actor: Actor, flag: string): Actor {
  return actor.statusFlags.includes(flag) ? actor : { ...actor, statusFlags: [...actor.statusFlags, flag] };
}

/**
 * 正気度を減らし、狂気を判定する。
 * - 1回で5点以上: 〈アイデア〉。成功すると一時的狂気
 * - セッション開始時の 1/5 以上を累計で喪失: 不定の狂気
 */
export function applySanLoss(source: Actor, amount: number, rng: Rng): SanLossResult {
  const loss = Math.max(0, Math.min(source.san, amount));
  let actor: Actor = { ...source, san: source.san - loss };
  const notes: string[] = [];
  let ideaCheck: CheckResult | null = null;
  if (loss === 0) return { actor, loss, ideaCheck, notes };

  if (loss >= 5 && actor.san > 0) {
    ideaCheck = makeCheck({ kind: "san", skillName: "アイデア", value: actor.stats.int }, rng);
    const result = `〈アイデア〉${ideaCheck.roll}/${ideaCheck.value}`;
    if (ideaCheck.success) {
      actor = addFlag(actor, "一時的狂気");
      notes.push(`${result} 成功：一時的狂気に陥る`);
    } else {
      notes.push(`${result} 失敗：狂気を免れる`);
    }
  }
  const lost = actor.startSan - actor.san;
  if (lost * 5 >= actor.startSan && !actor.statusFlags.includes("不定の狂気")) {
    actor = addFlag(actor, "不定の狂気");
    notes.push(`累計${lost}点喪失（開始時の20%以上）：不定の狂気`);
  }
  if (actor.san === 0) {
    actor = addFlag(actor, "永久的狂気");
    notes.push("正気度0：永久的狂気");
  }
  return { actor, loss, ideaCheck, notes };
}

export function sanCheck(
  source: Actor,
  lossSuccess: string,
  lossFail: string,
  rng: Rng
): SanLossResult & { check: CheckResult } {
  const check = makeCheck({ kind: "san", skillName: "正気度", value: source.san }, rng);
  const amount =
    check.level === "fumble" ? maxDice(lossFail) : rollDice(check.success ? lossSuccess : lossFail, rng);
  return { ...applySanLoss(source, amount, rng), check };
}
