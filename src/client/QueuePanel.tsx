import { useEffect, useState, type DragEvent } from "react";
import { ACTION_LABELS, BASE_SKILLS, DIFFICULTY_LABELS, UNARMED, getSkillValue } from "../shared/coc";
import type {
  ActionPayload,
  ActionType,
  ActionView,
  Actor,
  Difficulty,
  ProjectedRoomState,
} from "../shared/types";
import type { Send } from "./net";

export interface Draft {
  summary: string;
  skills: string[];
}

const STATUS_LABELS = { queued: "予約済み", locked: "確定", resolved: "解決済み", cancelled: "中止" };
const STAT_SKILLS = ["STR", "CON", "DEX", "POW", "INT", "EDU", "APP", "SIZ"];

export function skillOptions(actor: Actor): string[] {
  return [...new Set([...Object.keys(actor.skills), ...Object.keys(BASE_SKILLS), ...STAT_SKILLS])];
}

/** 行動の入力欄。新規予約と、割り込みによる再選択の両方で使う */
export function ActionForm({
  state,
  actor,
  draft,
  submitLabel,
  allowSecret,
  onSubmit,
}: {
  state: ProjectedRoomState;
  actor: Actor;
  draft?: Draft | null;
  submitLabel: string;
  allowSecret: boolean;
  onSubmit: (actionType: ActionType, payload: ActionPayload, isSecret: boolean) => void;
}) {
  const inChase = state.chase !== null;
  const [type, setType] = useState<ActionType>(
    inChase ? "chase_move" : state.session.mode === "combat" ? "attack" : "investigate"
  );
  const [summary, setSummary] = useState("");
  const [skill, setSkill] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("regular");
  const [bonus, setBonus] = useState(0);
  const [targetId, setTargetId] = useState("");
  const [weaponIndex, setWeaponIndex] = useState(0);
  const [steps, setSteps] = useState(1);
  const [branchId, setBranchId] = useState("");
  const [firearm, setFirearm] = useState(false);
  const [secret, setSecret] = useState(false);

  useEffect(() => setType((t) => (inChase ? "chase_move" : t === "chase_move" ? "investigate" : t)), [inChase]);
  useEffect(() => {
    if (!draft) return;
    setType("investigate");
    setSummary(draft.summary);
    const best = [...draft.skills].sort((a, b) => getSkillValue(actor, b) - getSkillValue(actor, a))[0];
    setSkill(best ?? "");
    // 探索ピンを押した瞬間だけ反映する。actor は同期のたびに変わるため依存に含めない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const runner = state.chase?.participants.find((p) => p.actorId === actor.actorId);
  const spot = state.chase?.spots.find((s) => s.index === runner?.spot);
  const branch = spot?.branches.find((b) => b.id === branchId) ?? spot?.branches[0];
  const chaseSkills = branch?.skills ?? spot?.skills ?? [];
  const targets = state.actors.filter((a) => a.actorId !== actor.actorId);
  const weapons = actor.weapons.length > 0 ? actor.weapons : [UNARMED];
  const usesSkill = type === "investigate" || type === "skill" || type === "item" || type === "other";

  const submit = () => {
    const payload: ActionPayload = { summary: summary.trim() || ACTION_LABELS[type] };
    if (bonus !== 0) payload.bonus = bonus;
    if (firearm) payload.hasFirearmReady = true;
    if (usesSkill && skill) {
      payload.skillName = skill;
      payload.difficulty = difficulty;
    }
    if (type === "attack") {
      const target = targetId || targets[0]?.actorId;
      if (!target) return;
      payload.targetId = target;
      payload.weaponIndex = weaponIndex;
      const name = targets.find((a) => a.actorId === target)?.name ?? "";
      if (!summary.trim()) payload.summary = `${name} を${weapons[weaponIndex]?.name ?? "素手"}で攻撃`;
    }
    if (type === "chase_move") {
      payload.steps = steps;
      if (branch) payload.branchId = branch.id;
      if (chaseSkills.includes(skill)) payload.skillName = skill;
      if (!summary.trim()) payload.summary = branch ? branch.label : `${steps}マス移動`;
    }
    if (type === "counter_noise" && skill) payload.skillName = skill;
    onSubmit(type, payload, secret);
    setSummary("");
    setSecret(false);
  };

  const types: ActionType[] = [
    "investigate",
    "skill",
    "move",
    "secret_move",
    "attack",
    ...(inChase ? (["chase_move"] as const) : []),
    ...(state.countermeasureKnown ? (["counter_noise"] as const) : []),
    "item",
    "other",
  ];

  return (
    <form
      className="action-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <select value={type} onChange={(e) => setType(e.target.value as ActionType)} aria-label="行動の種類">
        {types.map((t) => (
          <option key={t} value={t}>
            {ACTION_LABELS[t]}
          </option>
        ))}
      </select>
      {usesSkill && (
        <>
          <select value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="技能">
            <option value="">判定なし</option>
            {skillOptions(actor).map((s) => (
              <option key={s} value={s}>
                {s} {getSkillValue(actor, s)}
              </option>
            ))}
          </select>
          {skill && (
            <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)} aria-label="難易度">
              {Object.entries(DIFFICULTY_LABELS).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      {type === "attack" && (
        <>
          <select value={targetId || targets[0]?.actorId} onChange={(e) => setTargetId(e.target.value)} aria-label="攻撃対象">
            {targets.map((a) => (
              <option key={a.actorId} value={a.actorId}>
                {a.name}
              </option>
            ))}
          </select>
          <select value={weaponIndex} onChange={(e) => setWeaponIndex(Number(e.target.value))} aria-label="武器">
            {weapons.map((w, i) => (
              <option key={i} value={i}>
                {w.name}（{w.damage}）
              </option>
            ))}
          </select>
        </>
      )}
      {type === "chase_move" && (
        <>
          <select value={steps} onChange={(e) => setSteps(Number(e.target.value))} aria-label="移動マス数">
            {[1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n}マス
              </option>
            ))}
          </select>
          {spot && spot.branches.length > 0 && (
            <select value={branch?.id} onChange={(e) => setBranchId(e.target.value)} aria-label="分岐">
              {spot.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          )}
          {chaseSkills.length > 0 && (
            <select value={chaseSkills.includes(skill) ? skill : ""} onChange={(e) => setSkill(e.target.value)} aria-label="障害物に使う技能">
              <option value="">得意な技能で突破</option>
              {chaseSkills.map((s) => (
                <option key={s} value={s}>
                  {s} {getSkillValue(actor, s)}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      <select value={bonus} onChange={(e) => setBonus(Number(e.target.value))} aria-label="ボーナス・ペナルティダイス">
        <option value={0}>補正なし</option>
        <option value={1}>ボーナス1</option>
        <option value={2}>ボーナス2</option>
        <option value={-1}>ペナルティ1</option>
        <option value={-2}>ペナルティ2</option>
      </select>
      <input
        className="grow"
        placeholder="行動の内容（例：棚の奥を調べる）"
        value={summary}
        maxLength={300}
        onChange={(e) => setSummary(e.target.value)}
        aria-label="行動の内容"
      />
      {allowSecret && (
        <label className="check">
          <input
            type="checkbox"
            checked={secret || type === "secret_move"}
            disabled={type === "secret_move"}
            onChange={(e) => setSecret(e.target.checked)}
          />
          秘匿
        </label>
      )}
      {state.session.mode !== "exploration" && (
        <label className="check">
          <input type="checkbox" checked={firearm} onChange={(e) => setFirearm(e.target.checked)} />
          銃器準備 DEX+50
        </label>
      )}
      <button className="primary">{submitLabel}</button>
    </form>
  );
}

function QueueCard({
  view,
  active,
  isGm,
  mine,
  declaring,
  send,
  onMove,
  dragProps,
}: {
  view: ActionView;
  active: boolean;
  isGm: boolean;
  mine: boolean;
  declaring: boolean;
  send: Send;
  onMove: ((delta: number) => void) | null;
  dragProps: object;
}) {
  const { detail } = view;
  const actionId = view.actionId;
  return (
    <li className={`queue-card ${active ? "active" : ""} ${view.status}`} {...dragProps}>
      <div className="queue-head">
        <strong>{view.displayName}</strong>
        <span className="muted">{STATUS_LABELS[view.status]}</span>
      </div>
      <div className="queue-body">
        {detail ? (
          <>
            {detail.isSecret && <span className="tag alert">秘匿</span>}
            {detail.payload.summary}
            {detail.payload.skillName && <span className="muted">〈{detail.payload.skillName}〉</span>}
            {isGm && <span className="muted"> 優先{detail.priorityScore}</span>}
          </>
        ) : (
          <span className="muted">内容は締切後に公開</span>
        )}
      </div>
      {detail?.resultText && <div className="queue-result">{detail.resultText}</div>}
      {declaring && (isGm || mine) && (
        <div className="row">
          {view.status === "queued" ? (
            <button className="small primary" onClick={() => send({ type: "action:lock", actionId })}>
              予約確定
            </button>
          ) : (
            <button className="small" onClick={() => send({ type: "action:unlock", actionId })}>
              確定を外す
            </button>
          )}
          <button className="small" onClick={() => send({ type: "action:withdraw", actionId })}>
            取り下げ
          </button>
        </div>
      )}
      {onMove && (
        <div className="row">
          <button className="small" onClick={() => onMove(-1)} aria-label="順番を前へ">
            ◀
          </button>
          <button className="small" onClick={() => onMove(1)} aria-label="順番を後ろへ">
            ▶
          </button>
        </div>
      )}
    </li>
  );
}

export function QueuePanel({
  state,
  send,
  draft,
  onDraftUsed,
}: {
  state: ProjectedRoomState;
  send: Send;
  draft: Draft | null;
  onDraftUsed: () => void;
}) {
  const { session, viewer } = state;
  const isGm = viewer.role === "gm";
  const declaring = session.phase === "declaration";
  const [note, setNote] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);

  const sceneActorIds = new Set(state.tokens.map((t) => t.actorId));
  const controllable = state.actors
    .map((a) => a.detail)
    .filter((a): a is Actor => a !== null && (!isGm || sceneActorIds.has(a.actorId)));
  const [actorId, setActorId] = useState("");
  const actor = controllable.find((a) => a.actorId === actorId) ?? controllable[0];
  const reserved = actor && state.actionQueue.some((a) => a.actorId === actor.actorId && a.status !== "cancelled");

  const ids = state.actionQueue.map((a) => a.actionId);
  const reorder = (id: string, to: number) => {
    const next = ids.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
    send({ type: "action:reorder", orderedActionIds: next });
  };
  const waiting = state.pendings.some((p) => p.actionId !== null && p.actionId === session.activeActionId);

  return (
    <section className="queue" aria-label="行動キュー">
      <div className="queue-bar">
        <h2>{declaring ? "行動予約" : "順次解決"}</h2>
        {state.waitingFor.length > 0 && (
          <span className="waiting" role="status">
            {state.waitingFor.join("・")} の選択待ち
          </span>
        )}
        <span className="grow" />
        {isGm && declaring && (
          <button className="primary" disabled={ids.length === 0} onClick={() => send({ type: "action:begin_resolution" })}>
            予約を締め切って解決へ
          </button>
        )}
        {isGm && !declaring && (
          <>
            {session.activeActionId && (
              <>
                <input placeholder="結果・描写メモ（任意）" value={note} onChange={(e) => setNote(e.target.value)} aria-label="結果メモ" />
                <button
                  className="primary"
                  disabled={waiting}
                  onClick={() => {
                    send({ type: "action:resolve_next", resultText: note });
                    setNote("");
                  }}
                >
                  次の行動を解決
                </button>
                <button
                  disabled={waiting}
                  onClick={() => {
                    send({ type: "action:request_reselect", reason: note });
                    setNote("");
                  }}
                >
                  再選択を求める
                </button>
                <button
                  className="danger"
                  disabled={waiting}
                  onClick={() => {
                    send({ type: "action:resolve_next", resultText: note, cancelCurrent: true });
                    setNote("");
                  }}
                >
                  中止
                </button>
              </>
            )}
            <button onClick={() => send({ type: "action:next_round" })}>次ラウンドへ</button>
          </>
        )}
      </div>

      {declaring && actor && (
        <div className="queue-form">
          {controllable.length > 1 && (
            <select value={actor.actorId} onChange={(e) => setActorId(e.target.value)} aria-label="行動するキャラクター">
              {controllable.map((a) => (
                <option key={a.actorId} value={a.actorId}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          {reserved ? (
            <p className="muted">
              {actor.name} は予約済みです。全員が「予約確定」を押すか、GMが締め切ると解決が始まります。
            </p>
          ) : (
            <ActionForm
              key={actor.actorId}
              state={state}
              actor={actor}
              draft={draft}
              submitLabel="予約する"
              allowSecret
              onSubmit={(actionType, payload, isSecret) => {
                send({ type: "action:reserve", actorId: actor.actorId, actionType, payload, isSecret });
                onDraftUsed();
              }}
            />
          )}
        </div>
      )}

      <ol className="queue-list">
        {state.actionQueue.map((view, index) => {
          const sortable = isGm && !declaring && view.status === "locked";
          return (
            <QueueCard
              key={view.actionId}
              view={view}
              active={view.actionId === session.activeActionId}
              isGm={isGm}
              mine={view.detail?.playerId === viewer.playerId}
              declaring={declaring}
              send={send}
              onMove={sortable ? (delta) => reorder(view.actionId, index + delta) : null}
              dragProps={
                sortable
                  ? {
                      draggable: true,
                      onDragStart: () => setDragId(view.actionId),
                      onDragOver: (e: DragEvent) => e.preventDefault(),
                      onDrop: () => dragId && dragId !== view.actionId && reorder(dragId, index),
                    }
                  : {}
              }
            />
          );
        })}
      </ol>
    </section>
  );
}
