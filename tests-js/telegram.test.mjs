import test from "node:test";
import assert from "node:assert/strict";
import { handleUpdate as rawHandleUpdate, formatProfile, telegramApi, webhookSecret, TelegramRejection, loadNewsEmoji, createNewsEmojiLoader } from "../netlify/lib/telegram.mjs";
import { createHandler } from "../netlify/functions/telegram.mjs";
import { registerWebhook } from "../netlify/functions/register-webhook.mjs";

const handleUpdate = (update, api) => rawHandleUpdate(update, api, loadNewsEmoji);
const secret = webhookSecret("123:mock");
const user = { id: 123, first_name: "Тест", username: "example", is_bot: false };
const message = (text, chat = { id: 123, type: "private" }) => ({ update_id: 1, message: { from: user, chat, text } });
const fakeApi = (answers = {}) => {
  const calls = [];
  const api = async (method, payload) => {
    calls.push({ method, payload });
    if (answers[method] instanceof Error) throw answers[method];
    return answers[method] ?? {};
  };
  return { api, calls };
};

test("start sends own keyboard", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(message("/start"), api);
  assert.equal(calls[0].method, "getStickerSet");
  assert.deepEqual(calls[0].payload, { name: "NewsEmoji" });
  assert.equal(calls[1].method, "sendMessage");
  assert.equal(calls[1].payload.chat_id, 123);
  assert.equal(calls[1].payload.reply_markup.keyboard[0][0].text, "👤 Мой профиль");
});
test("group/private-ID mismatch ignored", async () => {
  const { api, calls } = fakeApi();
  await handleUpdate(message("/profile", { id: 123, type: "group" }), api);
  await handleUpdate(message("/profile", { id: 456, type: "private" }), api);
  assert.equal(calls.length, 0);
});
test("profile requests only sender, returns avatar and text", async () => {
  const { api, calls } = fakeApi({
    getChat: { bio: "Привет", birthdate: { day: 1, month: 2 } },
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "small" }, { file_id: "large" }]] },
  });
  await handleUpdate(message("👤 Мой профиль"), api);
  assert.equal(calls[0].payload.chat_id, 123);
  assert.equal(calls[1].payload.user_id, 123);
  assert.equal(calls.length, 4);
  assert.equal(calls[2].method, "getStickerSet");
  assert.equal(calls[3].method, "sendRichMessage");
  const payload = calls[3].payload;
  const blocks = payload.rich_message.blocks;
  assert.equal(payload.chat_id, 123);
  assert.equal(payload.protect_content, true);
  assert.equal(blocks.find(b => b.type === "photo").photo.media, "large");
  assert.equal(blocks.find(b => b.type === "table").cells[3][1].text, "123");
  assert.match(JSON.stringify(blocks), /01\.02/);
  assert.match(JSON.stringify(blocks), /Привет/);
});
test("missing optional fields don't prevent profile", async () => {
  const { api, calls } = fakeApi({ getChat: Error("no"), getUserProfilePhotos: Error("no") });
  await handleUpdate(message("/profile"), api);
  assert.equal(calls.length, 4);
  const blocks = calls.at(-1).payload.rich_message.blocks;
  assert.ok(!blocks.some(b => b.type === "photo"));
  assert.ok(blocks.some(b => b.type === "paragraph" && b.text[0].text === "Дата рождения: " && b.text[1] === "Не доступна"));
  assert.match(formatProfile(user, null, 0), /фото профиля: 0/);
});
test("rich message treats untrusted profile data as plain text", async () => {
  const { api, calls } = fakeApi({ getChat: { bio: "<img src=secret>&**" } });
  await handleUpdate(message("/profile"), api);
  const rich = calls.at(-1).payload.rich_message;
  assert.equal(rich.skip_entity_detection, true);
  assert.equal(rich.html, undefined);
  assert.ok(rich.blocks.some(b => b.type === "paragraph" && b.text[1] === "<img src=secret>&**"));
});
test("confirmed unsupported rich API falls back to one photo with caption", async () => {
  const { api, calls } = fakeApi({
    sendRichMessage: new TelegramRejection("sendRichMessage", 404),
    getChat: { bio: "Profile" },
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] },
  });
  await handleUpdate(message("/profile"), api);
  assert.deepEqual(calls.map(c => c.method), ["getChat", "getUserProfilePhotos", "getStickerSet", "sendRichMessage", "sendPhoto"]);
  assert.equal(calls.at(-1).payload.photo, "avatar");
  assert.match(calls.at(-1).payload.caption, /Profile/);
  assert.match(calls.at(-1).payload.caption, /Telegram ID: 123/);
});
test("plain mode works without sending rich message and preserves keyboard", async () => {
  const { api, calls } = fakeApi({ getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] } });
  await handleUpdate(message("/profile_plain"), api);
  assert.deepEqual(calls.map(c => c.method), ["getChat", "getUserProfilePhotos", "sendPhoto"]);
  assert.equal(calls[2].payload.reply_markup.keyboard[0][0].text, "👤 Мой профиль");
});
test("invalid photo falls back to one text response after definite rejection", async () => {
  const { api, calls } = fakeApi({
    sendRichMessage: new TelegramRejection("sendRichMessage", 400),
    sendPhoto: new TelegramRejection("sendPhoto", 400),
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] },
  });
  await handleUpdate(message("/profile"), api);
  assert.deepEqual(calls.map(c => c.method), ["getChat", "getUserProfilePhotos", "getStickerSet", "sendRichMessage", "sendPhoto", "sendMessage"]);
  assert.match(calls.at(-1).payload.text, /Telegram ID: 123/);
});
test("timeout does not cause a second delivery attempt in a different format", async () => {
  const { api, calls } = fakeApi({ sendRichMessage: Error("timeout") });
  await assert.rejects(handleUpdate(message("/profile"), api), /timeout/);
  assert.equal(calls.length, 4);
});
test("long plain caption respects limit and offers full text command", async () => {
  const { api, calls } = fakeApi({
    getChat: { bio: "😀".repeat(600) },
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] },
  });
  await handleUpdate(message("/profile_plain"), api);
  assert.ok(calls.at(-1).payload.caption.length <= 1024);
  assert.match(calls.at(-1).payload.caption, /\/profile_text$/);
  await handleUpdate(message("/profile_text"), api);
  assert.equal(calls.at(-1).method, "sendMessage");
  assert.match(calls.at(-1).payload.text, /😀{1}/u);
});
test("API distinguishes definite rejection without leaking Telegram error description", async () => {
  const api = telegramApi("123:mock", async () => Response.json({
    ok: false, error_code: 400, description: "secret 123:mock",
  }, { status: 400 }));
  await assert.rejects(api("sendRichMessage"), error =>
    error instanceof TelegramRejection && error.code === 400 && !error.message.includes("123:mock"));
});
const demoPack = {
  name: "NewsEmoji", sticker_type: "custom_emoji",
  stickers: [
    { emoji: "👀", custom_emoji_id: "101" },
    { emoji: "⚡️", custom_emoji_id: "102" },
    { emoji: "❗️", custom_emoji_id: "103" },
    { emoji: "🔒", custom_emoji_id: "104" },
    { emoji: "🙂", custom_emoji_id: "105" },
    { emoji: "📋", custom_emoji_id: "invalid" },
  ],
};
test("requested set supplies native custom emoji for article headings and footer", async () => {
  const { api, calls } = fakeApi({
    getStickerSet: demoPack,
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] },
  });
  await handleUpdate(message("/profile"), api);
  const payload = calls.at(-1).payload;
  assert.equal(calls.at(-1).method, "sendRichMessage");
  assert.equal(payload.rich_message.blocks[0].text[0].custom_emoji_id, "101");
  assert.equal(payload.rich_message.blocks[0].text[0].alternative_text, "👀");
  assert.equal(payload.rich_message.blocks[1].photo.media, "avatar");
  const custom = payload.rich_message.blocks.filter(b => b.type === "heading" || b.type === "footer").map(b => b.text[0]).filter(i => i?.custom_emoji_id);
  assert.deepEqual(custom.map(i => i.custom_emoji_id), ["101", "102", "103", "104"]);
  assert.equal(calls.filter(c => c.method.startsWith("send")).length, 1);
});
test("welcome uses a custom emoji entity with exact UTF-16 offset and length", async () => {
  const { api, calls } = fakeApi({ getStickerSet: demoPack });
  await handleUpdate(message("/start"), api);
  const payload = calls.at(-1).payload;
  assert.ok(payload.text.startsWith("🙂 "));
  assert.deepEqual(payload.entities, [{ type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "105" }]);
});
test("custom emoji rejection retries rich layout, preserving avatar", async () => {
  const { api, calls } = fakeApi({
    getStickerSet: demoPack,
    getUserProfilePhotos: { total_count: 1, photos: [[{ file_id: "avatar" }]] },
  });
  let rejected = false;
  await handleUpdate(message("/profile"), (method, payload) => {
    const result = api(method, payload);
    if (method === "sendRichMessage" && !rejected) {
      rejected = true;
      return result.then(() => { throw new TelegramRejection(method, 400); });
    }
    return result;
  });
  assert.deepEqual(calls.slice(-2).map(c => c.method), ["sendRichMessage", "sendRichMessage"]);
  const blocks = calls.at(-1).payload.rich_message.blocks;
  assert.equal(blocks[0].text[0], "👤");
  assert.equal(blocks[1].photo.media, "avatar");
  assert.ok(!JSON.stringify(blocks).includes("custom_emoji_id"));
});
test("missing or wrong emoji pack leaves the rich profile functional", async () => {
  for (const answer of [Error("unavailable"), { ...demoPack, name: "OtherSet" }]) {
    const { api, calls } = fakeApi({ getStickerSet: answer });
    await handleUpdate(message("/profile"), api);
    assert.equal(calls.at(-1).method, "sendRichMessage");
    assert.equal(calls.at(-1).payload.rich_message.blocks[0].text[0], "👤");
  }
});
test("public emoji metadata cache deduplicates concurrent and repeated calls", async () => {
  const { api, calls } = fakeApi({ getStickerSet: demoPack });
  const getPack = createNewsEmojiLoader();
  const [a, b] = await Promise.all([getPack(api), getPack(api)]);
  assert.equal(a, b);
  assert.equal((await getPack(api)).size, 5);
  assert.equal(calls.length, 1);
});
test("unauthenticated requests rejected before API access", async () => {
  const handler = createHandler({ readEnv: () => "123:mock", createApi: () => { throw new Error("must not call"); } });
  assert.equal((await handler(new Request("https://example.com", { method: "POST", body: "{}" }))).status, 401);
  assert.equal((await handler(new Request("https://example.com"))).status, 405);
});
test("authorized webhook works", async () => {
  const { api, calls } = fakeApi();
  const handler = createHandler({
    readEnv: key => ({ BOT_TOKEN: "123:mock" })[key],
    createApi: () => api,
    createDb: () => null,
  });
  const request = new Request("https://example.com", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify(message("/start")),
  });
  assert.equal((await handler(request)).status, 200);
  assert.equal(calls.at(-1).method, "sendMessage");
});
test("invalid update rejected", async () => {
  const handler = createHandler({ readEnv: key => ({ BOT_TOKEN: "123:mock" })[key] });
  const request = new Request("https://example.com", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret }, body: "{}" });
  assert.equal((await handler(request)).status, 400);
});
test("registration ignores preview deployments", async () => {
  assert.equal(await registerWebhook({ deploy: { context: "deploy-preview" } }, { readEnv: () => { throw new Error("must not read"); } }), "ignored");
});
test("production webhook registered and checked", async () => {
  const liveUrl = "https://happenlinkbot.netlify.app/telegram/webhook";
  const { api, calls } = fakeApi({ getMe: { username: "happenlinkbot" }, getWebhookInfo: { url: liveUrl } });
  const result = await registerWebhook({ deploy: { context: "production" }, site: { url: "http://happenlinkbot.netlify.app" } }, {
    readEnv: key => ({ BOT_TOKEN: "123:mock" })[key], createApi: () => api,
  });
  assert.equal(result, "registered");
  assert.equal(calls[1].method, "setWebhook");
  assert.equal(calls[1].payload.url, liveUrl);
  assert.equal(calls[1].payload.secret_token, secret);
  assert.deepEqual(calls[1].payload.allowed_updates, ["message", "callback_query"]);
});
test("wrong bot token can't redirect another bot", async () => {
  const { api, calls } = fakeApi({ getMe: { username: "different_bot" } });
  await assert.rejects(registerWebhook({ deploy: { context: "production" }, site: { url: "https://happenlinkbot.netlify.app" } }, {
    readEnv: key => ({ BOT_TOKEN: "123:mock" })[key], createApi: () => api,
  }), /different/);
  assert.equal(calls.length, 1);
});
test("Telegram fetch errors don't expose tokens", async () => {
  const api = telegramApi("123:mock", async () => { throw new Error("secret 123:mock"); });
  await assert.rejects(api("getMe"), /^Error: Telegram request failed: getMe$/);
});

test("webhook secret is derived and is not the bot token", () => {
  assert.match(webhookSecret("123:mock"), /^[a-f0-9]{64}$/);
  assert.notEqual(webhookSecret("123:mock"), webhookSecret("456:mock"));
  assert.equal(webhookSecret(undefined), "");
});
