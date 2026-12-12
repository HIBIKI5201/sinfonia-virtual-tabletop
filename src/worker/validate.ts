import type {
  ActionPayload,
  ActionType,
  ActorPatch,
  Difficulty,
  Visibility,
  Weapon,
} from "../shared/types";
import { parseDice } from "./engine/dice";

/** クライアントから届く値は型を信用せず、ここを通してから使う */

export function str(v: unknown, max: number, label = "文字列"): string {
  if (typeof v !== "string") throw new Error(`${label}が不正です。`);
  return v.slice(0, max);
}

export function num(v: unknown, min: number, max: number, label = "数値"): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${label}が不正です。`);
  return Math.max(min, Math.min(max, v));
}

export function int(v: unknown, min: number, max: number, label = "数値"): number {
  return Math.round(num(v, min, max, label));
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], label = "値"): T {
  if (!allowed.includes(v as T)) throw new Error(`${label}が不正です。`);
  return v as T;
}

export function strList(v: unknown, maxItems: number, maxLen = 80): string[] {
  if (!Array.isArray(v)) throw new Error("一覧が不正です。");
  return v.slice(0, maxItems).map((s) => str(s, maxLen));
}

export function diceExpr(v: unknown): string {
  const s = str(v, 40, "ダイス式").trim();
  parseDice(s);
  return s;
}

export function visibility(v: unknown): Visibility {
  const o = v as Visibility | null;
  const type = oneOf(o?.type, ["public", "gm_only", "allow"] as const, "公開範囲");
  return type === "allow"
    ? { type, playerIds: strList((o as { playerIds?: unknown }).playerIds, 10) }
    : { type };
}

export function skills(v: unknown): Record<string, number> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("技能一覧が不正です。");
  const out: [string, number][] = [];
  for (const [name, value] of Object.entries(v).slice(0, 150)) {
    const key = name.trim().slice(0, 40);
    if (key) out.push([key, int(value, 0, 999, `技能「${key}」`)]);
  }
  return Object.fromEntries(out);
}

export function weapons(v: unknown): Weapon[] {
  if (!Array.isArray(v)) throw new Error("武器一覧が不正です。");
  return v.slice(0, 10).map((w: Partial<Weapon>) => ({
    name: str(w?.name, 40, "武器名"),
    skill: str(w?.skill, 40, "武器の技能"),
    damage: diceExpr(w?.damage),
    firearm: Boolean(w?.firearm),
    impale: Boolean(w?.impale),
  }));
}

export function actorPatch(v: unknown): ActorPatch {
  const p = (v ?? {}) as ActorPatch;
  const out: ActorPatch = {};
  if (p.name !== undefined) out.name = str(p.name, 40, "名前").trim() || "名無し";
  if (p.hp !== undefined) out.hp = int(p.hp, 0, 999, "HP");
  if (p.maxHp !== undefined) out.maxHp = int(p.maxHp, 1, 999, "最大HP");
  if (p.mp !== undefined) out.mp = int(p.mp, 0, 999, "MP");
  if (p.san !== undefined) out.san = int(p.san, 0, 99, "SAN");
  if (p.luck !== undefined) out.luck = int(p.luck, 0, 99, "幸運");
  if (p.mov !== undefined) out.mov = int(p.mov, 1, 30, "MOV");
  if (p.armor !== undefined) out.armor = int(p.armor, 0, 99, "装甲");
  if (p.db !== undefined) out.db = diceExpr(p.db);
  if (p.statusFlags !== undefined) out.statusFlags = strList(p.statusFlags, 12, 20);
  if (p.skills !== undefined) out.skills = skills(p.skills);
  if (p.weapons !== undefined) out.weapons = weapons(p.weapons);
  return out;
}

const ACTION_TYPES = [
  "move",
  "secret_move",
  "investigate",
  "skill",
  "attack",
  "chase_move",
  "counter_noise",
  "item",
  "other",
] as const satisfies readonly ActionType[];

export const DIFFICULTIES = ["regular", "hard", "extreme"] as const satisfies readonly Difficulty[];

export function actionType(v: unknown): ActionType {
  return oneOf(v, ACTION_TYPES, "行動の種類");
}

export function actionPayload(v: unknown): ActionPayload {
  const p = (v ?? {}) as ActionPayload;
  const out: ActionPayload = { summary: str(p.summary ?? "", 300, "行動内容").trim() };
  if (p.skillName) out.skillName = str(p.skillName, 40, "技能名");
  if (p.difficulty) out.difficulty = oneOf(p.difficulty, DIFFICULTIES, "難易度");
  if (p.bonus !== undefined) out.bonus = int(p.bonus, -2, 2, "ボーナス");
  if (p.targetId) out.targetId = str(p.targetId, 80, "対象");
  if (p.weaponIndex !== undefined) out.weaponIndex = int(p.weaponIndex, 0, 9, "武器");
  if (p.x !== undefined) out.x = num(p.x, 0, 100, "座標");
  if (p.y !== undefined) out.y = num(p.y, 0, 100, "座標");
  if (p.steps !== undefined) out.steps = int(p.steps, 1, 5, "移動数");
  if (p.branchId) out.branchId = str(p.branchId, 40, "分岐");
  if (p.hasFirearmReady) out.hasFirearmReady = true;
  return out;
}
