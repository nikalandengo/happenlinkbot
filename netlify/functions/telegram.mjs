import { timingSafeEqual } from "node:crypto";
import { telegramApi, webhookSecret } from "../lib/telegram.mjs";
import { processUpdate } from "../lib/battle.mjs";
import { createBattleDb } from "../lib/battle-db.mjs";

function response(body, status) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function validSecret(received, expected) {
  if (typeof received !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(expected ?? "")) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createHandler({
  readEnv = key => Netlify.env.get(key),
  createApi = telegramApi,
  createDb = createBattleDb,
} = {}) {
  return async request => {
    if (request.method !== "POST") return response("Method not allowed", 405);
    const token = readEnv("BOT_TOKEN");
    if (!validSecret(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), webhookSecret(token))) {
      return response("Unauthorized", 401);
    }
    let update;
    try {
      const body = await request.text();
      if (Buffer.byteLength(body) > 256 * 1024) return response("Request too large", 413);
      update = JSON.parse(body);
      if (!update || !Number.isSafeInteger(update.update_id)) return response("Invalid update", 400);
    } catch {
      return response("Invalid JSON", 400);
    }

    try {
      let db = null;
      try { db = createDb(); } catch { /* fail closed for battles; profile remains available */ }
      await processUpdate(update, createApi(token), { db, ownerId: readEnv("OWNER_TELEGRAM_ID") || "" });
      return response("OK", 200);
    } catch {
      // A temporary API error lets Telegram retry. No user data is logged.
      return response("Temporary error", 503);
    }
  };
}

export default createHandler();
export const config = { path: "/telegram/webhook" };
