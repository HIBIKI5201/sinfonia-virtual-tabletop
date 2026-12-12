import { useState } from "react";
import type { Scenario, ScenarioScene } from "../shared/scenario";
import type { Actor, PlayerRecord, ProjectedRoomState, Visibility } from "../shared/types";
import { AMBIENT_LABELS, BGM_LABELS, SE_LABELS } from "./audio/engine";
import type { Credentials, Send } from "./net";
import { PendingCard, useVisiblePendings } from "./Pending";
import { ImageButton } from "./SidePanel";

interface Props {
  state: ProjectedRoomState;
  scenario: Scenario;
  players: PlayerRecord[];
  credentials: Credentials;
  send: Send;
}

/** 公開範囲の選択。全員・GMのみ・特定のPL */
function VisibilityPicker({
  value,
  players,
  onChange,
}: {
  value: Visibility;
  players: PlayerRecord[];
  onChange: (v: Visibility) => void;
}) {
  const allowed = value.type === "allow" ? value.playerIds : [];
  const toggle = (id: string) => {
    const next = allowed.includes(id) ? allowed.filter((x) => x !== id) : [...allowed, id];
    onChange(next.length > 0 ? { type: "allow", playerIds: next } : { type: "gm_only" });
  };
  return (
    <div className="chips">
      <button aria-pressed={value.type === "public"} onClick={() => onChange({ type: "public" })}>
        全員
      </button>
      <button aria-pressed={value.type === "gm_only"} onClick={() => onChange({ type: "gm_only" })}>
        非公開
      </button>
      {players.map((p) => (
        <button key={p.playerId} aria-pressed={allowed.includes(p.playerId)} onClick={() => toggle(p.playerId)}>
          {p.name}
        </button>
      ))}
    </div>
  );
}

function ClueControl({ state, scenario, players, send, scene }: Props & { scene: ScenarioScene }) {
  const [all, setAll] = useState(false);
  const ids = all ? scenario.clues.map((c) => c.clueId) : scene.clueIds;
  return (
    <section>
      <h3>
        手がかり・資料
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          全シーン
        </label>
      </h3>
      {ids.length === 0 && <p className="muted">このシーンの資料はありません。</p>}
      {ids.map((id) => {
        const clue = state.clues.find((c) => c.clueId === id);
        const note = scenario.clues.find((c) => c.clueId === id)?.gmNote;
        if (!clue) return null;
        return (
          <div key={id} className="gm-item">
            <strong>{clue.title}</strong>
            {note && <p className="muted">{note}</p>}
            <VisibilityPicker
              value={clue.unlockedFor}
              players={players}
              onChange={(visibility) => send({ type: "clue:unlock", clueId: id, visibility })}
            />
          </div>
        );
      })}
    </section>
  );
}

