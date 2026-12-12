import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { ActorView, ProjectedRoomState, Token } from "../shared/types";
import { Backdrop, Fog } from "./Backdrop";
import type { Send } from "./net";
import type { Draft } from "./QueuePanel";

interface Drag {
  tokenId: string;
  secret: boolean;
  x: number;
  y: number;
  moved: boolean;
}

function Piece({
  token,
  actor,
  ghost,
  active,
  mine,
  style,
  ...handlers
}: {
  token: Token;
  actor: ActorView | undefined;
  ghost?: boolean;
  active: boolean;
  mine: boolean;
  style: CSSProperties;
  onPointerDown?: (e: PointerEvent) => void;
  onPointerMove?: (e: PointerEvent) => void;
  onPointerUp?: (e: PointerEvent) => void;
  onPointerCancel?: (e: PointerEvent) => void;
}) {
  const classes = ["piece"];
  if (ghost) classes.push("ghost");
  if (active) classes.push("active");
  if (mine) classes.push("mine");
  if (actor?.isEnemy) classes.push("enemy");
  if (token.visibility.type !== "public") classes.push("hidden-piece");
  const vitals = actor?.vitals;
  return (
    <div className={classes.join(" ")} style={style} {...handlers}>
      <div className="piece-figure">
        {actor?.avatarUrl ? (
          <img src={actor.avatarUrl} alt="" draggable={false} />
        ) : (
          <svg viewBox="0 0 60 80" aria-hidden="true">
            <circle cx="30" cy="24" r="12" />
            <path d="M8 80q0-38 22-38t22 38z" />
          </svg>
        )}
      </div>
      <div className="piece-label">{ghost ? `${token.label}（真の位置）` : token.label}</div>
      {vitals && !ghost && (
        <div className="piece-hp" title={`HP ${vitals.hp}/${vitals.maxHp}`}>
          <i style={{ width: `${Math.min(100, (vitals.hp / Math.max(1, vitals.maxHp)) * 100)}%` }} />
        </div>
      )}
      {actor && actor.statusFlags.length > 0 && !ghost && (
        <div className="piece-flags">{actor.statusFlags.join("・")}</div>
      )}
    </div>
  );
}

export function Board({
  state,
  send,
  calm,
  onPickPin,
}: {
  state: ProjectedRoomState;
  send: Send;
  calm: boolean;
  onPickPin: (draft: Draft) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [secretMove, setSecretMove] = useState(false);
  const isGm = state.viewer.role === "gm";
  const actors = new Map(state.actors.map((a) => [a.actorId, a]));
  const activeActor = state.actionQueue.find((a) => a.actionId === state.session.activeActionId)?.actorId;

  const position = (e: PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(100, n));
    return {
      x: clamp(((e.clientX - rect.left) / rect.width) * 100),
      y: clamp(((e.clientY - rect.top) / rect.height) * 100),
    };
  };

  const handlers = (token: Token, secret: boolean) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ tokenId: token.tokenId, secret, ...position(e), moved: false });
    },
    onPointerMove: (e: PointerEvent) => {
      if (drag?.tokenId === token.tokenId) setDrag({ ...drag, ...position(e), moved: true });
    },
    // 座標は離した瞬間に1回だけ送る（無料枠のリクエスト数を節約するため）
    onPointerUp: () => {
      if (drag?.tokenId === token.tokenId && drag.moved) {
        send({ type: "token:move", tokenId: token.tokenId, x: drag.x, y: drag.y, isSecretMove: drag.secret });
      }
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  });

  return (
    <div className="board" ref={ref}>
      <Backdrop kind={state.scene.background} url={state.scene.backgroundUrl} />
      <Fog density={state.session.fog} calm={calm} />

      {state.scene.pins.map((pin) => (
        <button
          key={pin.pinId}
          className="pin"
          style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
          title={`${pin.label}を調べる（${pin.skills.join("・")}）`}
          onClick={() => onPickPin({ summary: `${pin.label}を調べる`, skills: pin.skills })}
        >
          <i />
          <span>{pin.label}</span>
        </button>
      ))}

      {state.tokens.map((token) => {
        const actor = token.actorId ? actors.get(token.actorId) : undefined;
        const mine = actor?.ownerPlayerId === state.viewer.playerId;
        const movable = isGm || mine;
        const hasSecret = token.secretX !== null && token.secretY !== null;
        const dragging = drag?.tokenId === token.tokenId ? drag : null;
        const common = { token, actor, mine, active: token.actorId === activeActor };
        // 秘匿移動中は「真の位置」のコマを動かす。表向きのコマは全員に見えている位置
        const ghostPosition = dragging?.secret ? dragging : hasSecret ? { x: token.secretX!, y: token.secretY! } : null;
        const basePosition = dragging && !dragging.secret ? dragging : token;
        return (
          <div key={token.tokenId}>
            <Piece
              {...common}
              style={{ left: `${basePosition.x}%`, top: `${basePosition.y}%`, cursor: movable ? "grab" : "default" }}
              {...(movable ? handlers(token, secretMove) : {})}
            />
            {ghostPosition && (
              <Piece
                {...common}
                ghost
                style={{ left: `${ghostPosition.x}%`, top: `${ghostPosition.y}%`, cursor: "grab" }}
                {...(movable ? handlers(token, true) : {})}
              />
            )}
            {movable && hasSecret && !dragging && (
              <button
                className="small reveal"
                style={{ left: `${token.secretX}%`, top: `${token.secretY}%` }}
                onClick={() => send({ type: "token:reveal", tokenId: token.tokenId })}
              >
                姿を現す
              </button>
            )}
          </div>
        );
      })}

      <label className={`check secret-toggle ${secretMove ? "on" : ""}`}>
        <input type="checkbox" checked={secretMove} onChange={(e) => setSecretMove(e.target.checked)} />
        秘匿移動（GMと自分だけに見える）
      </label>
    </div>
  );
}
