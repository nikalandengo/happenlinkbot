import { createHmac } from "node:crypto";
import { profileScore, scoreBlocks, scoreText, roleLabel } from "./score.mjs";

/** Telegram Bot API client. Never print the token, request URL or profile data. */
export function webhookSecret(token) {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token ?? "")) return "";
  // Domain-separated HMAC: webhook authentication is derived, not the bot token itself.
  return createHmac("sha256", token).update("happenlink-telegram-webhook-v1").digest("hex");
}

export class TelegramRejection extends Error {
  constructor(method, code) {
    super("Telegram request rejected: " + method);
    this.code = code;
  }
}

function canFallback(error) {
  // A definite rejection means no message was sent. Never retry with a different
  // format after a timeout or ambiguous network error: it could duplicate a reply.
  return error instanceof TelegramRejection && [400, 404].includes(error.code);
}

export function telegramApi(token, fetchImpl = fetch) {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token ?? "")) {
    throw new Error("Invalid bot configuration");
  }

  return async (method, payload = {}) => {
    let result;
    try {
      const response = await fetchImpl(
        "https://api.telegram.org/bot" + token + "/" + method,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        },
      );
      result = await response.json();
      if (result?.ok === false && [400, 403, 404].includes(result.error_code) &&
          response.status === result.error_code) {
        throw new TelegramRejection(method, result.error_code);
      }
      if (!response.ok || result?.ok !== true) throw new Error("API error");
    } catch (error) {
      // Do not forward raw fetch errors: they may contain the token in the URL.
      if (error instanceof TelegramRejection) throw error;
      throw new Error("Telegram request failed: " + method);
    }
    return result.result;
  };
}

export const PROFILE_BUTTON = "👤 Мой профиль";
export const BATTLE_BUTTON = "⚔️ Батл";
export const PREMIUM_BUTTON = "⭐ Статус";
export const keyboard = {
  keyboard: [[{ text: PROFILE_BUTTON }], [{ text: BATTLE_BUTTON }, { text: PREMIUM_BUTTON }]],
  resize_keyboard: true,
  input_field_placeholder: "Выбери действие",
};

export const NEWS_EMOJI_SET = "NewsEmoji";
const normalizedEmoji = emoji => emoji.replace(/[\uFE0E\uFE0F]/g, "");

// Retrieve only the public sticker metadata; Telegram renders the original
// native emoji by ID. No stickers are copied or rehosted by Happenlink.
export async function loadNewsEmoji(api) {
  try {
    const set = await api("getStickerSet", { name: NEWS_EMOJI_SET });
    if (set?.name?.toLowerCase() !== NEWS_EMOJI_SET.toLowerCase() ||
        set.sticker_type !== "custom_emoji" || !Array.isArray(set.stickers)) return new Map();
    const icons = new Map();
    for (const item of set.stickers) {
      if (typeof item?.emoji !== "string" || !item.emoji ||
          typeof item?.custom_emoji_id !== "string" || !/^\d+$/.test(item.custom_emoji_id)) continue;
      const key = normalizedEmoji(item.emoji);
      if (!icons.has(key)) icons.set(key, {
        type: "custom_emoji", custom_emoji_id: item.custom_emoji_id, alternative_text: item.emoji,
      });
    }
    return icons;
  } catch {
    return new Map();
  }
}

export function createNewsEmojiLoader() {
  let cached, until = 0, pending;
  return async api => {
    if (cached && Date.now() < until) return cached;
    // Share one request in a warm function instance. Cache only public metadata.
    if (!pending) {
      pending = loadNewsEmoji(api).then(icons => {
        cached = icons;
        until = Date.now() + (icons.size ? 3600_000 : 60_000);
        pending = undefined;
        return icons;
      });
    }
    return pending;
  };
}
const getNewsEmoji = createNewsEmojiLoader();

function pickEmoji(icons, candidates, fallback, used = new Set()) {
  for (const candidate of candidates) {
    const icon = icons.get(normalizedEmoji(candidate));
    if (icon && !used.has(icon.custom_emoji_id)) {
      used.add(icon.custom_emoji_id);
      return icon;
    }
  }
  return fallback;
}

