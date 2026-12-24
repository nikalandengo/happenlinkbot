import { createHmac } from "node:crypto";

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
      if (result?.ok === false && [400, 404].includes(result.error_code) &&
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
export const keyboard = {
  keyboard: [[{ text: PROFILE_BUTTON }]],
  resize_keyboard: true,
  input_field_placeholder: "Выбери действие",
};

function formatBirthday(date) {
  if (!date?.day || !date?.month) return "Не доступна";
  return String(date.day).padStart(2, "0") + "." +
    String(date.month).padStart(2, "0") + (date.year ? "." + date.year : "");
}

const PRIVACY_NOTE = "Показаны только сведения, которые Telegram передал боту. Бот не сохраняет профиль.";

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

export function formatProfile(user, chat, photoCount) {
  const { account, details } = profileFields(user, chat, photoCount);
  const lines = rows => rows.map(([key, value]) => key + ": " + value).join("\n");
  return ["👤 Твой профиль", lines(account), lines(details), PRIVACY_NOTE].join("\n\n");
}

// Structured Bot API blocks, not HTML interpolation: names and bios are plain
// text, even when they contain markup. No image is fetched or publicly hosted.
export function richProfile(user, chat, photoCount, photo) {
  const { account, details } = profileFields(user, chat, photoCount);
  const heading = (text, size) => ({ type: "heading", text, size });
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
  const blocks = [heading("Твой профиль", 1)];
  if (photo) blocks.push({ type: "photo", photo: { type: "photo", media: photo } });
  blocks.push(heading("Аккаунт", 2), table(account), { type: "divider" }, heading("Дополнительно", 2));
  for (const [label, value] of details) {
    blocks.push({ type: "paragraph", text: [{ type: "bold", text: label + ": " }, String(value)] });
  }
  blocks.push({ type: "footer", text: PRIVACY_NOTE });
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
export async function handleUpdate(update, api) {
  const message = update?.message;
  const user = message?.from;
  if (!user || user.is_bot || message.chat?.type !== "private" ||
      !Number.isSafeInteger(user.id) || message.chat.id !== user.id) return;

  const text = typeof message.text === "string" ? message.text.trim() : "";
  const command = text.split(/\s+/)[0].split("@")[0];
  const say = (text) => api("sendMessage", { chat_id: user.id, text, reply_markup: keyboard });

  if (command === "/start") {
    await say("Привет! Нажми «Мой профиль», чтобы увидеть данные своего аккаунта. Бот не сохраняет профиль.");
    return;
  }
  if (command !== "/profile" && command !== "/profile_plain" && command !== "/profile_text" && text !== PROFILE_BUTTON) {
    await say("Нажми «Мой профиль» или введи /profile.");
    return;
  }
  // Optional fields are independent: a privacy restriction must not stop the profile.
  const [chat, photos] = await Promise.allSettled([
    api("getChat", { chat_id: user.id }),
    api("getUserProfilePhotos", { user_id: user.id, limit: 1 }),
  ]);
  const chatInfo = chat.status === "fulfilled" ? chat.value : null;
  const photoInfo = photos.status === "fulfilled" ? photos.value : null;
  const sizes = photoInfo?.photos?.[0];
  const photo = sizes?.at(-1)?.file_id;
  const profileText = formatProfile(user, chatInfo, photoInfo?.total_count);
  if (command !== "/profile_plain" && command !== "/profile_text") {
    try {
      await api("sendRichMessage", {
        chat_id: user.id,
        rich_message: richProfile(user, chatInfo, photoInfo?.total_count, photo),
        reply_markup: keyboard,
        protect_content: true,
      });
      return;
    } catch (error) {
      if (!canFallback(error)) throw error;
    }
  }
  await sendPlainProfile(api, user.id, profileText, command === "/profile_text" ? undefined : photo);
}
