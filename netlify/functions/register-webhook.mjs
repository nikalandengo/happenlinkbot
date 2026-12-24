import { telegramApi, webhookSecret } from "../lib/telegram.mjs";

/**
 * Only the signed Netlify production deploy event registers a webhook.
 * No public setup endpoint and no user token in the repository.
 */
export async function registerWebhook(event, {
  readEnv = key => Netlify.env.get(key),
  createApi = telegramApi,
} = {}) {
  if (event?.deploy?.context !== "production") return "ignored";
  const token = readEnv("BOT_TOKEN");
  const secret = webhookSecret(token);
  if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(secret ?? "")) {
    console.info("Telegram registration waiting for configuration");
    return "not-configured";
  }
  const api = createApi(token);
  const me = await api("getMe");
  if (me?.username?.toLowerCase() !== "happenlinkbot") {
    throw new Error("BOT_TOKEN belongs to a different Telegram bot");
  }
  const site = new URL(event.site.url);
  site.protocol = "https:";
  site.port = "";
  if (site.hostname !== "happenlinkbot.netlify.app") {
    throw new Error("Unexpected production hostname; webhook not changed");
  }
  const url = new URL("/telegram/webhook", site);
  await api("setWebhook", {
    url: url.href,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    max_connections: 1,
    drop_pending_updates: false,
  });
  const info = await api("getWebhookInfo");
  if (info.url !== url.href || (Array.isArray(info.allowed_updates) && !info.allowed_updates.includes("callback_query"))) throw new Error("Webhook registration not confirmed");
  console.info("Telegram webhook registered and verified");
  return "registered";
}

export default {
  async deploySucceeded(event) {
    await registerWebhook(event);
  },
};
