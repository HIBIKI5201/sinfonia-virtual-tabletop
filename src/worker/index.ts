import { SessionRoom, type Env } from "./SessionRoom";

export { SessionRoom };

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/room\/([A-Za-z0-9-]{4,48})\/(join|ws|assets(?:\/[a-f0-9-]{36})?)$/);
    if (match) {
      // ルームIDの大文字・小文字は区別しない
      const stub = env.SESSION_ROOM.get(env.SESSION_ROOM.idFromName(match[1].toLowerCase()));
      return stub.fetch(request);
    }
    if (url.pathname.startsWith("/api/")) return Response.json({ error: "Not Found" }, { status: 404 });
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
