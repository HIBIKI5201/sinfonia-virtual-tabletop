import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { FxSequence, Role } from "../shared/types";
import { AudioEngine } from "./audio/engine";
import { Board } from "./Board";
import { ChaseBoard } from "./ChaseBoard";
import { FxLayer, useFxPlayer } from "./FxLayer";
import { GmPanel } from "./GmPanel";
import { joinRoom, loadCredentials, saveCredentials, useRoom, type Credentials } from "./net";
import { PendingModal } from "./Pending";
import { QueuePanel, type Draft } from "./QueuePanel";
import { FinalChoice, SidePanel } from "./SidePanel";

const MODE_LABELS = { exploration: "探索", combat: "戦闘", chase: "チェイス" };

function Login({ notice, onJoin }: { notice: string | null; onJoin: (c: Credentials) => void }) {
  const params = new URLSearchParams(location.search);
  const [roomId, setRoomId] = useState(params.get("room") ?? "");
  const [role, setRole] = useState<Role>("pl");
  const [name, setName] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onJoin(await joinRoom(roomId.trim(), role, name.trim(), pass));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="login-card" onSubmit={submit}>
        <svg className="login-staff" viewBox="0 0 400 40" preserveAspectRatio="none" aria-hidden="true">
          {[4, 12, 20, 28, 36].map((y) => (
            <path key={y} d={`M0 ${y}H400`} />
          ))}
        </svg>
        <h1>Sinfonia Virtual Tabletop</h1>
        <p className="muted">クトゥルフ神話TRPG 第7版 オンラインテーブル</p>

        <div className="segmented" role="radiogroup" aria-label="ロール">
          {(["pl", "gm"] as const).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={role === r} onClick={() => setRole(r)}>
              {r === "pl" ? "PL（探索者）" : "GM（キーパー）"}
            </button>
          ))}
        </div>
        <label>
          ルームID
          <input
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            pattern="[A-Za-z0-9\-]{4,48}"
            title="半角英数字とハイフン、4〜48文字"
            required
            autoComplete="off"
          />
        </label>
        <label>
          表示名
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} required autoComplete="off" />
        </label>
        <label>
          {role === "gm" ? "GMキー" : "合言葉（自分で決める・4文字以上）"}
          <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} required autoComplete="off" />
        </label>
        <p className="hint">
          {role === "gm"
            ? "初めてのルームIDで入室すると、新しいルームが作られます。"
            : "別の端末から戻るときは、同じ表示名と合言葉で入室してください。"}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "入室中…" : "入室する"}
        </button>
      </form>
    </main>
  );
}

