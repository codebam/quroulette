import { RouletteRoomDO } from "./room";
import type { Env, TelegramUpdate } from "./types";

export { RouletteRoomDO };

async function timingSafeSecretMatch(
  provided: string | null,
  expected: string | undefined,
): Promise<boolean> {
  if (!provided || !expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function extractChatId(update: TelegramUpdate): number | null {
  if (update.message?.chat?.id !== undefined) {
    return update.message.chat.id;
  }
  if (update.callback_query?.message?.chat?.id !== undefined) {
    return update.callback_query.message.chat.id;
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "quroulette" });
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      const providedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      const valid = await timingSafeSecretMatch(
        providedSecret,
        env.TELEGRAM_WEBHOOK_SECRET,
      );
      if (!valid) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }

      let update: TelegramUpdate;
      try {
        update = (await request.json()) as TelegramUpdate;
      } catch {
        return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
      }

      const chatId = extractChatId(update);
      if (chatId === null) {
        return Response.json({ ok: true, ignored: true });
      }

      const id = env.ROULETTE_ROOM.idFromName(`chat:${chatId}`);
      const stub = env.ROULETTE_ROOM.get(id);
      return stub.fetch("https://room.internal/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
    }

    return Response.json({ ok: false, error: "Not Found" }, { status: 404 });
  },
};
