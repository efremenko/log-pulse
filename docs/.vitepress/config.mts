import { defineConfig } from 'vitepress'
import { plantumlPlugin } from './plantuml'

// Документация LogPulse внутри репозитория проекта.
//
// Источник правды по документации — сам LogPulse; сайт docs.tefremenko.ru/logpulse/
// собирается из этого каталога и остаётся публичной витриной.
// Внутренние материалы (архитектура, дизайн, решения, приёмка, демо-сценарии,
// производительность) лежат в docs/internal и исключены из сборки сайта.
export default defineConfig({
  lang: 'ru-RU',
  title: 'LogPulse — безопасная LLM-генерация и AI-assisted прототип',
  description:
    'LogPulse: безопасная LLM-генерация сообщений, защита фактов, отказоустойчивость и план пользовательской валидации AI-assisted прототипа.',
  // Сайт проекта LogPulse живёт на подпути /logpulse/.
  base: '/logpulse/',
  srcDir: '.',
  outDir: '.vitepress/dist',
  // Внутренние документы хранятся в репозитории, но не попадают на сайт.
  srcExclude: ['internal/**'],
  cleanUrls: true,
  lastUpdated: false,
  markdown: {
    config(md) {
      md.use(plantumlPlugin)
    }
  },
  // Строгий запрет индексации: мета-тег на каждой странице.
  head: [
    ['meta', { name: 'robots', content: 'noindex, nofollow, noarchive' }],
    ['meta', { name: 'googlebot', content: 'noindex, nofollow, noarchive' }],
    ['meta', { name: 'yandex', content: 'noindex, nofollow, noarchive' }],
    ['meta', { name: 'referrer', content: 'no-referrer' }]
  ],

  themeConfig: {
    siteTitle: 'LogPulse · документация',

    outline: {
      level: [2, 3],
      label: 'На этой странице'
    },

    nav: [
      { text: 'Главная', link: '/' },
      { text: 'LLM safety', link: '/llm-safety' },
      { text: 'Наблюдаемость и затраты', link: '/llm-observability' },
      { text: 'Прототип', link: '/prototype-scope' },
      { text: 'Валидация', link: '/user-validation' },
      { text: 'Интеграции', link: '/integrations/logpulse-gigachat' },
      {
        text: 'Исходные материалы',
        items: [
          { text: 'Техническое задание', link: '/tz' },
          { text: 'Промпт для ИИ-агента', link: '/ai-agent-prompt' }
        ]
      }
    ],

    sidebar: [
      {
        text: 'Публичная витрина',
        collapsed: false,
        items: [
          { text: 'Обзор', link: '/' },
          { text: 'Безопасность и отказоустойчивость LLM', link: '/llm-safety' },
          { text: 'Наблюдаемость и контроль затрат LLM', link: '/llm-observability' },
          { text: 'Границы прототипа', link: '/prototype-scope' },
          { text: 'План пользовательской валидации', link: '/user-validation' }
        ]
      },
      {
        text: 'Интеграции',
        collapsed: false,
        items: [
          { text: 'LogPulse и GigaChat API', link: '/integrations/logpulse-gigachat' }
        ]
      },
      {
        text: 'Исходные материалы',
        collapsed: false,
        items: [
          { text: 'Техническое задание (tz.md)', link: '/tz' },
          { text: 'Промпт для ИИ-агента (ai-agent-prompt.md)', link: '/ai-agent-prompt' }
        ]
      }
    ],

    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: 'Поиск', buttonAriaLabel: 'Поиск по документации' },
          modal: {
            noResultsText: 'Ничего не найдено',
            resetButtonTitle: 'Сбросить',
            footer: {
              selectText: 'выбрать',
              navigateText: 'перейти',
              closeText: 'закрыть'
            }
          }
        }
      }
    },

    darkModeSwitchLabel: 'Тема',
    lightModeSwitchTitle: 'Включить светлую тему',
    darkModeSwitchTitle: 'Включить тёмную тему',
    sidebarMenuLabel: 'Меню',
    returnToTopLabel: 'Наверх',
    docFooter: {
      prev: 'Предыдущий раздел',
      next: 'Следующий раздел'
    },

    footer: {
      message: 'LogPulse · безопасная LLM-генерация и AI-assisted прототип',
      copyright: '© 2026 · LogPulse'
    }
  }
})
