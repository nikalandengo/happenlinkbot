"""Build a plain-text profile from fields Telegram shares with this bot."""
from typing import Any


def format_birthday(birthdate: Any) -> str:
    if birthdate is None:
        return "Не доступна"
    day = getattr(birthdate, "day", None)
    month = getattr(birthdate, "month", None)
    year = getattr(birthdate, "year", None)
    if day is None or month is None:
        return "Не доступна"
    return f"{day:02d}.{month:02d}" + (f".{year}" if year else "")


def format_profile(user: Any, chat: Any = None, photo_count: int | None = None) -> str:
    """Use only this user's own data; never guess unavailable values."""
    username = getattr(user, "username", None)
    last_name = getattr(user, "last_name", None)
    language = getattr(user, "language_code", None)
    premium = getattr(user, "is_premium", None)
    premium_text = "Да" if premium else "Не указан Telegram"
    bio = getattr(chat, "bio", None)
    birthday = getattr(chat, "birthdate", None)
    # Telegram's Bot API names this field 'birthdate'.
    active_names = getattr(chat, "active_usernames", None) or []
    linked_chat = getattr(chat, "personal_chat", None)
    linked_username = getattr(linked_chat, "username", None)
    linked_title = getattr(linked_chat, "title", None)
    channel = f"@{linked_username}" if linked_username else (linked_title or "Не доступен")
    lines = [
        "👤 Твой профиль",
        "",
        f"Имя: {user.first_name}",
        f"Фамилия: {last_name or 'Не указана'}",
        f"Username: {'@' + username if username else 'Не указан'}",
        f"Telegram ID: {user.id}",
        f"Язык: {language or 'Не указан'}",
        f"Premium: {premium_text}",
        f"Тип: {'Бот' if user.is_bot else 'Пользователь'}",
        f"Доступных фото профиля: {photo_count if photo_count is not None else 'Не удалось получить'}",
        "",
        f"Биография: {bio or 'Не доступна'}",
        f"Дата рождения: {format_birthday(birthday)}",
        f"Личный канал: {channel}",
    ]
    if active_names:
        lines.append("Активные username: " + ", ".join("@" + name for name in active_names[:12]))
        if len(active_names) > 12:
            lines.append(f"И ещё {len(active_names) - 12}")
    lines.extend(("", "ℹ️ Показаны только сведения, которые Telegram передал боту."))
    return "\n".join(lines)
