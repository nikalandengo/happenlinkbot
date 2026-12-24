// Scores are in integer tenths, not floating point. They describe fields,
// never appearance, personality, worth, wealth or actual account age.
export const SCORE_FIELDS = [
  ["avatar", "Аватарка"], ["username", "Username"], ["first", "Имя"], ["last", "Фамилия"],
  ["premium", "Telegram Premium"], ["status", "Статус в боте"],
  ["id", "Длина ID"], ["photos", "Фото профиля"], ["bio", "Описание"],
];
const length = value => typeof value === "string" ? [...value.trim()].length : 0;
const linear = (n, low, high, max, min) =>
  Math.round(max + (min - max) * Math.max(0, Math.min(1, (n - low) / (high - low))));
export const roleLabel = role => ({ owner: "Владелец", premium: "Premium", normal: "Обычный" })[role] ?? "Обычный";
export function profileScore(user, chat, photos, role = "normal") {
  const nameLen = length(user.username);
  const bioLen = length(chat?.bio);
  const count = Number.isSafeInteger(photos?.total_count) && photos.total_count >= 0 ? photos.total_count : null;
  const scores = {
    avatar: count === null ? null : count > 0 ? 20 : -20,
    username: nameLen ? linear(nameLen, 5, 32, 20, 1) : -1,
    first: length(user.first_name) ? 5 : -5,
    last: length(user.last_name) ? 5 : -5,
    premium: user.is_premium ? 20 : -20,
    status: role === "owner" ? 50 : role === "premium" ? 20 : 0,
    id: linear(String(user.id).length, 5, 10, 10, 1),
    photos: count === null ? null : count === 0 ? -10 : linear(count, 1, 11, 10, 30),
    bio: chat == null ? null : bioLen ? linear(bioLen, 1, 140, 10, 5) : -5,
  };
  return { scores, total: Object.values(scores).reduce((sum, value) => sum + (value ?? 0), 0), complete: Object.values(scores).every(v => v !== null) };
}
export const points = n => n === null || n === undefined ? "н/д" : (n > 0 ? "+" : "") + (n / 10).toFixed(1).replace(".0", "");
export const scoreText = score => "Оценка аккаунта: " + points(score.total) + " балл.\n" +
  SCORE_FIELDS.map(([key, label]) => label + ": " + points(score.scores[key])).join("\n") +
  (score.complete ? "" : "\nНедоступные данные не оцениваются.") +
  "\nЭто игровые баллы за поля профиля, не оценка человека.";
export function scoreBlocks(score) {
  return [
    { type: "heading", size: 2, text: "⚡ Оценка аккаунта: " + points(score.total) },
    { type: "table", is_bordered: true, is_compact: true, cells: SCORE_FIELDS.map(([key, label]) => [
      { text: label, align: "left", valign: "top" }, { text: points(score.scores[key]), align: "right", valign: "top" },
    ]) },
    { type: "paragraph", text: "Баллы за поля профиля, не оценка человека. Длина ID — условный критерий, а не дата регистрации." },
    ...(!score.complete ? [{ type: "paragraph", text: "Недоступные данные не оцениваются." }] : []),
  ];
}
