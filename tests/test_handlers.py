from types import SimpleNamespace as NS
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock

from aiogram.exceptions import TelegramBadRequest
from aiogram.methods import GetChat
from bot import show_profile, start


class HandlerTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.user = NS(id=123, first_name="Тест", username=None, last_name=None,
                       language_code="ru", is_premium=None, is_bot=False)
        self.message = NS(from_user=self.user, chat=NS(id=123),
                          answer=AsyncMock(), answer_photo=AsyncMock())
        self.bot = NS(get_chat=AsyncMock(return_value=NS(bio="Привет")),
                      get_user_profile_photos=AsyncMock(
                          return_value=NS(total_count=2, photos=[[NS(file_id="photo")]])))

    async def test_start(self):
        await start(self.message)
        self.message.answer.assert_awaited_once()

    async def test_own_profile(self):
        await show_profile(self.message, self.bot)
        self.bot.get_chat.assert_awaited_once_with(123)
        self.bot.get_user_profile_photos.assert_awaited_once_with(123, limit=1)
        self.message.answer_photo.assert_awaited_once_with("photo", caption="📷 Доступная аватарка")
        self.assertIn("Telegram ID: 123", self.message.answer.call_args.args[0])

    async def test_foreign_chat_is_ignored(self):
        self.message.chat.id = 456
        await show_profile(self.message, self.bot)
        self.bot.get_chat.assert_not_called()
        self.message.answer.assert_not_called()

    async def test_no_avatar(self):
        self.bot.get_user_profile_photos.return_value = NS(total_count=0, photos=[])
        await show_profile(self.message, self.bot)
        self.message.answer_photo.assert_not_called()
        self.assertIn("Доступных фото профиля: 0", self.message.answer.call_args.args[0])

    async def test_api_error_preserves_basic_profile(self):
        self.bot.get_chat.side_effect = TelegramBadRequest(GetChat(chat_id=123), "unavailable")
        await show_profile(self.message, self.bot)
        self.assertIn("Биография: Не доступна", self.message.answer.call_args.args[0])
