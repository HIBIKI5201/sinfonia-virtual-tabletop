import type { ActorStats } from "./types";

export interface ParsedIacharaActor {
  name: string;
  stats: ActorStats;
  skills: Record<string, number>;
  hp: number;
  maxHp: number;
  mp: number;
  san: number;
  startSan: number;
  luck: number;
  mov: number;
  db: string;
  build: number;
}

interface CocofoliaStatusItem {
  label?: string;
  value?: number | string;
  max?: number | string;
}

interface CocofoliaParamItem {
  label?: string;
  value?: number | string;
}

interface CocofoliaClipboardJson {
  kind?: string;
  data?: {
    name?: string;
    status?: CocofoliaStatusItem[];
    params?: CocofoliaParamItem[];
    commands?: string;
  };
}

function toNum(v: number | string | undefined, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const parsed = Number.parseInt(v.replace(/[^\d-]/g, ""), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** CoC 第7版公式表に基づく DB・ビルド算出 */
export function calcDbAndBuild7th(
  str: number,
  siz: number
): { db: string; build: number } {
  const total = str + siz;
  if (total <= 64) return { db: "-2", build: -2 };
  if (total <= 84) return { db: "-1", build: -1 };
  if (total <= 124) return { db: "0", build: 0 };
  if (total <= 164) return { db: "+1d4", build: 1 };
  if (total <= 204) return { db: "+1d6", build: 2 };
  return { db: "+2d6", build: 3 };
}

/** CoC 第7版公式ルールに基づく MOV 算出 */
export function calcMov7th(str: number, dex: number, siz: number): number {
  if (str < siz && dex < siz) return 7;
  if (str > siz && dex > siz) return 9;
  return 8;
}

/**
 * いあキャラの「ココフォリア駒出力」JSON文字列をパースして
 * CoC 第7版の探索者データへ変換する。
 */
export function parseIacharaCocofoliaJson(rawJson: string): ParsedIacharaActor {
  let parsed: CocofoliaClipboardJson;
  try {
    parsed = JSON.parse(rawJson) as CocofoliaClipboardJson;
  } catch {
    throw new Error(
      "JSONの解析に失敗しました。いあキャラの「ココフォリア駒出力」をそのまま貼り付けてください。"
    );
  }

  const data = parsed.data;
  if (!data || !data.name) {
    throw new Error("キャラクター名が見つかりません。形式を確認してください。");
  }

  const statusMap = new Map<string, CocofoliaStatusItem>();
  for (const s of data.status ?? []) {
    if (s.label) statusMap.set(s.label.trim().toUpperCase(), s);
  }

  const paramMap = new Map<string, string>();
  for (const p of data.params ?? []) {
    if (p.label) paramMap.set(p.label.trim().toUpperCase(), String(p.value ?? ""));
  }

  const str = toNum(paramMap.get("STR"), 50);
  const con = toNum(paramMap.get("CON"), 50);
  const siz = toNum(paramMap.get("SIZ"), 50);
  const dex = toNum(paramMap.get("DEX"), 50);
  const app = toNum(paramMap.get("APP"), 50);
  const intStat = toNum(paramMap.get("INT"), 50);
  const pow = toNum(paramMap.get("POW"), 50);
  const edu = toNum(paramMap.get("EDU"), 50);

  const hpEntry = statusMap.get("HP");
  const mpEntry = statusMap.get("MP");
  const sanEntry = statusMap.get("SAN");
  const luckEntry = statusMap.get("幸運") ?? statusMap.get("LUCK");

  const defaultHp = Math.floor((con + siz) / 10);
  const hp = toNum(hpEntry?.value, defaultHp);
  const maxHp = toNum(hpEntry?.max, hp);
  const mp = toNum(mpEntry?.value, Math.floor(pow / 5));
  const san = toNum(sanEntry?.value, pow);
  const luck = toNum(luckEntry?.value, 50);

  const { db: calcDb, build: calcBuild } = calcDbAndBuild7th(str, siz);
  const db = paramMap.get("DB") || paramMap.get("ダメージボーナス") || calcDb;
  const build = toNum(paramMap.get("ビルド") ?? paramMap.get("BUILD"), calcBuild);
  const mov = toNum(paramMap.get("MOV") ?? paramMap.get("移動率"), calcMov7th(str, dex, siz));

  // チャットパレット（CC<=65 【目星】 / CCB<=65 【目星】 等）から技能を抽出
  const skills: Record<string, number> = {};
  const lines = (data.commands ?? "").split(/\r?\n/);
  const skillRegex = /^\s*s?(?:CCB?|1d100)(?:\([^)]*\))?\s*<=\s*(\d+)\s*【\s*([^】]+?)\s*】/i;

  for (const line of lines) {
    const match = line.match(skillRegex);
    if (!match) continue;
    const value = Number.parseInt(match[1], 10);
    const label = match[2].trim();
    if (!Number.isFinite(value)) continue;
    if (["正気度ロール", "SANチェック", "SAN", "アイデア", "幸運", "知識"].includes(label)) {
      continue;
    }
    skills[label] = value;
  }

  return {
    name: data.name.trim(),
    stats: { str, con, siz, dex, app, int: intStat, pow, edu },
    skills,
    hp,
    maxHp,
    mp,
    san,
    startSan: san,
    luck,
    mov,
    db,
    build,
  };
}
