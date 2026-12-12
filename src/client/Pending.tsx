import { useEffect, useState } from "react";
import { DIFFICULTY_LABELS, LEVEL_LABELS, REACTION_LABELS } from "../shared/coc";
import type { Pending, ProjectedRoomState } from "../shared/types";
import type { Send } from "./net";
import { ActionForm } from "./QueuePanel";

/** 一定間隔で現在時刻を返す。未来の時刻まで隠す項目があるときだけ動かす */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function RollChoice({ pending, luck, send }: { pending: Extract<Pending, { kind: "roll" }>; luck: number; send: Send }) {
  const [confirmPush, setConfirmPush] = useState(false);
  const { check, luckCost } = pending;
  const answer = (choice: "luck" | "push" | "accept") => send({ type: "pending:roll", pendingId: pending.id, choice });
  return (
    <>
      <div className="dice-result fail">
        <b>{check.roll}</b>
        <span>
          〈{check.skillName}〉{DIFFICULTY_LABELS[check.difficulty]} {check.target} 以下で成功
          <br />
          {LEVEL_LABELS[check.level]}
        </span>
      </div>
      {confirmPush ? (
        <>
          <p>
            プッシュロールに失敗すると、より悪い結果を招きます。どう粘るかをGMに伝えてから振り直してください。
          </p>
          <div className="row">
            <button className="danger" onClick={() => answer("push")}>
              リスクを受け入れて振り直す
            </button>
            <button onClick={() => setConfirmPush(false)}>戻る</button>
          </div>
        </>
      ) : (
        <div className="row">
          {luckCost !== null && (
            <button className="primary" onClick={() => answer("luck")}>
              幸運を{luckCost}消費して成功（残り{luck - luckCost}）
            </button>
          )}
          {pending.canPush && <button onClick={() => setConfirmPush(true)}>プッシュロール…</button>}
          <button onClick={() => answer("accept")}>失敗を受け入れる</button>
        </div>
      )}
    </>
  );
}

export function PendingCard({ pending, state, send }: { pending: Pending; state: ProjectedRoomState; send: Send }) {
  const actor = state.actors.find((a) => a.actorId === pending.actorId);
  const name = actor?.name ?? "";
  switch (pending.kind) {
    case "roll":
      return (
        <div className="pending-card">
          <h3>{name}：判定に失敗</h3>
          <RollChoice pending={pending} luck={actor?.vitals?.luck ?? 0} send={send} />
        </div>
      );
    case "reaction":
      return (
        <div className="pending-card">
          <h3>
            {pending.attackerName} が {name} を{pending.attack.weapon.name}で攻撃
          </h3>
          <p className="muted">どう対応しますか？</p>
          <div className="row">
            {pending.options.map((r) => (
              <button
                key={r}
                className={r === "none" ? "" : "primary"}
                onClick={() => send({ type: "pending:reaction", pendingId: pending.id, reaction: r })}
              >
                {r === "dodge" && pending.attack.weapon.firearm ? "遮蔽へ飛び込む（回避）" : REACTION_LABELS[r]}
              </button>
            ))}
          </div>
        </div>
      );
    case "san":
      return (
        <div className="pending-card">
          <h3>{name}：正気度ロール</h3>
          {pending.reason && <p>{pending.reason}</p>}
          <p className="muted">
            喪失 {pending.lossSuccess} / {pending.lossFail}　現在のSAN {actor?.vitals?.san}
          </p>
          <div className="row">
            <button className="primary" onClick={() => send({ type: "pending:san", pendingId: pending.id })}>
              正気度ロールを振る
            </button>
          </div>
        </div>
      );
    case "gunfire":
      return (
        <div className="pending-card">
          <h3>{name}：被弾の危険</h3>
          <p>{pending.text}</p>
          <div className="row">
            <button
              className="primary"
              onClick={() => send({ type: "pending:gunfire", pendingId: pending.id, choice: "cover" })}
            >
              遮蔽を取りながら進む（移動アクション-1）
            </button>
            <button
              className="danger"
              onClick={() => send({ type: "pending:gunfire", pendingId: pending.id, choice: "risk" })}
            >
              危険を承知で駆け抜ける
            </button>
          </div>
        </div>
      );
    case "reselect":
      return (
        <div className="pending-card">
          <h3>{name}：行動を選び直す</h3>
          <p>{pending.reason}</p>
          {actor?.detail && (
            <ActionForm
              state={state}
              actor={actor.detail}
              submitLabel="この行動に変更"
              allowSecret={false}
              onSubmit={(actionType, payload) =>
                send({ type: "action:revise", pendingId: pending.id, actionType, payload })
              }
            />
          )}
          <div className="row">
            <button className="danger" onClick={() => send({ type: "pending:cancel", pendingId: pending.id })}>
              行動をキャンセル
            </button>
          </div>
        </div>
      );
  }
}

/** 演出が終わるまで、正気度ロールなどの表示を待つ */
export function useVisiblePendings(state: ProjectedRoomState, toLocal: (ms: number) => number): Pending[] {
  const future = state.pendings.some((p) => p.kind === "san" && toLocal(p.notBefore) > Date.now());
  const now = useNow(future);
  return state.pendings.filter((p) => p.kind !== "san" || toLocal(p.notBefore) <= Math.max(now, Date.now()));
}

export function PendingModal({
  state,
  send,
  toLocal,
}: {
  state: ProjectedRoomState;
  send: Send;
  toLocal: (ms: number) => number;
}) {
  const mine = useVisiblePendings(state, toLocal).filter((p) => p.playerId === state.viewer.playerId);
  if (mine.length === 0) return null;
  return (
    <div className="modal" role="dialog" aria-label="選択してください">
      <PendingCard key={mine[0].id} pending={mine[0]} state={state} send={send} />
      {mine.length > 1 && <p className="muted">ほか{mine.length - 1}件</p>}
    </div>
  );
}
