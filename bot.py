"""Happenlink: the first Telegram bot, built for learning."""
import asyncio
import logging
import os

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandStart
from aiogram.types import KeyboardButton, Message, ReplyKeyboardMarkup
from profile_view import format_profile

PROFILE_BUTTON = "👤 Мой профиль"
router = Router()

# Profile messages only go to the person requesting their own profile.
router.message.filter(F.chat.type == ChatType.PRIVATE)

keyboard = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=PROFILE_BUTTON)]],
    resize_keyboard=True,
    input_field_placeholder="Выбери действие",
)


@router.message(CommandStart())
async def start(message: Message) -> None:
    await message.answer(
        "Привет! Нажми «Мой профиль», чтобы увидеть данные, которые Telegram "
        "разрешает показать о твоём аккаунте. Бот не сохраняет твой профиль.",
        reply_markup=keyboard,
    )


@router.message(Command("profile"))
@router.message(F.text == PROFILE_BUTTON)
async def show_profile(message: Message, bot: Bot) -> None:
    user = message.from_user
    if user is None or message.chat.id != user.id or user.is_bot:
        return

    # An optional profile field or picture can be unavailable due to privacy settings.
    chat = None
    try:
        chat = await bot.get_chat(user.id)
    except TelegramAPIError:
        pass

    photo_count = None
    try:
        photos = await bot.get_user_profile_photos(user.id, limit=1)
        photo_count = photos.total_count
        if photos.photos and photos.photos[0]:
            await message.answer_photo(
                photos.photos[0][-1].file_id,
                caption="📷 Доступная аватарка",
            )
    except TelegramAPIError:
        # The main text can still be shown when a photo cannot be retrieved.
        pass

    await message.answer(format_profile(user, chat, photo_count), reply_markup=keyboard)


@router.message()
async def help_message(message: Message) -> None:
    await message.answer("Нажми «Мой профиль» или введи /profile.", reply_markup=keyboard)


async def main() -> None:
    token = os.getenv("BOT_TOKEN")
    if not token:
        raise SystemExit("BOT_TOKEN не задан. Добавь его в секреты хостинга.")
    # Do not print personal data or secrets in normal logs.
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")
    dp = Dispatcher()
    dp.include_router(router)
    async with Bot(token=token) as bot:
        await bot.delete_webhook(drop_pending_updates=False)
        await dp.start_polling(bot, handle_as_tasks=False, allowed_updates=dp.resolve_used_update_types())


if __name__ == "__main__":
    asyncio.run(main())
