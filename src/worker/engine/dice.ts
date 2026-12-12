import { CHECK_RULES } from "../../shared/scenario";
import type { CheckKind, CheckResult, Difficulty, SuccessLevel } from "../../shared/types";

/** [0, 1) を返す乱数。テストでは差し替える */
export type Rng = () => number;

export function cryptoRng(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 2 ** 32;
}

export function die(sides: number, rng: Rng): number {
  return Math.floor(rng() * sides) + 1;
}

const LEVEL_RANK: Record<SuccessLevel, number> = {
  fumble: 0,
  failure: 1,
  regular: 2,
  hard: 3,
  extreme: 4,
  critical: 5,
};

export function levelRank(level: SuccessLevel): number {
  return LEVEL_RANK[level];
}

export function targetFor(value: number, difficulty: Difficulty): number {
  if (difficulty === "hard") return Math.floor(value / 2);
  if (difficulty === "extreme") return Math.floor(value / 5);
  return value;
}

/** ボーナス／ペナルティは相殺後、最大2個まで */
export function rollD100(bonus: number, rng: Rng): { roll: number; tens: number[]; units: number } {
  const net = Math.max(-2, Math.min(2, Math.trunc(bonus)));
  const units = die(10, rng) % 10;
  const tens = Array.from({ length: 1 + Math.abs(net) }, () => die(10, rng) % 10);
  const totals = tens.map((t) => (t * 10 + units === 0 ? 100 : t * 10 + units));
  return { roll: net >= 0 ? Math.min(...totals) : Math.max(...totals), tens, units };
}

/** 成功度。ファンブル域は「成功に必要な値」が 50 未満なら 96〜100、50 以上なら 100 */
export function successLevel(roll: number, value: number, difficulty: Difficulty = "regular"): SuccessLevel {
  if (roll === 1) return "critical";
  if (roll === 100 || (targetFor(value, difficulty) < 50 && roll >= 96)) return "fumble";
  if (roll <= Math.floor(value / 5)) return "extreme";
  if (roll <= Math.floor(value / 2)) return "hard";
  if (roll <= value) return "regular";
  return "failure";
}

export function isSuccess(level: SuccessLevel, difficulty: Difficulty): boolean {
  return LEVEL_RANK[level] >= (difficulty === "extreme" ? 4 : difficulty === "hard" ? 3 : 2);
}

export interface CheckInput {
  kind: CheckKind;
  skillName: string;
  value: number;
  difficulty?: Difficulty;
  bonus?: number;
  pushed?: boolean;
}

export function makeCheck(input: CheckInput, rng: Rng): CheckResult {
  const difficulty = input.difficulty ?? "regular";
  const bonus = Math.max(-2, Math.min(2, Math.trunc(input.bonus ?? 0)));
  const { roll, tens, units } = rollD100(bonus, rng);
  const level = successLevel(roll, input.value, difficulty);
  return {
    kind: input.kind,
    skillName: input.skillName,
    value: input.value,
    difficulty,
    target: targetFor(input.value, difficulty),
    bonus,
    tens,
    units,
    roll,
    level,
    success: isSuccess(level, difficulty),
    pushed: input.pushed ?? false,
    luckSpent: 0,
  };
}

/** 幸運消費で成功にするためのコスト。許可されない判定なら null */
export function luckCost(check: CheckResult): number | null {
  if (check.success || check.pushed || check.level === "fumble") return null;
  if (!CHECK_RULES[check.kind].luck || check.target < 1) return null;
  return check.roll - check.target;
}

export function canPush(check: CheckResult): boolean {
  return !check.success && !check.pushed && check.level !== "fumble" && CHECK_RULES[check.kind].push;
}

export function spendLuck(check: CheckResult): CheckResult {
  const cost = luckCost(check);
  if (cost === null) throw new Error("この判定では幸運を消費できません。");
  return { ...check, level: check.difficulty, success: true, luckSpent: cost };
}

interface DiceTerm {
  sign: 1 | -1;
  count: number;
  /** 1 は固定値 */
  sides: number;
}

const TERM = String.raw`(?:\d{0,2}d\d{1,4}|\d{1,4})`;
const DICE_PATTERN = new RegExp(`^[+-]?${TERM}(?:[+-]${TERM}){0,9}$`);

export function parseDice(expr: string): DiceTerm[] {
  const compact = expr.normalize("NFKC").toLowerCase().replace(/\s/g, "");
  if (!DICE_PATTERN.test(compact)) throw new Error(`ダイス式を解釈できません: ${expr.slice(0, 40)}`);
  return [...compact.matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/g)].map((m) => {
    const sign = m[1] === "-" ? -1 : 1;
    if (m[4] !== undefined) return { sign, count: Number(m[4]), sides: 1 };
    const sides = Number(m[3]);
    if (sides < 1) throw new Error("ダイスの面数が不正です。");
    return { sign, count: m[2] === "" ? 1 : Number(m[2]), sides };
  });
}

export function rollDice(expr: string, rng: Rng): number {
  return parseDice(expr).reduce((sum, t) => {
    if (t.sides === 1) return sum + t.sign * t.count;
    let part = 0;
    for (let i = 0; i < t.count; i++) part += die(t.sides, rng);
    return sum + t.sign * part;
  }, 0);
}

export function maxDice(expr: string): number {
  return parseDice(expr).reduce((sum, t) => sum + (t.sign === 1 ? t.count * t.sides : -t.count), 0);
}