function useStored(key: string, fallback: number): [number, (n: number) => void] {
  const [value, setValue] = useState(() => {
    const raw = localStorage.getItem(key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  });
  return [
    value,
    (n) => {
      localStorage.setItem(key, String(n));
      setValue(n);
    },
  ];
}

export function App() {
  const [credentials, setCredentials] = useState<Credentials | null>(loadCredentials);
  const [notice, setNotice] = useState<string | null>(null);

  const leave = useCallback((message: string | null) => {
    saveCredentials(null);
    setNotice(message);
    setCredentials(null);
  }, []);

  if (!credentials) {
    return (
      <Login
        notice={notice}
        onJoin={(c) => {
          saveCredentials(c);
          setCredentials(c);
        }}
      />
    );
  }
  return <Table credentials={credentials} onLeave={leave} />;
}

function Table({ credentials, onLeave }: { credentials: Credentials; onLeave: (message: string | null) => void }) {
  const onFxRef = useRef<(fx: FxSequence) => void>(() => {});
  const room = useRoom(
    credentials,
    useCallback((fx: FxSequence) => onFxRef.current(fx), [])
  );
  const { state, send, toLocal } = room;
  const { cutins, shaking, play } = useFxPlayer(toLocal);

  const [volume, setVolume] = useStored("vtt.volume", 0.7);
  const prefersCalm = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const [calmSetting, setCalm] = useStored("vtt.calm", prefersCalm ? 1 : 0);
  const calm = calmSetting === 1;

  /** 再生の許可が下りた音響エンジン。それまでは null */
  const [audio, setAudio] = useState<AudioEngine | null>(null);
  useEffect(() => {
    const engine = new AudioEngine();
    const unlock = () => void engine.resume().then(() => engine.running && setAudio(engine));
    // 入室ボタンの直後など、操作の許可が残っていればそのまま鳴る
    unlock();
    addEventListener("pointerdown", unlock);
    addEventListener("keydown", unlock);
    return () => {
      removeEventListener("pointerdown", unlock);
      removeEventListener("keydown", unlock);
      engine.dispose();
    };
  }, []);
  useEffect(() => audio?.setMaster(volume), [audio, volume]);

  const audioState = state?.session.audio;
  const audioKey = JSON.stringify(audioState);
  useEffect(() => {
    if (audioState) audio?.sync(audioState, toLocal);
    // audioState は同期のたびに別オブジェクトになるため、中身が変わったときだけ反映する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioKey, audio, toLocal]);

  useEffect(() => {
    onFxRef.current = (fx) => {
      play(fx);
      audio?.playFx(fx, toLocal);
    };
  }, [audio, play, toLocal]);

  useEffect(() => {
    if (room.rejected) onLeave(room.rejected);
  }, [room.rejected, onLeave]);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [plateScene, setPlateScene] = useState<string | null>(null);
  const sceneId = state?.scene.sceneId ?? null;
  useEffect(() => {
    if (!sceneId) return;
    setPlateScene(sceneId);
    const timer = setTimeout(() => setPlateScene(null), 4200);
    return () => clearTimeout(timer);
  }, [sceneId]);

  if (!state) {
    return (
      <main className="login">
        <p className="muted" role="status">
          ルームへ接続しています…
        </p>
        <button onClick={() => onLeave(null)}>入室画面へ戻る</button>
      </main>
    );
  }

  const { session, scene, viewer } = state;
  const isGm = viewer.role === "gm";
  return (
    <div className={`table ${isGm ? "is-gm" : ""} ${shaking && !calm ? "shake" : ""}`}>
      <header className="topbar">
        <div className="scene-plate">
          <span className="scene-code">{scene.code}</span>
          <strong>{scene.title}</strong>
          <span className="muted scene-sub">{scene.subtitle}</span>
        </div>
        <div className="topbar-status">
          <span className={`tag ${session.mode}`}>{MODE_LABELS[session.mode]}</span>
          <span className="tag">R{session.round}</span>
          <span className="tag">{session.phase === "declaration" ? "行動予約" : "順次解決"}</span>
          {session.dissonanceActive && <span className="tag alert">ノイズ発生中</span>}
          <span className="muted members" title={state.connected.map((c) => c.displayName).join("、")}>
            {room.online ? `接続 ${state.connected.length}名` : "再接続中…"}
          </span>
          <label className="volume" title="この端末の音量">
            {audio ? "音量" : "クリックで音声ON"}
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              aria-label="音量"
            />
          </label>
          <label className="check" title="画面の揺れ・閃光・ノイズを弱めます">
            <input type="checkbox" checked={calm} onChange={(e) => setCalm(e.target.checked ? 1 : 0)} />
            演出控えめ
          </label>
          <button className="small" onClick={() => confirm("ルームから退出しますか？") && onLeave(null)}>
            退出
          </button>
        </div>
      </header>

      {isGm && room.scenario && (
        <GmPanel
          state={state}
          scenario={room.scenario}
          players={room.players}
          credentials={credentials}
          send={send}
          toLocal={toLocal}
        />
      )}

      <main className="stage">
        <Board state={state} send={send} calm={calm} onPickPin={setDraft} />
        {plateScene === scene.sceneId && (
          <div className="scene-intro" key={scene.sceneId}>
            <span>{scene.code}</span>
            <h2>{scene.title}</h2>
            <p>{scene.subtitle}</p>
          </div>
        )}
        <FinalChoice state={state} send={send} />
        {state.chase && <ChaseBoard state={state} chase={state.chase} send={send} />}
        <QueuePanel state={state} send={send} draft={draft} onDraftUsed={() => setDraft(null)} />
      </main>

      <SidePanel state={state} credentials={credentials} send={send} toLocal={toLocal} />
      <PendingModal state={state} send={send} toLocal={toLocal} />
      <FxLayer cutins={cutins} calm={calm} />
      {room.error && (
        <button className="toast" role="alert" onClick={room.clearError}>
          {room.error}
        </button>
      )}
    </div>
  );
}
