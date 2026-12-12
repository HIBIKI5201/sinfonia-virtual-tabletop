import { useCallback, useEffect, useRef, useState } from "react";
import type { Scenario } from "../shared/scenario";
import type {
  ClientMessage,
  FxSequence,
  PlayerRecord,
  ProjectedRoomState,
  Role,
  ServerMessage,
} from "../shared/types";
import { compressImage } from "./imageCompress";

export interface Credentials {
  roomId: string;
  token: string;
  role: Role;
  displayName: string;
}

const STORAGE_KEY = "vtt.session";

export function loadCredentials(): Credentials | null {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Credentials | null;
  } catch {
    return null;
  }
}

export function saveCredentials(credentials: Credentials | null): void {
  if (credentials) localStorage.setItem(STORAGE_KEY, JSON.stringify(credentials));
  else localStorage.removeItem(STORAGE_KEY);
}

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `通信に失敗しました（${res.status}）`;
}

export async function joinRoom(roomId: string, role: Role, name: string, pass: string): Promise<Credentials> {
  const res = await fetch(`/api/room/${encodeURIComponent(roomId)}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role, name, pass }),
  });
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { token: string };
  return { roomId, token: body.token, role, displayName: name };
}

export async function uploadImage(
  credentials: Credentials,
  kind: "avatar" | "scene" | "clue",
  target: string,
  file: File
): Promise<void> {
  const blob = kind === "avatar" ? await compressImage(file, 900, 900) : await compressImage(file, 1920, 1080);
  const query = new URLSearchParams({ kind, target });
  const res = await fetch(`/api/room/${encodeURIComponent(credentials.roomId)}/assets?${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${credentials.token}`, "Content-Type": blob.type },
    body: blob,
  });
  if (!res.ok) throw new Error(await readError(res));
}

export type Send = (msg: ClientMessage) => void;

export interface Room {
  state: ProjectedRoomState | null;
  scenario: Scenario | null;
  players: PlayerRecord[];
  online: boolean;
  error: string | null;
  clearError: () => void;
  /** 認証が無効になった理由。入室画面へ戻す */
  rejected: string | null;
  send: Send;
  /** サーバー時刻を、この端末の Date.now() に直す */
  toLocal: (serverMs: number) => number;
}

export function useRoom(credentials: Credentials | null, onFx: (fx: FxSequence) => void): Room {
  const [state, setState] = useState<ProjectedRoomState | null>(null);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [players, setPlayers] = useState<PlayerRecord[]>([]);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const offset = useRef(-Infinity);
  const fxHandler = useRef(onFx);
  useEffect(() => {
    fxHandler.current = onFx;
  });

  useEffect(() => {
    if (!credentials) return;
    let disposed = false;
    let retries = 0;
    let retryTimer: ReturnType<typeof setTimeout>;
    let ws: WebSocket;
    setState(null);
    setScenario(null);
    setRejected(null);

    const open = () => {
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${scheme}://${location.host}/api/room/${encodeURIComponent(credentials.roomId)}/ws`, [
        "vtt",
        credentials.token,
      ]);
      socket.current = ws;
      ws.onopen = () => {
        retries = 0;
        setOnline(true);
      };
      ws.onmessage = (event) => {
        if (event.data === "pong") return;
        const msg = JSON.parse(event.data as string) as ServerMessage;
        // 通信遅延の分だけ小さく見積もられるので、最大値が最も正確
        if ("serverNow" in msg) offset.current = Math.max(offset.current, msg.serverNow - Date.now());
        if (msg.type === "state:sync") setState(msg.state);
        else if (msg.type === "fx") fxHandler.current(msg.fx);
        else if (msg.type === "error") setError(msg.message);
        else {
          setScenario(msg.scenario);
          setPlayers(msg.players);
        }
      };
      ws.onclose = (event) => {
        if (disposed) return;
        setOnline(false);
        if (event.code === 4001) {
          setRejected(event.reason || "入室し直してください。");
          return;
        }
        retryTimer = setTimeout(open, Math.min(15_000, 500 * 2 ** retries++));
      };
    };
    open();
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 30_000);
    return () => {
      disposed = true;
      clearInterval(ping);
      clearTimeout(retryTimer);
      ws.close();
      socket.current = null;
      setOnline(false);
    };
  }, [credentials]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  const send = useCallback<Send>((msg) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(msg));
    else setError("接続が切れています。再接続を待ってください。");
  }, []);
  const toLocal = useCallback((ms: number) => ms - (Number.isFinite(offset.current) ? offset.current : 0), []);
  const clearError = useCallback(() => setError(null), []);

  return { state, scenario, players, online, error, clearError, rejected, send, toLocal };
}