function formatBirthday(date) {
  if (!date?.day || !date?.month) return "Не доступна";
  return String(date.day).padStart(2, "0") + "." +
    String(date.month).padStart(2, "0") + (date.year ? "." + date.year : "");
}

const PRIVACY_NOTE = "Фото и поля профиля не сохраняются. После подтверждения батла хранятся только баллы и данные приглашения.";

function profileFields(user, chat, photoCount) {
  const channel = chat?.personal_chat;
  const account = [
    ["Имя", user.first_name],
    ["Фамилия", user.last_name || "Не указана"],
    ["Username", user.username ? "@" + user.username : "Не указан"],
    ["Telegram ID", String(user.id)],
    ["Язык", user.language_code || "Не указан"],
    ["Premium", user.is_premium ? "Да" : "Нет по данным Telegram"],
    ["Тип", "Пользователь"],
    ["Доступных фото профиля", String(photoCount ?? "Не удалось получить")],
  ];
  const details = [
    ["Биография", chat?.bio || "Не доступна"],
    ["Дата рождения", formatBirthday(chat?.birthdate)],
    ["Личный канал", channel?.username ? "@" + channel.username : channel?.title || "Не доступен"],
  ];
  if (Array.isArray(chat?.active_usernames) && chat.active_usernames.length) {
    details.push(["Активные username", chat.active_usernames.slice(0, 12).map(name => "@" + name).join(", ")]);
  }
  return { account, details };
}

export function formatProfile(user, chat, photoCount, role = "normal", score) {
  const { account, details } = profileFields(user, chat, photoCount);
  const lines = rows => rows.map(([key, value]) => key + ": " + value).join("\n");
  return ["👤 Твой профиль" + (score ? " · " + (score.total / 10).toFixed(1) + " балл." : ""), lines(account), "Статус в боте: " + roleLabel(role), lines(details), ...(score ? [scoreText(score)] : []), PRIVACY_NOTE].join("\n\n");
}

// Structured Bot API blocks, not HTML interpolation: names and bios are plain
// text, even when they contain markup. No image is fetched or publicly hosted.
export function richProfile(user, chat, photoCount, photo, icons = new Map(), role = "normal", score) {
  const { account, details } = profileFields(user, chat, photoCount);
  const used = new Set();
  const heading = (text, size, candidates, fallback) => ({
    type: "heading", size, text: [pickEmoji(icons, candidates, fallback, used), " " + text],
  });
  const table = rows => ({
    type: "table",
    is_bordered: true,
    is_striped: true,
    is_compact: true,
    cells: rows.map(([label, value]) => [
      { text: { type: "bold", text: label }, align: "left", valign: "top" },
      { text: String(value), align: "left", valign: "top" },
    ]),
  });
  const blocks = [heading("Твой профиль", 1, ["👤", "👥", "👀", "🙂"], "👤")];
  if (photo) blocks.push({ type: "photo", photo: { type: "photo", media: photo } });
  blocks.push(
    heading("Аккаунт", 2, ["📋", "📊", "📝", "⚡", "⭐"], "📋"),
    table(account), { type: "divider" },
    heading("Дополнительно", 2, ["ℹ️", "💬", "📌", "❗️"], "ℹ️"),
  );
  for (const [label, value] of details) {
    blocks.push({ type: "paragraph", text: [{ type: "bold", text: label + ": " }, String(value)] });
  }
  blocks.push({ type: "paragraph", text: [{ type: "bold", text: "Статус в боте: " }, roleLabel(role)] });
  if (score) blocks.push({ type: "divider" }, ...scoreBlocks(score));
  blocks.push({ type: "footer", text: [
    pickEmoji(icons, ["🔒", "🛡️", "✅", "✔️"], "🔒", used), " " + PRIVACY_NOTE,
  ] });
  return { blocks, skip_entity_detection: true };
}

