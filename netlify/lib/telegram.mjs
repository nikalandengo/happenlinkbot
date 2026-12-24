import { createHmac } from "node:crypto";

/** Telegram Bot API client. Never print the token, request URL or profile data. */
export function webhookSecret(token) {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token ?? "")) return "";
  // Domain-separated HMAC: webhook authentication is derived, not the bot token itself.
  return createHmac("sha256", token).update("happenlink-telegram-webhook-v1").digest("hex");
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
      if (!response.ok || result.ok !== true) throw new Error("API error");
    } catch {
      // Do not forward raw fetch errors: they may contain the token in the URL.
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

export function formatProfile(user, chat, photoCount) {
  const channel = chat?.personal_chat;
  const lines = [
    "👤 Твой профиль",
    "",
    "Имя: " + user.first_name,
    "Фамилия: " + (user.last_name || "Не указана"),
    "Username: " + (user.username ? "@" + user.username : "Не указан"),
    "Telegram ID: " + user.id,
    "Язык: " + (user.language_code || "Не указан"),
    "Premium: " + (user.is_premium ? "Да" : "Нет по данным Telegram"),
    "Тип: Пользователь",
    "Доступных фото профиля: " + (photoCount ?? "Не удалось получить"),
    "",
    "Биография: " + (chat?.bio || "Не доступна"),
    "Дата рождения: " + formatBirthday(chat?.birthdate),
    "Личный канал: " + (channel?.username ? "@" + channel.username : channel?.title || "Не доступен"),
  ];
  if (Array.isArray(chat?.active_usernames) && chat.active_usernames.length) {
    lines.push("Активные username: " + chat.active_usernames.slice(0, 12).map(name => "@" + name).join(", "));
  }
  lines.push("", "Показаны только сведения, которые Telegram передал боту. Бот не сохраняет профиль.");
  return lines.join("\n");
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
  if (command !== "/profile" && text !== PROFILE_BUTTON) {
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
  if (photo) {
    try {
      await api("sendPhoto", { chat_id: user.id, photo, caption: "📷 Доступная аватарка" });
    } catch {
      // Continue with text even if Telegram cannot deliver the photo.
    }
  }
  await say(formatProfile(user, chatInfo, photoInfo?.total_count));
}
