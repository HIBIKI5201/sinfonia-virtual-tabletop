import type { Actor, ActorStats, Weapon } from "./types";

/** 第7版の主な技能の初期値 */
export const BASE_SKILLS: Record<string, number> = {
  威圧: 15,
  言いくるめ: 5,
  医学: 1,
  "運転（自動車）": 20,
  応急手当: 30,
  オカルト: 5,
  隠密: 20,
  鍵開け: 1,
  鑑定: 5,
  機械修理: 10,
  聞き耳: 20,
  "近接戦闘（格闘）": 25,
  経理: 5,
  考古学: 1,
  コンピューター: 5,
  自然: 10,
  "射撃（拳銃）": 20,
  "射撃（ライフル）": 25,
  心理学: 10,
  人類学: 1,
  水泳: 20,
  精神分析: 1,
  説得: 10,
  "操縦（船舶）": 1,
  跳躍: 20,
  追跡: 10,
  手さばき: 10,
  電気修理: 10,
  投擲: 20,
  登攀: 20,
  図書館: 20,
  ナビゲート: 10,
  変装: 5,
  法律: 5,
  魅惑: 15,
  目星: 25,
  歴史: 5,
  信用: 0,
};

const STAT_NAMES: Record<string, keyof ActorStats> = {
  STR: "str",
  CON: "con",
  SIZ: "siz",
  DEX: "dex",
  APP: "app",
  INT: "int",
  POW: "pow",
  EDU: "edu",
  アイデア: "int",
  知識: "edu",
};

const ALIASES: Record<string, string> = {
  格闘: "近接戦闘(格闘)",
  運転: "運転(自動車)",
  "射撃(ライフル/ショットガン)": "射撃(ライフル)",
};

/** 括弧・コロン・空白の表記ゆれをそろえる */
export function normalizeSkillName(name: string): string {
  const s = name
    .normalize("NFKC")
    .replace(/[〈〉《》【】\s]/g, "")
    .replace(/^(射撃|近接戦闘|運転|操縦):(.+)$/, "$1($2)");
  return ALIASES[s] ?? s;
}

export function isStatName(name: string): boolean {
  const key = normalizeSkillName(name);
  return key.toUpperCase() in STAT_NAMES || key === "幸運" || key === "正気度";
}

export function getSkillValue(actor: Actor, skillName: string): number {
  const key = normalizeSkillName(skillName);
  const stat = STAT_NAMES[key.toUpperCase()];
  if (stat) return actor.stats[stat];
  if (key === "幸運") return actor.luck;
  if (key === "正気度") return actor.san;
  for (const [name, value] of Object.entries(actor.skills)) {
    if (normalizeSkillName(name) === key) return value;
  }
  if (key === "回避") return Math.floor(actor.stats.dex / 2);
  for (const [name, value] of Object.entries(BASE_SKILLS)) {
    if (normalizeSkillName(name) === key) return value;
  }
  return 1;
}

export const UNARMED: Weapon = {
  name: "素手",
  skill: "近接戦闘（格闘）",
  damage: "1d3",
  firearm: false,
  impale: false,
};

export const ACTION_LABELS: Record<string, string> = {
  investigate: "探索・調べる",
  move: "移動",
  secret_move: "秘匿移動",
  skill: "技能使用",
  attack: "攻撃",
  chase_move: "チェイス移動",
  counter_noise: "逆位相ノイズ工作",
  item: "アイテム使用",
  other: "その他",
};

export const LEVEL_LABELS: Record<string, string> = {
  critical: "クリティカル",
  extreme: "イクストリーム成功",
  hard: "ハード成功",
  regular: "レギュラー成功",
  failure: "失敗",
  fumble: "ファンブル",
};

export const DIFFICULTY_LABELS: Record<string, string> = {
  regular: "レギュラー",
  hard: "ハード",
  extreme: "イクストリーム",
};

export const REACTION_LABELS: Record<string, string> = {
  fight_back: "反撃",
  dodge: "回避",
  none: "何もしない",
};
