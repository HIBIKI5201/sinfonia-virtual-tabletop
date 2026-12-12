import { DurableObject } from "cloudflare:workers";
import scenario from "virtual:scenario";
import type {
  ClientAttachment,
  ClientMessage,
  MasterRoomState,
  PlayerRecord,
  ServerMessage,
} from "../shared/types";
import { randomToken, safeEqual, sha256Hex, sniffImage } from "./auth";
import { cryptoRng } from "./engine/dice";
import { Game } from "./game";
import { createInitialState } from "./initialState";
import { filterStateFor } from "./projection";
import * as v from "./validate";

export interface Env {
  SESSION_ROOM: DurableObjectNamespace<SessionRoom>;
  ASSETS: Fetcher;
  /** GM 入室キー。未設定なら GM は入室できない */
  GM_KEY?: string;
}

const MAX_PLAYERS = 5;
const MAX_IMAGE_BYTES = 512 * 1024;
const MAX_IMAGES = 120;
const MAX_MESSAGE_CHARS = 64 * 1024;
const MAX_FAILED_JOINS = 10;
const FAILED_JOIN_WINDOW_MS = 60_000;
const TOKENS_PER_PLAYER = 5;
const WS_PROTOCOL = "vtt";

/** 行ごとに JSON で保存するテーブル。[テーブル名, 主キー列, 状態の取り出し方] */
const ENTITY_TABLES = [
  ["actors", "actor_id", (s: MasterRoomState) => s.actors.map((a) => [a.actorId, a] as const)],
  ["tokens", "token_id", (s: MasterRoomState) => s.tokens.map((t) => [t.tokenId, t] as const)],
  ["action_queue", "action_id", (s: MasterRoomState) => s.actionQueue.map((a) => [a.actionId, a] as const)],
  ["clues", "clue_id", (s: MasterRoomState) => s.clues.map((c) => [c.clueId, c] as const)],
  ["logs", "log_id", (s: MasterRoomState) => s.logs.map((l) => [l.logId, l] as const)],
] as const;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export class SessionRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /** null はまだ GM が作成していないルーム */
  private state: MasterRoomState | null = null;
  /** 保存済みの JSON。差分だけ書き込んで無料枠の書き込み行数を節約する */
  private readonly saved = new Map<string, string>();
  private failedJoins: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // 死活確認は Hibernation を解除せずに自動応答する
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    if (this.roomExists()) this.load();
  }

  // ---------- 永続化 ----------

  private roomExists(): boolean {
    return (
      this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_state'").toArray()
        .length > 0
    );
  }

  /** テーブルは GM がルームを作った時点で初めて作る。存在しないIDへのアクセスでは何も保存しない */
  private createRoom(): void {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`
        CREATE TABLE session_state (id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL);
        CREATE TABLE actors (actor_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE tokens (token_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE action_queue (action_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE clues (clue_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE logs (log_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE players (
          player_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, pass_hash TEXT NOT NULL
        );
        CREATE TABLE auth_tokens (
          token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE uploaded_assets (
          asset_id TEXT PRIMARY KEY, owner_player_id TEXT NOT NULL, mime_type TEXT NOT NULL,
          data BLOB NOT NULL, created_at INTEGER NOT NULL
        );
      `);
      this.state = createInitialState(scenario, Date.now());
      this.persist();
    });
  }

  private load(): void {
    const row = this.sql.exec<{ data_json: string }>("SELECT data_json FROM session_state WHERE id = 1").one();
    this.saved.set("session", row.data_json);
    const rows = Object.fromEntries(
      ENTITY_TABLES.map(([table, key]) => [
        table,
        this.sql
          .exec<{ id: string; seq: number; data_json: string }>(
            `SELECT ${key} AS id, seq, data_json FROM ${table} ORDER BY seq`
          )
          .toArray()
          .map((r) => {
            this.saved.set(`${table}:${r.id}`, `${r.seq}:${r.data_json}`);
            return JSON.parse(r.data_json);
          }),
      ])
    );
    this.state = {
      ...JSON.parse(row.data_json),
      actors: rows.actors,
      tokens: rows.tokens,
      actionQueue: rows.action_queue,
      clues: rows.clues,
      logs: rows.logs,
    } as MasterRoomState;
  }

  private persist(): void {
    const state = this.state!;
    const session = JSON.stringify({ session: state.session, chase: state.chase, pendings: state.pendings });
    if (this.saved.get("session") !== session) {
      this.sql.exec("INSERT OR REPLACE INTO session_state (id, data_json) VALUES (1, ?)", session);
      this.saved.set("session", session);
    }
    for (const [table, key, entries] of ENTITY_TABLES) {
      const live = new Set<string>();
      entries(state).forEach(([id, value], index) => {
        const cacheKey = `${table}:${id}`;
        live.add(cacheKey);
        const json = JSON.stringify(value);
        const previous = this.saved.get(cacheKey);
        // ログは追記のみ。先頭が削られて番号がずれても書き直さない
        if (table === "logs" && previous !== undefined) return;
        const seq = table === "logs" ? this.nextLogSeq() : index;
        const cached = `${seq}:${json}`;
        if (previous === cached) return;
        this.sql.exec(`INSERT OR REPLACE INTO ${table} (${key}, seq, data_json) VALUES (?, ?, ?)`, id, seq, json);
        this.saved.set(cacheKey, cached);
      });
      for (const cacheKey of [...this.saved.keys()]) {
        if (!cacheKey.startsWith(`${table}:`) || live.has(cacheKey)) continue;
        this.sql.exec(`DELETE FROM ${table} WHERE ${key} = ?`, cacheKey.slice(table.length + 1));
        this.saved.delete(cacheKey);
      }
    }
  }

  private nextLogSeq(): number {
    return this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM logs").one().n;
  }

  /** 状態のコピーに対して処理し、成功したときだけ確定する */
  private transact(run: (game: Game) => void): void {
    if (!this.state) throw new HttpError(404, "ルームが見つかりません。");
    const game = new Game(structuredClone(this.state), {
      scenario,
      rng: cryptoRng,
      now: () => Date.now(),
      newId: () => crypto.randomUUID(),
      connectedPlayerIds: () => this.viewers().map((a) => a.playerId),
    });
    run(game);
    this.state = game.state;
    try {
      this.ctx.storage.transactionSync(() => this.persist());
    } catch (err) {
      // 書き込みに失敗したら、メモリ側も保存済みの状態へ戻す
      this.saved.clear();
      this.load();
      throw err;
    }
    this.broadcast(game);
  }

  // ---------- HTTP ----------

  async fetch(request: Request): Promise<Response> {
    const [, , , roomId, action, assetId] = new URL(request.url).pathname.split("/");
    try {
      if (action === "join" && request.method === "POST") return await this.join(request);
      if (action === "ws" && request.headers.get("Upgrade") === "websocket") return await this.openSocket(request);
      if (action === "assets" && assetId && request.method === "GET") return this.serveAsset(assetId);
      if (action === "assets" && !assetId && request.method === "POST") return await this.upload(request, roomId);
      return Response.json({ error: "Not Found" }, { status: 404 });
    } catch (err) {
      if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
      console.error(err);
      return Response.json({ error: err instanceof Error ? err.message : "処理に失敗しました。" }, { status: 400 });
    }
  }

  private async join(request: Request): Promise<Response> {
    const now = Date.now();
    this.failedJoins = this.failedJoins.filter((t) => now - t < FAILED_JOIN_WINDOW_MS);
    if (this.failedJoins.length >= MAX_FAILED_JOINS) {
      throw new HttpError(429, "入室の失敗が続いています。1分ほど待ってください。");
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const role = v.oneOf(body.role, ["gm", "pl"] as const, "ロール");
    const name = v.str(body.name, 24, "表示名").trim();
    const pass = v.str(body.pass, 200, "合言葉");
    if (!name) throw new HttpError(400, "表示名を入力してください。");
    return role === "gm" ? this.joinGm(name, pass) : this.joinPlayer(name, pass);
  }

  private async joinGm(name: string, key: string): Promise<Response> {
    if (!this.env.GM_KEY) throw new HttpError(503, "サーバーに GM_KEY が設定されていません。");
    if (!(await safeEqual(key, this.env.GM_KEY))) {
      this.failedJoins.push(Date.now());
      throw new HttpError(403, "GMキーが違います。");
    }
    if (!this.state) this.createRoom();
    return this.issueToken("gm", name, "gm");
  }

  private async joinPlayer(name: string, pass: string): Promise<Response> {
    if (!this.state) {
      throw new HttpError(404, "ルームが見つかりません。GMが先に入室しているか確認してください。");
    }
    if (pass.length < 4) throw new HttpError(400, "合言葉は4文字以上にしてください。");
    const find = () =>
      this.sql
        .exec<{ player_id: string; salt: string; pass_hash: string }>(
          "SELECT player_id, salt, pass_hash FROM players WHERE name = ?",
          name
        )
        .toArray()[0];
    const existing = find();
    if (existing) {
      if (!(await safeEqual(await sha256Hex(existing.salt + pass), existing.pass_hash))) {
        this.failedJoins.push(Date.now());
        throw new HttpError(403, "この名前は使われています。本人なら、最初に決めた合言葉を入力してください。");
      }
      return this.issueToken(existing.player_id, name, "pl");
    }
    const salt = randomToken();
    const hash = await sha256Hex(salt + pass);
    // ハッシュ計算の待ち時間に他の入室が割り込みうるので、ここから先は同期処理で確定する
    if (find()) throw new HttpError(409, "この名前は使われています。");
    if (this.players().length >= MAX_PLAYERS) throw new HttpError(403, `PLは最大${MAX_PLAYERS}名です。`);
    const playerId = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO players (player_id, name, salt, pass_hash) VALUES (?, ?, ?, ?)",
      playerId,
      name,
      salt,
      hash
    );
    this.transact((game) => game.addPlayer(playerId, name));
    this.sendScenarioToGms();
    return this.issueToken(playerId, name, "pl");
  }

  private async issueToken(playerId: string, name: string, role: "gm" | "pl"): Promise<Response> {
    const token = randomToken();
    this.sql.exec(
      "INSERT INTO auth_tokens (token_hash, player_id, created_at) VALUES (?, ?, ?)",
      await sha256Hex(token),
      playerId,
      Date.now()
    );
    this.sql.exec(
      `DELETE FROM auth_tokens WHERE player_id = ? AND token_hash NOT IN
       (SELECT token_hash FROM auth_tokens WHERE player_id = ? ORDER BY created_at DESC LIMIT ?)`,
      playerId,
      playerId,
      TOKENS_PER_PLAYER
    );
    return Response.json({ token, playerId, role, displayName: name });
  }

  private players(): PlayerRecord[] {
    return this.sql
      .exec<{ player_id: string; name: string }>("SELECT player_id, name FROM players ORDER BY rowid")
      .toArray()
      .map((r) => ({ playerId: r.player_id, name: r.name }));
  }

  private async authenticate(token: string | null | undefined): Promise<ClientAttachment> {
    if (!this.state) throw new HttpError(404, "ルームが見つかりません。");
    const hash = token ? await sha256Hex(token) : "";
    const row = this.sql
      .exec<{ player_id: string }>("SELECT player_id FROM auth_tokens WHERE token_hash = ?", hash)
      .toArray()[0];
    if (!row) throw new HttpError(401, "入室し直してください。");
    if (row.player_id === "gm") return { role: "gm", playerId: "gm", displayName: "GM" };
    const player = this.players().find((p) => p.playerId === row.player_id);
    if (!player) throw new HttpError(401, "入室し直してください。");
    return { role: "pl", playerId: player.playerId, displayName: player.name };
  }

  /** トークンは URL に残さないよう、サブプロトコル欄で受け取る */
  private async openSocket(request: Request): Promise<Response> {
    const protocols = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
    const pair = new WebSocketPair();
    const headers = { "Sec-WebSocket-Protocol": WS_PROTOCOL };
    let attachment: ClientAttachment;
    try {
      attachment = await this.authenticate(protocols[0] === WS_PROTOCOL ? protocols[1] : null);
    } catch (err) {
      // ブラウザは接続拒否の理由を読めないため、一度受け入れてから専用コードで閉じる
      pair[1].accept();
      pair[1].close(4001, err instanceof HttpError ? err.message : "認証に失敗しました。");
      return new Response(null, { status: 101, webSocket: pair[0], headers });
    }
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(attachment);
    if (attachment.role === "gm") this.sendScenarioToGms();
    this.broadcast();
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  private async upload(request: Request, roomId: string): Promise<Response> {
    const viewer = await this.authenticate(request.headers.get("Authorization")?.replace(/^Bearer /, ""));
    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_IMAGE_BYTES) {
      throw new HttpError(413, "画像は512KB以下にしてください。");
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new HttpError(413, "画像は512KB以下にしてください。");
    const mime = sniffImage(bytes);
    if (!mime) throw new HttpError(415, "WebP・PNG・JPEG の画像だけアップロードできます。");
    const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM uploaded_assets").one().n;
    if (count >= MAX_IMAGES) throw new HttpError(507, "このルームの画像数が上限に達しました。");

    const params = new URL(request.url).searchParams;
    const kind = v.oneOf(params.get("kind"), ["avatar", "scene", "clue"] as const, "用途");
    const target = v.str(params.get("target"), 80, "対象");
    if (viewer.role !== "gm") {
      const owns = this.state!.actors.some((a) => a.actorId === target && a.ownerPlayerId === viewer.playerId);
      if (kind !== "avatar" || !owns) throw new HttpError(403, "自分の立ち絵だけ変更できます。");
    }
    const assetId = crypto.randomUUID();
    const url = `/api/room/${roomId}/assets/${assetId}`;
    this.transact((game) => {
      if (kind === "avatar") game.setAvatar(target, url);
      else if (kind === "scene") game.setSceneBackground(target, url);
      else game.setClueImage(target, url);
      this.sql.exec(
        "INSERT INTO uploaded_assets (asset_id, owner_player_id, mime_type, data, created_at) VALUES (?, ?, ?, ?, ?)",
        assetId,
        viewer.playerId,
        mime,
        bytes,
        Date.now()
      );
    });
    this.pruneAssets();
    return Response.json({ url });
  }

  /** 差し替えられて使われなくなった画像を消す */
  private pruneAssets(): void {
    const state = this.state!;
    const urls = [
      ...state.actors.map((a) => a.avatarUrl),
      ...state.clues.map((c) => c.imageUrl),
      ...Object.values(state.session.sceneBackgrounds),
    ];
    const used = new Set(urls.map((u) => u?.split("/").pop()));
    for (const { asset_id } of this.sql.exec<{ asset_id: string }>("SELECT asset_id FROM uploaded_assets").toArray()) {
      if (!used.has(asset_id)) this.sql.exec("DELETE FROM uploaded_assets WHERE asset_id = ?", asset_id);
    }
  }

  /** <img> から読むためトークンは要求しない。URL の UUID を知る人だけが見られる */
  private serveAsset(assetId: string): Response {
    const row = this.state
      ? this.sql
          .exec<{ mime_type: string; data: ArrayBuffer }>(
            "SELECT mime_type, data FROM uploaded_assets WHERE asset_id = ?",
            assetId
          )
          .toArray()[0]
      : undefined;
    if (!row) return new Response("Not Found", { status: 404 });
    return new Response(row.data, {
      headers: {
        "Content-Type": row.mime_type,
        "Cache-Control": "public, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // ---------- WebSocket ----------

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const sender = ws.deserializeAttachment() as ClientAttachment | null;
    if (!sender || typeof raw !== "string") return;
    try {
      if (raw.length > MAX_MESSAGE_CHARS) throw new Error("送信データが大きすぎます。");
      const msg = JSON.parse(raw) as ClientMessage;
      if (typeof msg !== "object" || msg === null) throw new Error("不正なメッセージです。");
      if (msg.type === "player:remove") {
        if (sender.role !== "gm") throw new Error("GM権限が必要です。");
        return this.removePlayer(v.str(msg.playerId, 80));
      }
      this.transact((game) => game.handle(sender, msg));
    } catch (err) {
      const message = err instanceof SyntaxError ? "不正なメッセージです。" : (err as Error).message;
      this.send(ws, { type: "error", message });
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // 1005/1006 は受信専用のコードで、そのまま送り返すと例外になる
    ws.close(code === 1005 || code === 1006 ? 1000 : code);
    this.broadcast(undefined, ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast(undefined, ws);
  }

  private removePlayer(playerId: string): void {
    this.transact((game) => game.removePlayer(playerId));
    this.sql.exec("DELETE FROM auth_tokens WHERE player_id = ?", playerId);
    this.sql.exec("DELETE FROM players WHERE player_id = ?", playerId);
    for (const ws of this.ctx.getWebSockets()) {
      const viewer = ws.deserializeAttachment() as ClientAttachment | null;
      if (viewer?.playerId === playerId) ws.close(4001, "GMがこのプレイヤーを退室させました。");
    }
    this.sendScenarioToGms();
  }

  private viewers(except?: WebSocket): ClientAttachment[] {
    const unique = new Map<string, ClientAttachment>();
    for (const ws of this.ctx.getWebSockets()) {
      const viewer = ws.deserializeAttachment() as ClientAttachment | null;
      if (viewer && ws !== except && ws.readyState === WebSocket.OPEN) unique.set(viewer.playerId, viewer);
    }
    return [...unique.values()];
  }

  private broadcast(game?: Game, except?: WebSocket): void {
    if (!this.state) return;
    const serverNow = Date.now();
    const connected = this.viewers(except);
    for (const ws of this.ctx.getWebSockets()) {
      const viewer = ws.deserializeAttachment() as ClientAttachment | null;
      if (!viewer || ws === except) continue;
      this.send(ws, { type: "state:sync", state: filterStateFor(this.state, viewer, scenario, connected), serverNow });
      for (const fx of game?.fx ?? []) this.send(ws, { type: "fx", fx, serverNow });
    }
  }

  /** シナリオ全文は GM の接続にだけ送る */
  private sendScenarioToGms(): void {
    const players = this.players();
    for (const ws of this.ctx.getWebSockets()) {
      const viewer = ws.deserializeAttachment() as ClientAttachment | null;
      if (viewer?.role === "gm") this.send(ws, { type: "gm:scenario", scenario, players });
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // 切断直後のソケットへの送信失敗は無視してよい（再接続時に全状態を送り直す）
    }
  }
}
