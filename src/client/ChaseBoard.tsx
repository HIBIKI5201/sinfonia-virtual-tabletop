import { useState } from "react";
import type { ChaseParticipant, ChaseView, EscortMode, ProjectedRoomState } from "../shared/types";
import type { Send } from "./net";

const ESCORT_LABELS: Record<EscortMode, string> = {
  walk: "自力で歩く",
  carry: "1人で支える（担当者のMOV-1）",
  support: "2人で支える（ペナルティなし）",
  left: "置いていく",
};

const actionsLeft = (p: ChaseParticipant) => (p.stun > 0 ? 0 : Math.max(0, p.actions - p.loss - p.used));

function EscortControl({ state, chase, send }: { state: ProjectedRoomState; chase: ChaseView; send: Send }) {
  const escort = chase.escort!;
  const runners = chase.participants.filter((p) => p.side === "runner" && p.actorId !== escort.actorId);
  const [mode, setMode] = useState<EscortMode>(escort.mode);
  const [carriers, setCarriers] = useState<string[]>(escort.carriers);
  const nameOf = (id: string) => state.actors.find((a) => a.actorId === id)?.name ?? "";
  const needed = mode === "carry" ? 1 : mode === "support" ? 2 : 0;
  const toggle = (id: string) =>
    setCarriers((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id].slice(-Math.max(1, needed))));
  const chosen = carriers.slice(0, needed);
  return (
    <div className="row escort">
      <span>{nameOf(escort.actorId)}：</span>
      <select value={mode} onChange={(e) => setMode(e.target.value as EscortMode)} aria-label="護衛方法">
        {Object.entries(ESCORT_LABELS).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      {needed > 0 &&
        runners.map((p) => (
          <label key={p.actorId} className="check">
            <input type="checkbox" checked={carriers.includes(p.actorId)} onChange={() => toggle(p.actorId)} />
            {nameOf(p.actorId)}
          </label>
        ))}
      <button
        className="small"
        disabled={chosen.length !== needed}
        onClick={() => send({ type: "chase:escort", mode, carriers: chosen })}
      >
        決定
      </button>
    </div>
  );
}

export function ChaseBoard({ state, chase, send }: { state: ProjectedRoomState; chase: ChaseView; send: Send }) {
  const isGm = state.viewer.role === "gm";
  const nameOf = (id: string) => state.actors.find((a) => a.actorId === id)?.name ?? "？";
  const at = (index: number) => chase.participants.filter((p) => p.spot === index);
  const route = chase.routes.find((r) => r.id === chase.routeId);

  const marker = (p: ChaseParticipant) => (
    <span
      key={p.actorId}
      className={`runner ${p.side} ${p.stun > 0 ? "stunned" : ""}`}
      title={isGm || p.side === "runner" ? `MOV${p.mov} / 残り移動${actionsLeft(p)}/${p.actions}` : undefined}
    >
      {nameOf(p.actorId)}
      {(isGm || p.side === "runner") && <b>{p.stun > 0 ? "足止め" : actionsLeft(p)}</b>}
    </span>
  );

  return (
    <section className="chase" aria-label="チェイスボード">
      <div className="chase-head">
        <strong>CHASE R{chase.round}</strong>
        <span className="muted">{route ? route.label : "標準ルート"}</span>
        {at(0).length > 0 && <span className="muted">圏外：{at(0).map(marker)}</span>}
        {chase.goalReached && <span className="tag">ゴール到達</span>}
        <span className="grow" />
        <span className="muted">名前の横の数字は残り移動アクション</span>
      </div>
      <ol className="chase-track">
        {chase.spots.map((spot) => (
          <li key={spot.index} className={`${spot.danger ? "danger-spot" : ""} ${at(spot.index).length ? "occupied" : ""}`}>
            <div className="chase-name">
              <i>{spot.index}</i>
              {spot.name}
            </div>
            <p>
              {spot.description}
              {spot.skills.length > 0 && <em>〈{spot.skills.join("〉〈")}〉</em>}
              {spot.branches.map((b) => (
                <em key={b.id}>
                  {b.label}〈{b.skills.join("〉〈")}〉
                </em>
              ))}
            </p>
            <div className="runners">{at(spot.index).map(marker)}</div>
          </li>
        ))}
      </ol>
      {chase.escort && (
        <EscortControl
          key={`${chase.escort.mode}:${chase.escort.carriers.join()}`}
          state={state}
          chase={chase}
          send={send}
        />
      )}
    </section>
  );
}
