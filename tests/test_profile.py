from types import SimpleNamespace as NS
import unittest

from profile_view import format_birthday, format_profile


class ProfileTests(unittest.TestCase):
    def setUp(self):
        self.user = NS(id=987654321, first_name="Тест", last_name=None, username=None,
                       language_code=None, is_premium=None, is_bot=False)

    def test_minimal_profile(self):
        text = format_profile(self.user)
        self.assertIn("Имя: Тест", text)
        self.assertIn("Telegram ID: 987654321", text)
        self.assertIn("Username: Не указан", text)
        self.assertIn("Дата рождения: Не доступна", text)
        self.assertIn("Доступных фото профиля: Не удалось получить", text)

    def test_photos_zero(self):
        self.assertIn("Доступных фото профиля: 0", format_profile(self.user, photo_count=0))

    def test_available_fields(self):
        user = NS(id=987654321, first_name="<Тест>", last_name="Имя", username="example",
                  language_code="uk", is_premium=True, is_bot=False)
        chat = NS(bio="Учусь Python", birthdate=NS(day=1, month=2, year=None),
                  active_usernames=["example", "alias"], personal_chat=NS(username="channel"))
        text = format_profile(user, chat, 2)
        for fragment in ("<Тест>", "@example", "Premium: Да", "01.02",
                         "Учусь Python", "2", "@alias", "@channel"):
            self.assertIn(fragment, text)

    def test_birthday(self):
        self.assertEqual(format_birthday(NS(day=3, month=9, year=2000)), "03.09.2000")
        self.assertEqual(format_birthday(None), "Не доступна")


if __name__ == "__main__":
    unittest.main()
