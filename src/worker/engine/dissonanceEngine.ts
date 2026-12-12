import { normalizeSkillName } from "../../shared/coc";
import type { ScenarioDissonance } from "../../shared/scenario";
import type { Actor, ActorEffect } from "../../shared/types";
import { die, rollDice, type Rng } from "./dice";
import { applySanLoss } from "./sanity";

export interface DissonanceFailure {
  actor: Actor;
  loss: number;
  seizure: { roll: number; name: string; description: string };
  notes: string[];
}

/** POW ロール失敗時: 正気度喪失と一時的発作（1d6） */
export function applyDissonanceFailure(
  source: Actor,
  output: "normal" | "max",
  rules: ScenarioDissonance,
  newId: () => string,
  rng: Rng
): DissonanceFailure {
  const first = applySanLoss(source, rollDice(output === "max" ? rules.maxLoss : rules.normalLoss, rng), rng);
  let actor = first.actor;
  let loss = first.loss;
  const notes = [...first.notes];
  const roll = die(6, rng);
  const row = rules.table.find((r) => r.roll === roll);
  if (!row) throw new Error("発作表の定義が不足しています。");

  if (row.kind === "san") {
    const extra = applySanLoss(actor, 1, rng);
    actor = extra.actor;
    loss += extra.loss;
    notes.push(...extra.notes);
  } else {
    const effect: ActorEffect = {
      id: newId(),
      name: row.name,
      description: row.description,
      kind: row.kind,
      skills: row.skills,
      uses: row.kind === "chase_action" ? null : 1,
      luckCostToClear: row.luckCostToClear,
      conAfter: row.conAfter,
    };
    // 同じ発作は重ねず、付け直す
    actor = { ...actor, effects: [...actor.effects.filter((e) => e.name !== row.name), effect] };
  }
  return { actor, loss, seizure: { roll, name: row.name, description: row.description }, notes };
}

/** 判定に効く発作補正を取り出し、回数を消費する */
export function consumeEffects(
  actor: Actor,
  skillName: string
): { actor: Actor; bonus: number; applied: ActorEffect[] } {
  const key = normalizeSkillName(skillName);
  const applied = actor.effects.filter(
    (e) => e.kind !== "chase_action" && (e.skills.length === 0 || e.skills.some((s) => normalizeSkillName(s) === key))
  );
  if (applied.length === 0) return { actor, bonus: 0, applied };
  const ids = new Set(applied.map((e) => e.id));
  const effects = actor.effects
    .map((e) => (ids.has(e.id) && e.uses !== null ? { ...e, uses: e.uses - 1 } : e))
    .filter((e) => e.uses === null || e.uses > 0);
  return {
    actor: { ...actor, effects },
    bonus: applied.reduce((n, e) => n + (e.kind === "bonus" ? 1 : -1), 0),
    applied,
  };
}