function captionText(text) {
  // Use UTF-16 length conservatively and avoid cutting a surrogate pair.
  if (text.length <= 1024) return text;
  const suffix = "\n… Полный текст: /profile_text";
  let body = text.slice(0, 1024 - suffix.length);
  if (/[\uD800-\uDBFF]$/.test(body)) body = body.slice(0, -1);
  return body + suffix;
}

async function sendPlainProfile(api, chatId, text, photo) {
  const options = { chat_id: chatId, reply_markup: keyboard, protect_content: true };
  if (photo) {
    try {
      await api("sendPhoto", { ...options, photo, caption: captionText(text) });
      return;
    } catch (error) {
      if (!canFallback(error)) throw error;
    }
  }
  await api("sendMessage", { ...options, text });
}

/** A request can show only the profile of its own sender, only in a private chat. */
export async function handleUpdate(update, api, getEmojiPack = getNewsEmoji, role = "normal") {
  const message = update?.message;
  const user = message?.from;
  if (!user || user.is_bot || message.chat?.type !== "private" ||
      !Number.isSafeInteger(user.id) || message.chat.id !== user.id) return;

  const text = typeof message.text === "string" ? message.text.trim() : "";
  const command = text.split(/\s+/)[0].split("@")[0];
  const say = (text) => api("sendMessage", { chat_id: user.id, text, reply_markup: keyboard });

  if (command === "/start") {
    const greeting = "Привет! Нажми «Мой профиль» для оценки аккаунта или «Батл», чтобы сравнить баллы с согласным соперником. Бот помнит только ID, статус и временные результаты. Отключить приглашения: /battle_off. Удалить данные: /forget.";
    const icons = await getEmojiPack(api);
    const icon = pickEmoji(icons, ["👋", "🙂", "😊", "👀"], "👋");
    if (typeof icon !== "string") {
      try {
        await api("sendMessage", {
          chat_id: user.id, text: icon.alternative_text + " " + greeting,
          entities: [{ type: "custom_emoji", offset: 0, length: icon.alternative_text.length,
            custom_emoji_id: icon.custom_emoji_id }],
          reply_markup: keyboard,
        });
        return;
      } catch (error) {
        if (!canFallback(error)) throw error;
      }
    }
    await say("👋 " + greeting);
    return;
  }
  if (command !== "/profile" && command !== "/profile_plain" && command !== "/profile_text" && text !== PROFILE_BUTTON) {
    await say("Нажми «Мой профиль» или введи /profile.");
    return;
  }
  // Optional fields are independent: a privacy restriction must not stop the profile.
  const wantsRich = command !== "/profile_plain" && command !== "/profile_text";
  const [chat, photos, pack] = await Promise.allSettled([
    api("getChat", { chat_id: user.id }),
    api("getUserProfilePhotos", { user_id: user.id, limit: 1 }),
    wantsRich ? getEmojiPack(api) : Promise.resolve(new Map()),
  ]);
  const chatInfo = chat.status === "fulfilled" ? chat.value : null;
  const photoInfo = photos.status === "fulfilled" ? photos.value : null;
  const sizes = photoInfo?.photos?.[0];
  const photo = sizes?.at(-1)?.file_id;
  const score = profileScore(user, chatInfo, photoInfo, role);
  const profileText = formatProfile(user, chatInfo, photoInfo?.total_count, role, score);
  if (wantsRich) {
    const icons = pack.status === "fulfilled" ? pack.value : new Map();
    const sendRich = icons => api("sendRichMessage", {
      chat_id: user.id,
      rich_message: richProfile(user, chatInfo, photoInfo?.total_count, photo, icons, role, score),
      reply_markup: keyboard,
      protect_content: true,
    });
    try {
      await sendRich(icons);
      return;
    } catch (error) {
      if (!canFallback(error)) throw error;
      // Telegram may reject a custom emoji if this bot is not entitled to use
      // it. Keep the rich layout and photo; only remove the custom emoji.
      if (icons.size && error.code === 400) {
        try {
          await sendRich(new Map());
          return;
        } catch (plainError) {
          if (!canFallback(plainError)) throw plainError;
        }
      }
    }
  }
  await sendPlainProfile(api, user.id, profileText, command === "/profile_text" ? undefined : photo);
}