function ProgressTab(props: Props) {
  const { state, scenario, credentials, send } = props;
  const { session } = state;
  const scene = scenario.scenes.find((s) => s.sceneId === session.activeSceneId) ?? scenario.scenes[0];
  return (
    <>
      <section>
        <h3>シーン切替</h3>
        <div className="scene-list">
          {scenario.scenes.map((s) => (
            <button
              key={s.sceneId}
              aria-pressed={s.sceneId === scene.sceneId}
              onClick={() =>
                s.sceneId !== scene.sceneId &&
                confirm(`「${s.title}」へ切り替えますか？\n予約中の行動は破棄されます。`) &&
                send({ type: "scene:switch", sceneId: s.sceneId })
              }
            >
              <span>{s.code}</span>
              {s.title}
            </button>
          ))}
        </div>
        <ImageButton credentials={credentials} kind="scene" target={scene.sceneId} label="このシーンの背景画像を設定" />
      </section>
      <section>
        <h3>進行メモ</h3>
        <ul className="notes">
          {scene.gmNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          {scene.pins.map((p) => (
            <li key={p.pinId}>
              <strong>{p.label}</strong>（{p.skills.join("・")}）：{p.gmNote}
            </li>
          ))}
        </ul>
      </section>
      <ClueControl {...props} scene={scene} />
      <section>
        <h3>進行モード</h3>
        <div className="chips">
          {(
            [
              ["exploration", "探索"],
              ["combat", "戦闘"],
              ["chase", "チェイス"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} aria-pressed={session.mode === id} onClick={() => send({ type: "session:set_mode", mode: id })}>
              {label}
            </button>
          ))}
        </div>
        <div className="chips">
          <button aria-pressed={session.explorationSort === "declared"} onClick={() => send({ type: "session:set_sort", sort: "declared" })}>
            探索は宣言順
          </button>
          <button aria-pressed={session.explorationSort === "dex"} onClick={() => send({ type: "session:set_sort", sort: "dex" })}>
            探索もDEX順
          </button>
        </div>
      </section>
      <EndingControl {...props} />
    </>
  );
}

function EndingControl({ state, scenario, players, send }: Props) {
  const { finalChoice, endingId } = state.session;
  const [survived, setSurvived] = useState(false);
  return (
    <section>
      <h3>最終選択・エンディング</h3>
      <div className="row">
        {finalChoice.open ? (
          <>
            <button className="primary" onClick={() => send({ type: "choice:finalize" })}>
              投票を確定
            </button>
            <button onClick={() => send({ type: "choice:open", open: false })}>中止</button>
          </>
        ) : (
          <button onClick={() => send({ type: "choice:open", open: true })}>最終選択の投票を開始</button>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={survived} onChange={(e) => setSurvived(e.target.checked)} />
        護衛対象が生還（追加回復あり）
      </label>
      {scenario.endings.map((e) => (
        <button
          key={e.endingId}
          disabled={endingId !== null}
          onClick={() =>
            confirm(`「${e.label}」を適用しますか？\n正気度回復と成長チェックも自動で行われ、やり直せません。`) &&
            send({ type: "ending:apply", endingId: e.endingId, escortSurvived: survived })
          }
        >
          {e.label}
          {e.sanRecovery ? `（SAN +${e.sanRecovery}）` : ""}
        </button>
      ))}
      <details>
        <summary>参加者・ルーム管理</summary>
        <ul className="plain">
          {players.map((p) => (
            <li key={p.playerId} className="row">
              <span className="grow">{p.name}</span>
              <button
                className="small danger"
                onClick={() =>
                  confirm(`${p.name} を退室させ、探索者データを削除しますか？\n元に戻せません。`) &&
                  send({ type: "player:remove", playerId: p.playerId })
                }
              >
                削除
              </button>
            </li>
          ))}
        </ul>
        <button
          className="danger"
          onClick={() =>
            confirm("セッションを最初の状態に戻しますか？\nログと進行状況は消えます（探索者シートは残ります）。") &&
            send({ type: "room:reset" })
          }
        >
          セッションを最初からやり直す
        </button>
      </details>
    </section>
  );
}

function CueTab({ state, scenario, send }: Props) {
  const { audio, fog, activeSceneId } = state.session;
  const scene = scenario.scenes.find((s) => s.sceneId === activeSceneId);
  const [allMacros, setAllMacros] = useState(false);
  const [silenceSe, setSilenceSe] = useState("");
  const [bpm, setBpm] = useState(84);
  const macros = scenario.macros.filter((m) => allMacros || scene?.macroIds.includes(m.macroId));
  const pcs = state.actors.filter((a) => !a.isNpc);
  const [san, setSan] = useState({ lossSuccess: "0", lossFail: "1d3", reason: "" });
  const volumes = [
    ["bgm", "BGM"],
    ["ambient", "環境音"],
    ["metronome", "メトロノーム"],
    ["se", "SE"],
  ] as const;
  return (
    <>
      <section>
        <h3>
          演出マクロ
          <label className="check">
            <input type="checkbox" checked={allMacros} onChange={(e) => setAllMacros(e.target.checked)} />
            全シーン
          </label>
        </h3>
        {macros.map((m) => (
          <button key={m.macroId} className="cue" onClick={() => send({ type: "fx:macro", macroId: m.macroId })}>
            {m.label}
          </button>
        ))}
        <div className="row">
          <button
            className="danger"
            onClick={() => send({ type: "fx:silence", ms: 2500, ...(silenceSe ? { thenSe: silenceSe } : {}) })}
          >
            完全無音 2.5秒
          </button>
          <select value={silenceSe} onChange={(e) => setSilenceSe(e.target.value)} aria-label="無音の後に鳴らすSE">
            <option value="">→ SEなし</option>
            {Object.entries(SE_LABELS).map(([id, label]) => (
              <option key={id} value={id}>
                → {label}
              </option>
            ))}
          </select>
        </div>
      </section>
      <section>
        <h3>{scenario.dissonance.name}</h3>
        <div className="row">
          <button className="danger" onClick={() => send({ type: "dissonance:fire", output: "normal" })}>
            通常出力（POW / SAN {scenario.dissonance.normalLoss}）
          </button>
          <button className="danger" onClick={() => send({ type: "dissonance:fire", output: "max" })}>
            最大出力（POWハード / SAN {scenario.dissonance.maxLoss}）
          </button>
          {state.session.dissonanceActive && <button onClick={() => send({ type: "dissonance:stop" })}>停止</button>}
        </div>
      </section>
      <section>
        <h3>正気度ロールを要求</h3>
        <div className="row">
          <input size={4} value={san.lossSuccess} onChange={(e) => setSan({ ...san, lossSuccess: e.target.value })} aria-label="成功時の喪失" />
          /
          <input size={4} value={san.lossFail} onChange={(e) => setSan({ ...san, lossFail: e.target.value })} aria-label="失敗時の喪失" />
          <input className="grow" placeholder="理由（PLに表示）" value={san.reason} onChange={(e) => setSan({ ...san, reason: e.target.value })} aria-label="理由" />
        </div>
        <div className="chips">
          <button onClick={() => send({ type: "san:request", actorIds: pcs.map((a) => a.actorId), ...san })}>全員</button>
          {pcs.map((a) => (
            <button key={a.actorId} onClick={() => send({ type: "san:request", actorIds: [a.actorId], ...san })}>
              {a.name}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>音響</h3>
        {(
          [
            ["bgm", BGM_LABELS],
            ["ambient", AMBIENT_LABELS],
          ] as const
        ).map(([channel, labels]) => (
          <select
            key={channel}
            value={audio[channel]?.id ?? ""}
            onChange={(e) => send({ type: "audio:set", channel, id: e.target.value || null })}
            aria-label={channel === "bgm" ? "BGM" : "環境音"}
          >
            <option value="">{channel === "bgm" ? "BGMなし" : "環境音なし"}</option>
            {audio[channel]?.id === "none" && <option value="none">停止中</option>}
            {Object.entries(labels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        ))}
        <div className="row">
          <input type="number" min={20} max={240} value={bpm} onChange={(e) => setBpm(Number(e.target.value))} aria-label="BPM" />
          <button onClick={() => send({ type: "audio:metronome", bpm })}>メトロノーム開始</button>
          <button disabled={!audio.metronome} onClick={() => send({ type: "audio:metronome", bpm: null })}>
            停止
          </button>
        </div>
        {volumes.map(([channel, label]) => (
          <label key={channel} className="slider">
            <span>{label}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              defaultValue={audio.volumes[channel]}
              onPointerUp={(e) => send({ type: "audio:volume", channel, value: Number(e.currentTarget.value) })}
              onKeyUp={(e) => send({ type: "audio:volume", channel, value: Number(e.currentTarget.value) })}
            />
          </label>
        ))}
        <label className="slider">
          <span>霧の濃さ</span>
          <input
            key={activeSceneId}
            type="range"
            min={0}
            max={1}
            step={0.05}
            defaultValue={fog}
            onPointerUp={(e) => send({ type: "session:set_fog", fog: Number(e.currentTarget.value) })}
            onKeyUp={(e) => send({ type: "session:set_fog", fog: Number(e.currentTarget.value) })}
          />
        </label>
        <div className="chips">
          {Object.entries(SE_LABELS).map(([id, label]) => (
            <button key={id} onClick={() => send({ type: "fx:se", id })}>
              {label}
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

function ActorTab({ state, scenario, players, send }: Props) {
  const [damage, setDamage] = useState(1);
  const actors = new Map(state.actors.map((a) => [a.actorId, a.detail]));
  const present = state.tokens
    .map((t) => ({ token: t, actor: t.actorId ? (actors.get(t.actorId) ?? null) : null }))
    .filter((x): x is { token: (typeof state.tokens)[number]; actor: Actor } => x.actor !== null);
  return (
    <section>
      <h3>このシーンの登場人物</h3>
      <label className="row">
        ダメージ量
        <input type="number" min={0} max={200} value={damage} onChange={(e) => setDamage(Number(e.target.value))} />
      </label>
      {present.map(({ token, actor }) => {
        const variants = scenario.actors.find((a) => a.actorId === actor.actorId)?.variants ?? [];
        return (
          <div key={token.tokenId} className={`gm-item ${actor.isEnemy ? "enemy" : ""}`}>
            <strong>{actor.name}</strong>
            <span className="muted">
              {" "}
              HP {actor.hp}/{actor.maxHp}　SAN {actor.san}　DEX {actor.stats.dex}　MOV {actor.mov}
              {actor.armor > 0 && `　装甲${actor.armor}`}
            </span>
            {actor.statusFlags.length > 0 && <span className="tag alert">{actor.statusFlags.join("・")}</span>}
            {actor.isNpc && (
              <VisibilityPicker
                value={token.visibility}
                players={players}
                onChange={(visibility) => send({ type: "token:set_visibility", tokenId: token.tokenId, visibility })}
              />
            )}
            <div className="row">
              <button
                className="small danger"
                onClick={() => send({ type: "actor:damage", actorId: actor.actorId, amount: damage, ignoreArmor: false })}
              >
                {damage}ダメージ
              </button>
              {actor.armor > 0 && (
                <button
                  className="small"
                  onClick={() => send({ type: "actor:damage", actorId: actor.actorId, amount: damage, ignoreArmor: true })}
                >
                  装甲無視
                </button>
              )}
              {variants.map((v) => (
                <button
                  key={v.id}
                  className="small"
                  aria-pressed={actor.variantId === v.id}
                  onClick={() =>
                    send({ type: "actor:variant", actorId: actor.actorId, variantId: actor.variantId === v.id ? null : v.id })
                  }
                >
                  {actor.variantId === v.id ? "通常に戻す" : v.label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function ChaseTab({ state, scenario, send }: Props) {
  const { chase } = state;
  const def = scenario.chase;
  const pcs = state.actors.filter((a) => !a.isNpc);
  const allies = state.actors.filter((a) => a.isNpc && !a.isEnemy && a.actorId !== def.escortActorId);
  const enemies = state.actors.filter((a) => a.isEnemy);
  const escort = state.actors.find((a) => a.actorId === def.escortActorId);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [extra, setExtra] = useState<string[]>([]);
  const [pursuers, setPursuers] = useState<string[]>(def.pursuerIds);
  const [escortPresent, setEscortPresent] = useState(true);
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  if (!chase) {
    const runnerIds = [...pcs.map((a) => a.actorId).filter((id) => !excluded.includes(id)), ...extra];
    return (
      <section>
        <h3>チェイス開始</h3>
        <p className="muted">逃げる側</p>
        {pcs.map((a) => (
          <label key={a.actorId} className="check">
            <input
              type="checkbox"
              checked={!excluded.includes(a.actorId)}
              onChange={() => setExcluded(flip(excluded, a.actorId))}
            />
            {a.name}
          </label>
        ))}
        {allies.map((a) => (
          <label key={a.actorId} className="check">
            <input type="checkbox" checked={extra.includes(a.actorId)} onChange={() => setExtra(flip(extra, a.actorId))} />
            {a.name}（NPC）
          </label>
        ))}
        {escort && (
          <label className="check">
            <input type="checkbox" checked={escortPresent} onChange={(e) => setEscortPresent(e.target.checked)} />
            {escort.name}（護衛対象）
          </label>
        )}
        <p className="muted">追手</p>
        {enemies.map((a) => (
          <label key={a.actorId} className="check">
            <input type="checkbox" checked={pursuers.includes(a.actorId)} onChange={() => setPursuers(flip(pursuers, a.actorId))} />
            {a.name}
          </label>
        ))}
        <button
          className="primary"
          disabled={runnerIds.length === 0 || pursuers.length === 0}
          onClick={() => send({ type: "chase:start", runnerIds, pursuerIds: pursuers, escortPresent: escortPresent && !!escort })}
        >
          CONロールを振って開始
        </button>
      </section>
    );
  }
  const goalScene = scenario.scenes.find((s) => s.sceneId === def.nextSceneId);
  return (
    <>
      <section>
        <h3>チェイス進行</h3>
        {chase.goalReached && goalScene && (
          <button className="primary" onClick={() => send({ type: "scene:switch", sceneId: goalScene.sceneId })}>
            ゴール到達 → 「{goalScene.title}」へ
          </button>
        )}
        <div className="row">
          <button onClick={() => send({ type: "chase:pursuers_move" })}>追手を動かす</button>
          <button onClick={() => send({ type: "chase:strike" })}>足止めを発生させる</button>
          <button className="danger" onClick={() => confirm("チェイスを終了しますか？") && send({ type: "chase:end" })}>
            終了
          </button>
        </div>
        <p className="muted">イベントマス到達後の足止め</p>
        <div className="chips">
          <button aria-pressed={chase.strikeMode === "auto"} onClick={() => send({ type: "chase:strike_mode", mode: "auto" })}>
            自動
          </button>
          <button
            aria-pressed={chase.strikeMode === "on_success"}
            onClick={() => send({ type: "chase:strike_mode", mode: "on_success" })}
          >
            能動行動の成功時のみ
          </button>
        </div>
        <p className="muted">ルート（移動開始前のみ変更可）</p>
        {def.routes.map((r) => (
          <button key={r.id} className="cue" aria-pressed={chase.routeId === r.id} onClick={() => send({ type: "chase:route", routeId: r.id })}>
            {r.label}
            <small>{r.description}</small>
          </button>
        ))}
      </section>
      <section>
        <h3>位置の手動調整</h3>
        {chase.participants.map((p) => (
          <label key={p.actorId} className="row">
            <span className="grow">{state.actors.find((a) => a.actorId === p.actorId)?.name}</span>
            <select
              value={p.spot}
              onChange={(e) => send({ type: "chase:set_spot", actorId: p.actorId, spot: Number(e.target.value) })}
            >
              {[0, ...def.spots.map((s) => s.index)].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "圏外" : `マス${n}`}
                </option>
              ))}
            </select>
          </label>
        ))}
        <ul className="notes">
          {def.spots
            .filter((s) => s.gmNote)
            .map((s) => (
              <li key={s.index}>
                マス{s.index}：{s.gmNote}
              </li>
            ))}
        </ul>
      </section>
    </>
  );
}

const TABS = [
  ["progress", "進行"],
  ["cue", "演出"],
  ["actors", "人物"],
  ["chase", "チェイス"],
] as const;

export function GmPanel(props: Props & { toLocal: (ms: number) => number }) {
  const { state, send, toLocal } = props;
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("progress");
  const others = useVisiblePendings(state, toLocal).filter((p) => p.playerId !== "gm");
  return (
    <aside className="gm">
      <nav className="tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="gm-body">
        {others.length > 0 && (
          <details className="proxy">
            <summary>PLの回答待ち {others.length}件（代わりに回答）</summary>
            {others.map((p) => (
              <PendingCard key={p.id} pending={p} state={state} send={send} />
            ))}
          </details>
        )}
        {tab === "progress" && <ProgressTab {...props} />}
        {tab === "cue" && <CueTab {...props} />}
        {tab === "actors" && <ActorTab {...props} />}
        {tab === "chase" && <ChaseTab {...props} />}
      </div>
    </aside>
  );
}
