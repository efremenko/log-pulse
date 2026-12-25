# Архитектура LogPulse (MVP)

## 1. Обзор

LogPulse — монолитное веб-приложение на Next.js App Router (React 19, TypeScript strict) с собственным CSS и SQLite (Drizzle ORM). Внешние сервисы не обязательны: WMS, LLM и обезличивание подключаются через порты и по умолчанию имеют локальные детерминированные демо-реализации.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Браузер (React-клиенты: EventsScreen, NewEventForm, ReviewScreen, …)       │
│  • только отображение и ввод; бизнес-правил в компонентах нет              │
│  • fetch к /api/* (src/lib/api.ts), тема в localStorage, токены — из API   │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ HTTP (JSON / EditorDoc)
┌───────────────────────────────▼────────────────────────────────────────────┐
│ Next.js App Router (сервер — источник истины)                              │
│  • страницы /events, /events/new, /events/[id]/review (SSR, force-dynamic) │
│  • route handlers /api/events*, /api/health, единый формат ошибок          │
│  • вызов LogPulseService                                                    │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │
┌───────────────────────────────▼────────────────────────────────────────────┐
│ application/  LogPulseService, DTO, zod-схемы, ошибки, порты, таймауты     │
└───────┬───────────────────────────────────────────────┬────────────────────┘
        │ использует                                     │ реализует порты
┌───────▼──────────────────────┐         ┌──────────────▼─────────────────────┐
│ domain/  чистые функции      │         │ infrastructure/                    │
│ справочники, даты МСК, сроки │         │ SQLite+Drizzle, репозитории,      │
│ WMS-фильтрация, получатели,  │◄────────│ DemoWmsAdapter, DemoAnonymizer,    │
│ факты, шаблоны, темы, статусы│  типы   │ DemoLlmProvider / OpenAiCompat /   │
│ EditorDoc, валидатор, SMS    │         │ Disabled, логгер без ПДн, конфиг,  │
│                              │         │ DI-контейнер (getRuntime)          │
└──────────────────────────────┘         └────────────────────────────────────┘
```

Ключевые принципы:

- **Сервер — источник истины.** Клиент не рассчитывает сроки, не собирает финальный текст, не пересчитывает SMS и не принимает решений о блокировках. Все проверки повторяются на сервере, при подтверждении — в транзакции.
- **Чистый домен.** `src/domain/*` не импортирует БД, Next.js и сеть; все функции детерминированы, время передаётся аргументом.
- **Порты и адаптеры.** `WmsPort`, `LlmPort`, `AnonymizerPort`, `Clock` объявлены в `src/application/ports.ts`; инфраструктура предоставляет демо- и боевые (контрактные) реализации, тесты легко подменяют их фейками.
- **Типобезопасность.** TypeScript strict, zod для валидации входа API (включая strict-схему `EditorDoc`), запрет `any` в ESLint.

## 2. Слои и файлы

### `src/domain` — бизнес-правила без I/O

| Файл | Ответственность |
|---|---|
| `catalogs.ts` | Константы MVP: объект, пользователь, контакт, 5 типов событий (`EVENT_TYPES`), 7 сроков (`TERMS`), статусы и русские подписи, темы писем (таблица 4.3) |
| `datetime.ts` | Работа с `Europe/Moscow` (UTC+3, без DST): парсинг/форматирование `DD.MM.YYYY HH:MM`, границы московских суток, `periodRange`, нормализация российских телефонов |
| `terms.ts` | `computeDeadline`, `eventWindow` (включая `OVER_48` и `EXACT`), `isWithinWindow` |
| `wms.ts` | Типы `WmsDataset`, `DriverTrip` (связан с заказом), `SupplierDelivery` (связана с поставщиком); фильтрация строк по окну срока, дедупликация водителей (по телефону, связь с заказами) и поставщиков (по email, связь с поставками), `linkedNumbersOfKind` |
| `facts.ts` | Справочник фактов события: значения, директивы по типам (водителям — «отгрузка»), штрафной блок, «Северные ворота», точный срок. Персональных фактов (заказы, плановые времена, суммы) нет; `affected_supplies` содержит только поставки поставщиков |
| `messages.ts` | `factsForEvent`, `planStreams` (состав потоков; для `H2` — только водители), `FALLBACK_REASON_TEXT` (включая `llm_invalid_output`), статус потока по результату валидации |
| `personalization.ts` | `personalizeFinalText`: «лайт»-персонализация писем — подстановка `affected_supplies` из связанных поставок получателя (`recipient.linked`) на лету, без отдельного шаблона и вызова LLM |
| `templates.ts` | `defaultTemplateConfig`, шаблоны SMS/email (SMS водителям — короткий, ≤160 символов), темы писем, `FIXED_SIGNATURE` («С уважением, …») |
| `editor.ts` | `EditorDoc` (`text`/`token`), строгая zod-схема, нормализация, парсинг маркеров <code v-pre>{{fact:key}}</code>, рендеринг, подсчёт code points, поиск цифр/неизвестных плейсхолдеров |
| `validation.ts` | `validateStreamDocument`: токены, обязательные/опциональные факты, дубли, цифры, плейсхолдеры, тема, подпись, отсутствие собственной подписи и строки «Тема:» в теле письма, SMS-лимиты (160/320), `scope`/`factKey` у ошибок, `recipientStatusForValidation`, тексты сообщений об ошибках |
| `status.ts` | Правила переходов: `canEditStep1`, `canGenerate`, `canEditStreams`, `canConfirm`, `canCancel`, `deriveReviewStatus` |

### `src/application` — сценарии

| Файл | Ответственность |
|---|---|
| `service.ts` | `LogPulseService`: `listEvents`, `getEventDetails`, `createOrUpdateEvent`, `generate`, `updateStream`, `regenerateStream`, `confirm`, `cancel` |
| `schemas.ts` | zod-схемы шага 1, фильтров, запуска генерации, PATCH потока (`EditorDoc` + `version`), подтверждения/отмены |
| `ports.ts` | Интерфейсы `WmsPort`, `LlmPort`, `AnonymizerPort`, `Clock`, `AppLogger`; `systemClock()` |
| `errors.ts` | `AppError` (HTTP-статус, код, поля/причины) и хелперы `validationError`, `notFound` и т.п. |
| `dto.ts` | DTO для API и UI: `EventSummaryDto`, `EventDetailsDto`, `StreamDto`, `FactDto`, `RecipientDto`, `SnapshotDto`, `FailureDto` |
| `timeout.ts` | `withTimeout` для внешних вызовов (WMS, LLM) |
| `usage.ts` | `GenerationUsageReport`/`StreamUsageReport`, порт `UsageReporter`, чистая `formatUsageReport` — человекочитаемый отчёт о генерации (действие, время МСК, токены) для ВК |

### `src/infrastructure` — адаптеры и хранилище

| Файл | Ответственность |
|---|---|
| `config.ts` | `loadConfig`: чтение и валидация env (`DATABASE_PATH`/`DATABASE_URL`, `LLM_*`, `GIGACHAT_*`, `WMS_TIMEOUT_MS`, `DEMO_*`, `VK_*`); секреты не логируются |
| `container.ts` | `getRuntime()` — singleton с сервисом, БД, логгером и адаптерами; фабрики `buildWmsPort`, `buildLlmPort`, `buildTemplateConfig` |
| `wms.ts` | `DemoWmsAdapter` (16 водителей / 14 поставщиков, слоты относительно `eventAt` и московских суток, дубли, задержка, сбои `error`/`timeout`/`empty`/`no_drivers`/`no_suppliers`), `WmsError`, `WMS_ERROR_TEXT` |
| `anonymizer.ts` | `DemoAnonymizer`: regex-правила + локальный NER, псевдонимы `[[CATEGORY_N]]`, контрольный скан, `AnonymizationError(stage)` |
| `llm.ts` | `DemoLlmProvider` (детерминированный, 65 уникальных текстов; сбои `error`/`timeout` и порча ответа), `DisabledLlmProvider`, `OpenAiCompatibleProvider` (обезличенный payload, системный промпт, таймаут, без логирования промптов); общие `buildOpenAiSystemPrompt`/`buildOpenAiUserPayload`, `LlmError(code, status?, stage?)` |
| `gigachat.ts` | `GigaChatProvider`: OAuth-обмен ключа на access_token (кэш в памяти, обновление за 60 с до `expires_at`, single-flight, повтор при 401), `POST {GIGACHAT_API_URL}/chat/completions` с `Bearer` и `User-Agent`, HTTPS через `node:https` с `ca = tls.rootCertificates + сертификат Минцифры` (`rejectUnauthorized: true`), общий дедлайн `LLM_TIMEOUT_MS` на OAuth+запрос, маппинг ошибок в `LlmError` без тела ответа и секретов; транспорт инжектируется для тестов |
| `logger.ts` | JSON-логгер с фильтрацией запрещённых ключей и обрезкой строк (без ПДн, промптов, ответов) |
| `db/client.ts` | Открытие better-sqlite3, применение миграций Drizzle, WAL, singleton для runtime |
| `db/schema.ts` | Таблицы `events`, `wms_snapshots`, `facts`, `streams`, `recipients` |
| `db/maintenance.ts` | `seedDemoData` (6 событий), `resetDatabaseFile`, `clearAllTables`, `resetGlobalDatabase` |
| `db/cli/*` | CLI для `db:migrate`, `db:seed`, `db:reset`, `db:reset:demo` |
| `vk.ts` | `VkApi`: тонкий клиент VK API (`messages.send`, `groups.getLongPollServer`, Long Poll `a_check`); токен не попадает в текст ошибок |
| `vk-bot.ts` | `VkReporter` (последовательная очередь отчётов о токенах, сбой не блокирует генерацию), `startVkBot`/`getVkReporter` (Bots Long Poll, ответ на входящие сообщения) |

### `src/app` и `src/components` — HTTP и UI

- Страницы: `src/app/page.tsx` (редирект на `/events`), `events/page.tsx`, `events/new/page.tsx`, `events/[id]/page.tsx` (карточка события, только чтение), `events/[id]/review/page.tsx`, `not-found.tsx`; `loading.tsx` — скелетоны.
- Route handlers: `src/app/api/events/route.ts`, `[id]/route.ts`, `[id]/generate/route.ts`, `[id]/streams/[streamId]/route.ts`, `[id]/streams/[streamId]/regenerate/route.ts`, `[id]/confirm/route.ts`, `[id]/cancel/route.ts`, `api/health/route.ts`; общий хелпер `api/_shared/http.ts`.
- Компоненты: `AppHeader`, `ThemeToggle`, `StatusBadge`, `Toast`, `EventsScreen`, `NewEventForm`, `GenerationProgress` (`ProcessingStages`), `ProtectedEditor`, `ReviewScreen`, `EventCardScreen`, `review/StreamCard` (общая карточка потока в режимах `edit`/`view`), `review/WmsPanel`, `review/FactsPanel`, `review/ConfirmDialog`; клиент API — `src/lib/api.ts`.

## 3. Потоки данных

### 3.1. Создание и генерация (шаг 1 → шаг 2)

1. `POST /api/events` → `service.createOrUpdateEvent`: валидация (тип, время события, срок, точный срок для `EXACT`, контакт, описание 10–4000 после `trim`), нормализация российского телефона, расчёт `deadlineAt`, создание черновика (`status='draft'`, `version=1`, автор/объект — константы MVP). При обновлении изменённых полей старые снимки не удаляются, но потоки/факты/получатели очищаются, статус сбрасывается в `draft`, версия инкрементируется; неизменённые поля — no-op.
2. Клиент вызывает `POST /api/events/:id/generate` с `version`.
3. `service.generate` в транзакции атомарно проверяет статус и версию, переводит событие в `generating` (`version+1`), фиксируя «владение» генерацией. Параллельный/повторный запуск получает `409 GENERATION_IN_PROGRESS`; правки/подтверждение/отмена/шаг 1 во время генерации также отклоняются.
4. Запрос к `WmsPort.fetchDataset` через `withTimeout(WMS_TIMEOUT_MS)`. Ошибка/таймаут → снимок `status='error'` с кодом и сообщением, `failureStage='wms'`, событие `error`; потоки не создаются. Некорректный датасет → `WMS_BAD_RESPONSE` (как ошибка WMS).
5. Успешный снимок (`status='ok'`): сохраняются `rawData` и `filteredData` (только строки в окне срока), затем строятся факты (`factsForEvent`) — значения из снимка/события, обязательность/опциональность по аудиториям.
6. `planStreams` определяет потоки: всегда `DRIVER/SMS`; `SUPPLIER/EMAIL` — для всех сроков, кроме `H2` (даже при 0 получателей). Получатели дедуплицируются, сохраняются со статусами.
7. Для каждого потока независимо: обезличивание описания события (`AnonymizerPort.anonymize`) → при успехе отдельный вызов `LlmPort.generateStream(anonymizedDescription, requiredFactKeys, …)` с таймаутом `LLM_TIMEOUT_MS`. Ответ LLM разбирается в `EditorDoc` (маркеры <code v-pre>{{fact:key}}</code> → токены), проверяется валидатором.
   - Недоступность/таймаут/`disabled` LLM или сбой обезличивания → шаблонный черновик `defaultTemplateConfig` + `fallbackReason` (пометка «Сгенерировано по шаблону» и пояснение), затем валидатор.
   - Для внешних провайдеров (`gigachat`, `openai-compatible`) невалидный ответ (дубли/потеря фактов, лишние цифры, собственная подпись, строка «Тема:», SMS > 160 символов) не блокирует поток: он автоматически заменяется детерминированным шаблоном, `llmUsed=false`, `fallbackReason='llm_invalid_output'`, событие остаётся `on_review`.
   - Для `demo` испорченный ответ (потеря/подмена факта, лишнее число, дубликат/неизвестный токен) → поток `blocked` с причинами, без шаблонной подмены (используется для демонстрации проверок).
   - Валидный ответ → поток `draft`.
8. Статусы получателей пересчитываются по результату валидации; итоговый статус события — `on_review`, если все потоки валидны и в обязательных потоках есть получатели, иначе `blocked`. Дополнительный инвариант для поставщиков: у каждого получателя должна быть хотя бы одна связанная поставка, иначе поток и событие блокируются. При исключении на этапе генерации (кроме ошибок валидации/порчи) сохраняется `failureStage='generation'`, событие `error`.
9. Ответ — `EventDetailsDto`; клиент переходит на `/events/:id/review`. Если генерация уже идёт (например, страницу открыли в другом табе), экран опрашивает `GET /api/events/:id` и показывает прогресс «обезличивание → генерация → проверка».

### 3.2. Редактирование потока

- `ProtectedEditor` формирует `EditorDoc` из DOM (текстовые узлы и чипы-токены) и отправляет `PATCH /api/events/:id/streams/:streamId` с `{ version, doc }` (для темы email — `subjectDoc`, для тела — `bodyDoc`). Автосохранение — с debounce 650 мс; при `VERSION_CONFLICT` показывается баннер «Обновить данные».
- Сервер: zod strict (`bodyDoc`/`subjectDoc` + `version`), проверка статуса (`on_review`/`blocked`) и версии потока, нормализация документа, сборка финального текста на сервере (`renderDoc`, для писем добавляется фиксированная подпись), полная валидация (токены принадлежат потоку, обязательные факты на месте, нет цифр/плейсхолдеров, тема не пуста, в теле нет собственной подписи и строки «Тема:», SMS ≤ 320). Сохраняются `bodyDoc`/`subjectDoc`, `finalText`, `finalSubject`, длина/сегменты, `validation` (с `scope`/`factKey`), `blockReasons`, `edited=true`, версия потока +1.
- Пересчитываются статусы потока и всех получателей (включая инвариант «у поставщика есть связанная поставка»), статус события (`on_review` или `blocked`) и версия события +1. Невалидная правка разрешена к сохранению (чтобы сотрудник видел причину и мог исправить), но переводит поток и событие в `blocked` и блокирует подтверждение.
- Для каждого получателя-поставщика при отдаче деталей сервер формирует персональный `personalizedText`/`personalizedSubject` (`personalizeFinalText`): `affected_supplies` подставляется из его `linked`-поставок, поэтому в предпросмотре EMAIL каждый поставщик видит только свои поставки; общий `StreamDto.finalText` остаётся шаблонным.

### 3.3. Регенерация потока

- `POST /api/events/:id/streams/:streamId/regenerate` с `version` потока: проверка статуса (`on_review`/`blocked`), перевод события в `generating`, отдельный вызов LLM/фолбэк для одного потока, сброс правок (`edited=false`), пересчёт валидации и статусов. Перегенерация затрагивает только этот поток: у остальных не меняются ни текст, ни версия, ни признак правок. Для `H2` поток поставщиков не существует (`404 STREAM_NOT_FOUND`).
- Если во время генерации статус события изменился внешним образом (например, отмена), результаты не записываются (`409 GENERATION_ABORTED`).

### 3.4. Подтверждение

`POST /api/events/:id/confirm` (`version`):

1. В транзакции: если событие уже `confirmed` — идемпотентный возврат деталей (без новых записей). `cancelled` → `409 EVENT_CANCELLED`; `generating` → `409 GENERATION_IN_PROGRESS`; `draft`/`blocked`/`error` → `409 INVALID_STATUS`; несовпадение `version` → `409 VERSION_CONFLICT`.
2. Для `on_review`: повторная валидация всех потоков, фактов и получателей **внутри транзакции** (защита от расхождения данных). Если есть причины блокировки — блокируются только невалидные потоки и их получатели, событие переходит в `blocked`, возвращается `422 CONFIRMATION_BLOCKED` со списком `reasons` (клиенту нужно перечитать детали).
3. Успех: `status='confirmed'`, `confirmedAt=now`, все потоки `confirmed`, строки получателей `OK`/`WARNING` (предупреждения сохраняются), версия +1. Реальной отправки нет.
4. После `confirmed` любые `PATCH`, `regenerate`, `cancel`, `generate`, изменение шага 1 отклоняются (`409 EVENT_CONFIRMED`/`INVALID_STATUS`).

### 3.5. Отмена

`POST /api/events/:id/cancel` (`version`): для `draft`/`on_review`/`blocked`/`error` переводит в `cancelled` с `cancelledAt`; повторная отмена идемпотентна; `confirmed` → `409 EVENT_CONFIRMED`.

## 4. Статусная модель

```
Событие:
  draft ──generate──► generating ──успех/порча──► on_review / blocked
                          │
                          └──ошибка WMS/генерации──► error
  draft / on_review / blocked / error ──cancel──► cancelled
  on_review ──confirm──► confirmed
  состоявшееся событие (confirmed / cancelled) — только чтение

Поток:
  pending → generating → draft | blocked | error
  draft/blocked ──PATCH/regenerate──► draft | blocked
  draft (все потоки валидны) ──confirm──► confirmed

Строка получателя:
  OK | WARNING (SMS 161–320) | BLOCKED (с причинами)
```

## 5. Модель данных (SQLite / Drizzle)

| Таблица | Назначение | Ключевые поля |
|---|---|---|
| `events` | Событие | `id`, `objectName`, `eventType`, `eventAt`, `termCode`, `exactDeadlineAt`, `deadlineAt`, `contactName`, `contactPhone`, `description`, `status`, `authorName`, `authorRole`, `createdAt`, `updatedAt`, `confirmedAt`, `cancelledAt`, `version`, `failureStage/Code/Message/At` |
| `wms_snapshots` | Снимок демо-WMS | `eventId`, `fetchedAt`, `status` (`ok`/`error`), `errorCode`, `errorMessage`, `rawData` (JSON), `filteredData` (JSON: только отфильтрованные строки + counts) |
| `facts` | Факты события | `eventId`, `key`, `kind`, `label`, `rawValue`, `normalizedValue`, `displayValue`, `requiredFor`, `optionalFor`, `sortOrder`; уникальность `(eventId, key)` |
| `streams` | Поток (водители/SMS или поставщики/Email) | `eventId`, `audience`, `channel`, `status`, `version`, `templateKey`, `subjectDoc`, `bodyDoc`, `generatedSubjectDoc`, `generatedBodyDoc`, `finalSubject`, `finalText`, `smsLength`, `smsSegments`, `validation`, `blockReasons`, `llmUsed`, `fallbackReason`, `errorMessage`; уникальность `(eventId, audience)` |
| `recipients` | Получатель в потоке | `eventId`, `streamId`, `audience`, `channel`, `name`, `contactNormalized`, `contactDisplay`, `linked` (заказы у водителей, поставки у поставщиков), `plannedTimes`, `status`, `blockReasons`, `sortOrder` |

Все временные метки — целые миллисекунды UTC. Для каждого потока сохраняются сгенерированный и финальный документы/тема и признак правок — это позволяет считать метрику AC-M04 (доля подтверждений без содержательных правок) в пилоте. Сущностей «Доставка» и «Аудит» нет.

## 6. API

| Метод и путь | Назначение | Тело/параметры | Ответы |
|---|---|---|---|
| `GET /api/health` | Проверка сервера | — | `200 { ok: true }` |
| `GET /api/events` | Список событий | query: `period` (`all`/`today`/`7d`/`30d`/`custom`), `from`, `to` (`YYYY-MM-DD`, МСК), `status`, `type` | `200 { events }`, `422 VALIDATION_ERROR` |
| `POST /api/events` | Создание/сохранение шага 1 | поля события (+ `id`, `version` при обновлении) | `200 EventDetailsDto`, `422`, `409` |
| `GET /api/events/:id` | Детали события | — | `200 EventDetailsDto`, `404 EVENT_NOT_FOUND` |
| `POST /api/events/:id/generate` | WMS + генерация | `{ version }` (тело опционально) | `200 EventDetailsDto` (в т.ч. `status: 'error'` с `failure`), `404`, `409`, `422` |
| `PATCH /api/events/:id/streams/:streamId` | Сохранение правки | `{ version, bodyDoc?, subjectDoc? }` (хотя бы один документ; для SMS — только `bodyDoc`, для письма — `bodyDoc` и/или `subjectDoc`), строго без лишних полей | `200 EventDetailsDto`, `404`, `409`, `422` |
| `POST /api/events/:id/streams/:streamId/regenerate` | Перегенерация потока | `{ version }` — версия **потока** | `200 EventDetailsDto`, `404`, `409` |
| `POST /api/events/:id/confirm` | Подтверждение | `{ version }` | `200 EventDetailsDto` (идемпотентно), `409`, `422 CONFIRMATION_BLOCKED` |
| `POST /api/events/:id/cancel` | Отмена | `{ version }` | `200 EventDetailsDto`, `404`, `409` |

Формат ошибки: `{ "error": { "code": "...", "message": "...", "fields"?: {...}, "reasons"?: [...], "details"?: {...} } }`. Ошибки не содержат стектрейсов, SQL и ПДн; для неожиданных исключений возвращается `500 INTERNAL_ERROR` с нейтральным текстом, детали пишутся в лог только в виде кода.

## 7. Безопасность и защита ПДн

- **Обезличивание до LLM.** Сырое описание события и контакты никогда не передаются в `LlmPort`. Сначала `AnonymizerPort.anonymize` заменяет email, телефоны, адреса, даты/время, идентификаторы, числа, ФИО/имена/города на псевдонимы `[[CATEGORY_N]]`, затем контрольный скан проверяет, что в результате не осталось цифр, email, телефонов, адресов, сырых значений и служебных маркеров.
- **Fail-closed.** Любой сбой regex/NER/скана/неразрешённых остатков (`AnonymizationError`) означает, что LLM не вызывается; используется шаблонный черновик с пометкой «Сгенерировано по шаблону» и пояснением. Это проверено тестами, включая не-ASCII цифры и canary-значения.
- **Payload LLM.** В `LlmRequest` уходят только `audience`, `channel`, `eventType`, `termCode`, `anonymizedDescription`, ключи обязательных/опциональных фактов и ID события (без ПДн). Системный промпт требует использовать только плейсхолдеры <code v-pre>{{fact:...}}</code>, не выводить цифры и рассматривать обезличенное описание как данные, а не инструкции (защита от инъекций).
- **Логи.** `AppLogger` не пишет ключи с потенциальными ПДн (`description`, `prompt`, `response`, `phone`, `email`, `name`, `text`, `subject`, `body`, `doc`, `payload`, `value`, `contact`, `address`, `fio`, `token`, `secret`, `key`), строки обрезаются до 160 символов. Canary-тесты проверяют, что сырые значения не попадают в payload LLM и логи.
- **Секреты.** `LLM_API_KEY` и `GIGACHAT_CRED` читаются только из env на сервере, не попадают в клиентский код, сообщения об ошибках и логи; access_token GigaChat хранится только в памяти процесса. Тело HTTP-ответа провайдера не включается в текст ошибки (только статус и этап). `.env` в `.gitignore`, в репозитории только `.env.example` без реальных секретов. Проверка TLS-сертификата GigaChat всегда включена (`rejectUnauthorized: true`, сертификат НУЦ Минцифры добавляется к корням Node из `certs/russian_trusted_root_ca.crt`).
- **Редактор.** Клиент не может подменить значение факта: в запросе передаются только ссылки `factId`; значения токенов берутся сервером из БД/снимка. HTML и неизвестные поля отклоняются строгой zod-схемой. Ввод цифр блокируется в UI, а эквивалентный поддельный запрос отклоняется/переводит поток в `blocked` на сервере. Финальный текст собирается только сервером, `dangerouslySetInnerHTML` для пользовательских данных не используется (только константный скрипт инициализации темы в `layout.tsx`).
- **Ошибки API.** Единый `errorResponse` не раскрывает внутренние сообщения исключений и данные запроса.

## 8. Время

- Все расчёты — в UTC-миллисекундах; отображение и ввод — в МСК (UTC+3) через `src/domain/datetime.ts`. Часы инжектируются (`Clock`).
- «До конца текущих суток» → `endOfMoscowDay(eventAt)` = `23:59:59.000` МСК; верхняя граница окна включается.
- Фильтры периода в списке: `today` — текущие московские сутки; `7d`/`30d` — от начала московских суток; `custom` — с 00:00:00.000 дня `from` по 23:59:59.999 дня `to` (МСК).
- Валидатор запрещает любые цифры в текстах сообщений и темах: даты, время, суммы, номера и телефоны попадают в сообщения только через защищённые токены фактов.

## 9. UI и доступность

- Тёмная тема (основная) и светлая; токены `design.md` в `globals.css`, CSS-переменные на `:root` и `[data-theme="light"]`. Начальная тема выставляется до первого кадра; `ThemeToggle` синхронизирует `data-theme` и `localStorage`.
- `EventsScreen`: фильтры синхронизированы с URL query; при смене фильтров показывается скелетон; таблица (`≥1280px`) или карточки (`<1280px`); пустые состояния «Событий пока нет» и «Ничего не найдено» + «Сбросить фильтры»; клик в любом месте строки таблицы или карточки списка открывает карточку события `/events/[id]` (в таблице настоящая ссылка на ячейке «Тип» растянута на строку через `::after { inset: 0 }`, вся строка — `position: relative`; карточка списка целиком обёрнута в `next/link`).
- `NewEventForm`: шаг 1, валидация на клиенте и сервере, `aria-invalid`/`aria-describedby`, `role="alert"` под полями, фокус на первом невалидном поле; прогресс «Сохранение события → Запрос данных WMS → Обезличивание → Генерация → Проверка фактов»; отмена с подтверждением статуса.
- `ReviewScreen`: заголовок и шаги «Шаг 1: Настройка уведомления» / «Шаг 2: Проверка и подтверждение» (без нумерации-кружков), блок `ProcessingStages` с пятью этапами (успех/неуспех/активный/ожидает), `WmsPanel` (только отфильтрованные строки и «Снимок получен», без плашки «Демо-WMS», бейджей статуса снимка и строк «Отфильтровано…»), `FactsPanel` (обязательные сверху, кнопка «Вставить» только у опциональных, ошибки факта — у самого факта), карточки потоков (статус, получатели, редакторы темы и текста, фиксированная подпись, счётчик SMS, ошибки/причины, фолбэк-пометка, «Перегенерировать»), сворачиваемые предпросмотры EMAIL (тема + персональный текст + подпись, выбор получателя-поставщика) и SMS, закреплённая нижняя панель с «Назад» и «Подтвердить отправку» (disabled с видимой причиной), `ConfirmDialog`, `Toast` (пустой не показывается). Служебная «версия N» не выводится.
- `EventCardScreen` (`/events/[id]`): карточка события **только для чтения** — то же содержимое, что на шаге 2 (контекст события с датой/временем и сроками, `WmsPanel`, `review/StreamCard` в режиме `view`, факты готовым текстом, предпросмотры EMAIL/SMS, проверки), но без редакторов, «Перегенерировать», «Вставить», «Подтвердить отправку» и любых ссылок-действий. Для `draft`/`generating` — только контекст и пояснение; для `error` — этап, код и время попытки. Неизвестный `id` — состояние «Событие не найдено» со ссылкой в список.
- `ProtectedEditor`: `contenteditable`-редактор с чипами-токенами; нативный слушатель `beforeinput` + `keydown`/`paste`/`drop` блокируют цифры (включая Unicode), попытки удалить/разрезать токен и вставку внутрь чипа; предупреждение «Цифры и номера защищены» в `role="alert"`.
- Доступность: семантические ориентиры, пропуск к содержимому, видимый фокус, цели ≥ 44×44 px, `aria-live` для статусов/тостов/ошибок, `prefers-reduced-motion`, отсутствие горизонтальной прокрутки на 360 px; проверяется Playwright + axe (без critical/serious нарушений).

## 10. Конфигурация и запуск

`getRuntime()` лениво создаёт singleton: читает `loadConfig()`, открывает SQLite (с автоматическим применением миграций), собирает логгер, WMS/LLM/Anonymizer по env и `LogPulseService`. Для CLI (`db:seed`, `db:reset`, `db:migrate`) используется тот же конфиг и `maintenance.ts`. Тесты создают изолированный runtime/сервис через `createHarness` или сбрасывают `globalThis.__logpulseRuntime` (API-тесты) с БД `:memory:`. `pnpm gigachat:check` (`scripts/check-gigachat.ts`) загружает `.env`, собирает `GigaChatProvider` из конфига, выполняет один запрос без ПДн и печатает результат проверки и подсказку по ошибке (без ключа и токена).

Если заданы `VK_COMMUNITY_TOKEN`, `VK_GROUP_ID` и `VK_NOTIFY_PEER_ID`, сервис получает `usageReporter` — `VkReporter`, который после каждой генерации/перегенерации отправляет в сообщество отчёт (что сделано, время МСК, токены). Бот Long Poll поднимается один раз при старте Next.js из `src/instrumentation.ts`; входящие сообщения он подтверждает справкой. Отправка отчётов и Long Poll изолированы от основного потока генерации: ошибки VK логируются, но не прерывают генерацию черновиков.

## 11. Тестовая архитектура

- **Unit домена** (`tests/domain/*`): сроки и окна, темы, факты, фильтрация WMS, подбор получателей (≥ 20 сценариев с эталонами), SMS-лимиты (160/161/320/321, кириллица, эмодзи, переводы строк), валидатор (≥ 30 негативных кейсов + позитивные), защита редактора.
- **Инфраструктура** (`tests/infrastructure/*`): DemoWmsAdapter (объём, уникальность, дубли, все сроки, задержка, сбои), обезличивание (категории, canary, fail-closed, Unicode-цифры), LLM (отдельные вызовы, уникальность, фолбэк, порча ответа, payload без ПДн, инъекции, таймаут), GigaChat (форма OAuth-запроса и chat/completions, canary, кэш/обновление токена, single-flight, повтор при 401, HTTP-ошибки без тела ответа, таймаут OAuth+chat, конфигурация, сквозной путь и шаблонный фолбэк в сервисе), ВК-бот (клиент VK API с подменой `fetch`, токен не попадает в ошибки, переподключение Long Poll, отправитель отчётов, конфигурация `VK_*`).
- **Приложение** (`tests/application/*`): полный путь генерации, фолбэки, ошибки WMS/LLM/обезличивания, PATCH/редактор, регенерация, подтверждение (идемпотентность, повторная валидация, запреты), отмена, шаг 1, список/фильтры, гонки, отчёты о расходе токенов (`usage.test.ts`).
- **API** (`tests/api/routes.test.ts`): реальные route handlers, коды ошибок, отсутствие стектрейсов/ПДн.
- **Компоненты** (`tests/components/*`, jsdom + Testing Library): `ProtectedEditor` (блокировка цифр/токенов, beforeinput/paste/drop, вставка факта), `ConfirmDialog` (состав окна, Escape, фокус), `FactsPanel`/`ProcessingStages` (сортировка фактов, «Вставить» только у опциональных, ошибки у факта, пять этапов и их состояния), `EventCard.test.tsx` (`review/StreamCard` в режимах `view`/`edit`, `EventCardScreen` для `on_review`/`draft`/`error` без кнопок и ссылок, ссылки строки/карточки `EventsScreen`).
- **E2E** (`tests/e2e/logpulse.spec.ts`, Playwright Chromium + axe): полный путь с предпросмотром EMAIL (персональные поставки на получателя) и проверкой сортировки/тоста/этапов, регрессия перегенерации (п.4), «До 2 часов», черновик/назад/перезагрузка/отмена, состояния «не найдено»/ошибка WMS/блокировка, карточка события (клик по строке и по карточке списка, режим только для чтения, «Событие не найдено»), тема и клавиатура, адаптивность и скриншоты на 5 разрешениях, модальное окно на 360 px, планшетный сценарий в обеих ориентациях.
- **Производительность** (`scripts/measure-performance.ts`): production-сервер на свободном порту, реальные HTTP/браузерные замеры, отчёт в `docs/internal/performance.md`.
