import { defineI18n } from '@bolide/i18n'

/** The mail the app sends, in English and Russian. Each user gets the locale they signed up with. */
export const { i18nModule, T, i18n } = defineI18n({
  defaultLocale: 'en',
  messages: {
    invite: {
      subject: '{name} invited you to "{board}"',
      body: '{name} invited you to the board "{board}".\n\nOpen this link to join it (it works for 7 days):\n{link}',
    },
    digest: {
      subject: '{count, plural, one {# card needs} other {# cards need}} you today',
      body: 'Due today or overdue:\n\n{list}\n\nOpen the board: {link}',
      line: '- {title} ({board}), due {due, date}',
    },
  },
  translations: {
    ru: {
      invite: {
        subject: '{name} приглашает вас на доску «{board}»',
        body: '{name} приглашает вас на доску «{board}».\n\nЧтобы присоединиться, откройте ссылку (она действует 7 дней):\n{link}',
      },
      digest: {
        subject: '{count, plural, one {# карточка ждёт} few {# карточки ждут} many {# карточек ждут} other {# карточки ждут}} вас сегодня',
        body: 'Срок сегодня или уже прошёл:\n\n{list}\n\nОткрыть доску: {link}',
        line: '- {title} ({board}), срок {due, date}',
      },
    },
  },
})
