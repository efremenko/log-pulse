import { mkdirSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

mkdirSync('test-results/screenshots', { recursive: true });

interface ApiEventSummary {
  id: string;
  status: string;
  eventType: string;
  description: string;
}

const FULL_PATH_DESCRIPTION = 'E2E полный путь: аварийная остановка конвейера на приёмке.';
const DRAFT_DESCRIPTION = 'E2E черновик для проверки возврата, перезагрузки и отмены.';

async function listEvents(request: APIRequestContext, query = ''): Promise<ApiEventSummary[]> {
  const res = await request.get(`/api/events${query}`);
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { events: ApiEventSummary[] };
  return body.events;
}

async function findEvent(request: APIRequestContext, status: string, text: string): Promise<ApiEventSummary> {
  const events = await listEvents(request, `?status=${status}`);
  const found = events.find((event) => event.description.includes(text));
  expect(found, `событие со статусом ${status} и текстом «${text}»`).toBeTruthy();
  return found!;
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      docScroll: doc.scrollWidth,
      bodyScroll: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      clientWidth: doc.clientWidth,
    };
  });
  expect(
    metrics.docScroll,
    `${label}: documentElement.scrollWidth=${metrics.docScroll}, innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(
    metrics.bodyScroll,
    `${label}: body.scrollWidth=${metrics.bodyScroll}, innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function checkAxe(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => violation.impact === 'critical' || violation.impact === 'serious');
  const summary = blocking.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.slice(0, 4).map((node) => ({ target: node.target, summary: node.failureSummary })),
  }));
  expect(blocking, `${label}: axe critical/serious:\n${JSON.stringify(summary, null, 2)}`).toEqual([]);
}

async function placeCaretAtEnd(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    const node = element as HTMLElement;
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  });
}

async function fillStepOne(
  page: Page,
  values: { eventType: string; termCode: string; description: string; eventDate?: string; eventTime?: string },
): Promise<void> {
  await page.locator('#event-type').selectOption(values.eventType);
  await page.locator('#term-code').selectOption(values.termCode);
  if (values.eventDate) await page.locator('#event-date').fill(values.eventDate);
  if (values.eventTime) await page.locator('#event-time').fill(values.eventTime);
  await page.locator('#description').fill(values.description);
}

test.describe('LogPulse E2E', () => {
  test('список событий: шапка, таблица, фильтры, пустой результат и сброс (1920×1080)', async ({ page }) => {
    await page.goto('/events');

    // Шапка: логотип, объект, пользователь, переключатель темы. Без аватара/меню профиля/плашки демо-режима.
    const header = page.locator('.app-header');
    await expect(header.getByText('LogPulse')).toBeVisible();
    await expect(header.getByText('Южные ворота')).toBeVisible();
    await expect(header.getByText('Иванов И.И.')).toBeVisible();
    await expect(header.getByText('Менеджер смены')).toBeVisible();
    await expect(header.getByRole('button', { name: /Переключить на (светлую|тёмную) тему/ })).toBeVisible();
    await expect(page.getByText('Демо-режим')).toHaveCount(0);

    await expect(page.getByRole('heading', { level: 1, name: 'События' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Создать оповещение' })).toBeVisible();

    const table = page.locator('.events-table');
    await expect(table).toBeVisible();
    await expect(table.locator('thead th')).toHaveText([
      'Дата и время (МСК)',
      'Объект',
      'Тип',
      'Описание',
      'Статус',
      'Получатели',
      'Автор',
    ]);
    await expect(table.locator('thead')).not.toContainText('Открыть');
    const rows = table.locator('tbody tr');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(6);
    // Формат даты и времени — DD.MM.YYYY HH:MM (МСК).
    await expect(rows.first().locator('td').first()).toHaveText(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
    // Сортировка по «Дата и время (МСК)» по убыванию.
    const dateCells = await rows.locator('td:first-child').allInnerTexts();
    const toStamp = (value: string): number => {
      const m = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/.exec(value.trim());
      expect(m, `дата в формате ДД.ММ.ГГГГ ЧЧ:ММ: «${value}»`).not.toBeNull();
      return Date.UTC(Number(m![3]), Number(m![2]) - 1, Number(m![1]), Number(m![4]), Number(m![5]));
    };
    const stamps = dateCells.map(toStamp);
    expect(stamps.length).toBeGreaterThanOrEqual(6);
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
    // Пустой тост скрыт (display: none), а не растянут flex-стилями.
    await expect(page.locator('.toast')).toBeHidden();
    expect(await page.locator('.toast').evaluate((el) => getComputedStyle(el).display)).toBe('none');
    // Сводка получателей и подписи статусов.
    await expect(table).toContainText('Подтверждено');
    await expect(table).toContainText('Отменено');
    await expect(table).toContainText('Заблокировано');
    await expect(table).toContainText('Ошибка');
    await expect(table).toContainText('Черновик');
    await expect(table).toContainText('На проверке');
    await expect(table).toContainText('Водители:');
    // Строка подтверждённого события содержит автора.
    await expect(table.locator('tbody tr').filter({ hasText: 'Подтверждено' })).toContainText('Иванов И.И.');

    // Фильтр по статусу «Отменено».
    await page.locator('#filter-status').selectOption('cancelled');
    await page.waitForURL(/status=cancelled/);
    await expect(page.locator('tbody tr').first()).toBeVisible();
    const cancelledRows = page.locator('tbody tr');
    const cancelledCount = await cancelledRows.count();
    expect(cancelledCount).toBeGreaterThan(0);
    for (let i = 0; i < cancelledCount; i += 1) {
      await expect(cancelledRows.nth(i)).toContainText('Отменено');
    }
    await expect(page.locator('.events-cards')).toBeHidden();

    // Комбинация фильтров без результатов → «Ничего не найдено» и «Сбросить фильтры».
    await page.locator('#filter-status').selectOption('confirmed');
    await page.waitForURL(/status=confirmed/);
    await page.locator('#filter-type').selectOption('IT_OUTAGE');
    await page.waitForURL(/type=IT_OUTAGE/);
    await expect(page.getByText('Ничего не найдено')).toBeVisible();
    await expect(page.locator('.empty-state')).toContainText('По выбранным фильтрам событий нет');
    await page.locator('.empty-state').getByRole('button', { name: 'Сбросить фильтры' }).click();
    await page.waitForURL(/\/events$/);
    await expect(table.locator('tbody tr').first()).toBeVisible();
    await expect(page.locator('#filter-status')).toHaveValue('all');
    await expect(page.locator('#filter-type')).toHaveValue('all');

    // Период «Сегодня» и произвольный период доступны в фильтре.
    await page.locator('#filter-period').selectOption('today');
    await page.waitForURL(/period=today/);
    await expect(table.locator('tbody tr').first()).toBeVisible();
    await page.locator('#filter-period').selectOption('custom');
    await page.waitForURL(/period=custom/);
    await expect(page.locator('#filter-from')).toBeVisible();
    await expect(page.locator('#filter-to')).toBeVisible();
    await page.locator('#filter-period').selectOption('all');
    await page.waitForURL(/\/events$/);

    await checkAxe(page, 'events-list-1920x1080');
  });

  test('карточка события: клик по строке и по карточке списка, режим только для чтения', async ({ page, request }) => {
    const onReview = await findEvent(request, 'on_review', 'Плановые режимные мероприятия');

    // Десктоп: клик в любом месте строки таблицы открывает карточку.
    await page.goto('/events');
    await page.locator('.events-table tbody tr').filter({ hasText: onReview.description }).click();
    await page.waitForURL(new RegExp(`/events/${onReview.id}$`));

    await expect(page.getByRole('heading', { level: 1, name: 'Карточка события' })).toBeVisible();
    const main = page.locator('#main-content');
    // Контекст события: дата/время и сроки на месте.
    await expect(main.getByText('Дата и время события', { exact: true })).toBeVisible();
    await expect(main.getByText('Срок устранения', { exact: true })).toBeVisible();
    await expect(main.getByText('Срок готовности', { exact: true })).toBeVisible();
    // Данные WMS и потоки показаны, как на шаге 2.
    await expect(main.getByRole('heading', { name: 'Данные WMS' })).toBeVisible();
    await expect(main.getByTestId('stream-DRIVER')).toBeVisible();
    await expect(main.getByTestId('stream-SUPPLIER')).toBeVisible();
    // Режим только для чтения: нет текстовых полей, кнопок действий и нижней панели подтверждения.
    await expect(main.getByRole('textbox')).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
    await expect(main.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Перегенерировать' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Подтвердить отправку' })).toHaveCount(0);
    await expect(page.locator('.review-bottom-bar')).toHaveCount(0);
    // Тексты выведены готовым текстом, предпросмотр EMAIL доступен.
    await expect(main.getByTestId('email-preview')).toBeVisible();
    await checkAxe(page, 'event-card-1920x1080');

    // Мобильный список: клик по карточке открывает карточку события.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/events');
    const cardLink = page.locator('.event-card-link').filter({ hasText: onReview.description });
    await cardLink.click();
    await page.waitForURL(new RegExp(`/events/${onReview.id}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Карточка события' })).toBeVisible();
    await assertNoHorizontalOverflow(page, 'event-card 360x800');
  });

  test('карточка события: неизвестный идентификатор показывает «Событие не найдено»', async ({ page }) => {
    await page.goto('/events/does-not-exist');
    await expect(page.getByRole('heading', { level: 1, name: 'Событие не найдено' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'К списку событий', exact: true })).toBeVisible();
  });

  test('полный путь: валидация шага 1 → генерация → редактор и факты → модальное окно → тост и редирект', async ({ page, request }) => {
    await page.goto('/events/new');

    await expect(page.getByRole('heading', { level: 1, name: 'Новое событие' })).toBeVisible();
    const stepper = page.getByRole('navigation', { name: 'Этапы мастера' });
    await expect(stepper).toContainText('Шаг 1: Настройка уведомления');
    await expect(stepper).toContainText('Шаг 2: Проверка и подтверждение');
    await expect(stepper.locator('.stepper__num')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Событие', exact: true })).toBeVisible();
    // Предзаполненные контакт и срок; пользователь и объект — константы MVP.
    await expect(page.locator('#term-code')).toHaveValue('H4');
    await expect(page.locator('#contact-name')).toHaveValue('Группа поддержки поставщиков');
    await expect(page.locator('#contact-phone')).toHaveValue('+7 123 123-45-67');

    // Пустая форма → ошибки под полями, aria-invalid, фокус на первом невалидном поле.
    await page.getByRole('button', { name: 'Получить данные и сгенерировать' }).click();
    await expect(page.locator('#event-type-error')).toHaveText('Выберите тип события');
    await expect(page.locator('#description-error')).toHaveText('Описание должно содержать не менее 10 символов');
    await expect(page.locator('#event-type')).toBeFocused();
    await expect(page.locator('#event-type')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#event-type')).toHaveAttribute('aria-describedby', 'event-type-error');
    await expect(page.locator('#description')).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/events\/new$/);

    // Заполняем и запускаем генерацию.
    await fillStepOne(page, {
      eventType: 'TECH_CRASH',
      termCode: 'H4',
      description: FULL_PATH_DESCRIPTION,
    });
    await page.getByRole('button', { name: 'Получить данные и сгенерировать' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]+\/review$/);
    const eventId = new URL(page.url()).pathname.split('/')[2]!;

    // Этапы шага 2 пройдены: все пять этапов отмечены зелёным (success).
    const stages = page.getByRole('list', { name: 'Прохождение этапов обработки' });
    await expect(stages.locator('.stage-item')).toHaveCount(5);
    for (const stage of await stages.locator('.stage-item').all()) {
      await expect(stage).toHaveAttribute('data-state', 'success');
    }
    await expect(stages).toContainText('Сохранение события');
    await expect(stages).toContainText('Запрос данных WMS');
    await expect(stages).toContainText('Обезличивание');
    await expect(stages).toContainText('Генерация');
    await expect(stages).toContainText('Проверка фактов');
    // «Версия N» в интерфейсе не выводится (поле остаётся только в API).
    await expect(page.getByText(/\bверсия\s+\d+/i)).toHaveCount(0);

    // Шаг 2: контекст, данные WMS, только отфильтрованные строки.
    await expect(page.getByRole('heading', { level: 1, name: 'Проверка и подтверждение' })).toBeVisible();
    // Плашка «Демо-WMS», статус снимка и строки «Отфильтровано…» из WMS-панели убраны.
    await expect(page.getByText('Снимок зафиксирован')).toHaveCount(0);
    await expect(page.getByText('Снимок не получен')).toHaveCount(0);
    await expect(page.getByText('Отфильтровано рейсов водителей: 7')).toHaveCount(0);
    await expect(page.getByText('Отфильтровано поставок: 5')).toHaveCount(0);
    const wms = page.locator('.wms-panel');
    await expect(wms.getByText('Демо-WMS', { exact: true })).toHaveCount(0);
    await expect(wms.getByRole('heading', { name: 'Данные WMS' })).toBeVisible();
    await expect(wms.getByText(/Снимок получен: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \(МСК\)/)).toBeVisible();
    const wmsTables = wms.locator('table');
    await expect(wmsTables).toHaveCount(2);
    await expect(wmsTables.nth(0).locator('tbody tr')).toHaveCount(7);
    await expect(wmsTables.nth(1).locator('tbody tr')).toHaveCount(5);
    // Таблица водителей: без колонки «Поставка», только заказ.
    await expect(wmsTables.nth(0).locator('thead th')).toHaveText(['Водитель', 'Телефон', 'План (МСК)', 'Заказ']);
    // В таблице WMS — только отфильтрованные строки: все плановые времена внутри окна [eventAt, eventAt+4ч].
    const wmsTimes = await wmsTables.nth(0).locator('tbody tr td:nth-child(3)').allInnerTexts();
    expect(wmsTimes).toHaveLength(7);
    for (const value of wmsTimes) expect(value).toMatch(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);

    const driver = page.getByTestId('stream-DRIVER');
    const supplier = page.getByTestId('stream-SUPPLIER');
    await expect(driver.getByRole('heading', { name: 'Водители — SMS' })).toBeVisible();
    await expect(supplier.getByRole('heading', { name: /Поставщики — Email/ })).toBeVisible();
    await expect(driver.locator('.recipient')).toHaveCount(7);
    await expect(supplier.locator('.recipient')).toHaveCount(5);
    await expect(driver.getByText('Проверка фактов пройдена')).toBeVisible();
    await expect(supplier.getByText('Проверка фактов пройдена')).toBeVisible();
    await expect(page.locator('.editor-toolbar').first()).toContainText('Цифры и номера защищены');
    // Тема письма для TECH_CRASH: «Перенос поставок на СЦ Южные Ворота {{дата}} — без штрафов».
    const subjectEditor = supplier.getByRole('textbox', { name: /Тема письма/ });
    await expect(subjectEditor).toContainText('Перенос поставок на СЦ Южные Ворота');
    await expect(subjectEditor).toContainText('без штрафов');
    await expect(subjectEditor.locator('.editor__token')).toHaveCount(1);
    // Подпись фиксированная.
    const fixedSignature = supplier
      .locator('.stream-section')
      .filter({ hasText: 'Подпись (фиксированная)' })
      .locator('.signature-preview');
    await expect(fixedSignature).toContainText('С уважением,');
    await expect(fixedSignature).toContainText('СЦ «Южные ворота»');
    // У каждого факта в текущих данных нет кнопки «Вставить»: все отображаемые факты обязательные.
    await expect(driver.getByRole('button', { name: /Вставить факт/ })).toHaveCount(0);
    await expect(supplier.getByRole('button', { name: /Вставить факт/ })).toHaveCount(0);

    // SMS для TECH_CRASH/H4 в демо-генерации укладывается в 160 символов → 1 сегмент, статус «ОК».
    const smsCounter = driver.getByTestId('sms-counter');
    await expect(smsCounter).toContainText(/Символов: 1\d\d/);
    await expect(smsCounter).toContainText('1 сегмент');
    await expect(smsCounter).not.toContainText('2 сегмента');
    await expect(driver.locator('.recipient').first()).toContainText('ОК');
    await expect(driver.locator('.recipient').first()).not.toContainText('Предупреждение');

    // Предпросмотр EMAIL: сворачиваемый блок, тема + тело + фиксированная подпись,
    // и каждый поставщик видит только свои затронутые поставки.
    const emailPreview = supplier.getByTestId('email-preview');
    await expect(emailPreview.locator('summary')).toHaveText('Предпросмотр итогового текста EMAIL');
    await expect(emailPreview.getByTestId('email-preview-body')).not.toBeVisible();
    await emailPreview.locator('summary').click();
    await expect(emailPreview.getByTestId('email-preview-subject')).toBeVisible();
    await expect(emailPreview.getByTestId('email-preview-subject')).toContainText('Тема:');
    await expect(emailPreview.getByTestId('email-preview-body')).toContainText('С уважением,');
    await expect(emailPreview.getByTestId('email-preview-body')).toContainText('СЦ «Южные ворота»');
    const generatedRes = await request.get(`/api/events/${eventId}`);
    const generatedBody = (await generatedRes.json()) as {
      streams: Array<{ id: string; audience: string; finalText: string }>;
      recipients: Array<{
        id: string;
        streamId: string;
        linked: Array<{ kind: string; number: string }>;
        personalizedText: string;
        personalizedSubject: string | null;
      }>;
      snapshot: { filtered: { suppliers: Array<{ supplyNumber: string }> } };
    };
    const supplierStreamId = generatedBody.streams.find((s) => s.audience === 'SUPPLIER')!.id;
    const supplierRecipients = generatedBody.recipients.filter((r) => r.streamId === supplierStreamId);
    expect(supplierRecipients.length).toBe(5);
    const allSupplies = generatedBody.snapshot.filtered.suppliers.map((s) => s.supplyNumber);
    const recipientSelect = emailPreview.locator('select');
    await expect(recipientSelect.locator('option')).toHaveCount(supplierRecipients.length);
    let previousPreviewBody = '';
    for (const recipient of supplierRecipients) {
      await recipientSelect.selectOption(recipient.id);
      const own = recipient.linked.filter((l) => l.kind === 'supply').map((l) => l.number);
      expect(own.length).toBeGreaterThan(0);
      const foreign = allSupplies.filter((n) => !own.includes(n));
      const previewBody = emailPreview.getByTestId('email-preview-body');
      await expect(previewBody).toContainText(own[0]!);
      await expect(emailPreview.getByTestId('email-preview-subject')).toContainText(
        recipient.personalizedSubject ?? '',
      );
      const bodyText = await previewBody.innerText();
      for (const number of own) expect(bodyText).toContain(number);
      for (const number of foreign) expect(bodyText).not.toContain(number);
      expect(bodyText).toContain('С уважением,');
      expect(bodyText).not.toEqual(previousPreviewBody);
      previousPreviewBody = bodyText;
    }
    // Общий (шаблонный) текст потока содержит все поставки, а персональный предпросмотр — только свои.
    expect(generatedBody.streams.find((s) => s.audience === 'SUPPLIER')!.finalText).toContain(allSupplies.join(', '));
    await emailPreview.locator('summary').click();
    await expect(emailPreview.getByTestId('email-preview-body')).not.toBeVisible();

    // Редактор SMS: ввод цифры блокируется, подсказка «Цифры и номера защищены».
    const smsEditor = driver.getByRole('textbox', { name: /Текст SMS/ });
    await placeCaretAtEnd(smsEditor);
    const smsBefore = await smsEditor.innerText();
    await page.keyboard.press('5');
    await page.keyboard.insertText('٥');
    await expect(driver.getByRole('alert')).toContainText('Цифры и номера защищены');
    expect(await smsEditor.innerText()).toBe(smsBefore);

    // Обычный текст вводится, автосохранение уходит на сервер.
    await page.keyboard.type(' Спасибо.');
    await expect(driver.getByText('Есть правки')).toBeVisible();
    await expect(driver.getByText('Сохранено', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(smsEditor).toContainText('Спасибо.');
    const afterEdit = await request.get(`/api/events/${eventId}`);
    const afterEditBody = (await afterEdit.json()) as { event: { status: string }; streams: Array<{ audience: string; edited: boolean; finalText: string }> };
    expect(afterEditBody.event.status).toBe('on_review');
    const driverDto = afterEditBody.streams.find((stream) => stream.audience === 'DRIVER')!;
    expect(driverDto.edited).toBe(true);
    expect(driverDto.finalText).toContain('Спасибо.');

    // Правка письма поставщикам: обычный текст сохраняется автосейвом.
    const supplierBody = supplier.getByRole('textbox', { name: /Текст письма/ });
    await supplierBody.click();
    await placeCaretAtEnd(supplierBody);
    const tokensBeforeEdit = await supplierBody.locator('.editor__token').count();
    expect(tokensBeforeEdit).toBeGreaterThan(0);
    await page.keyboard.type(' Партнёры, ожидайте информацию.');
    await expect(supplier.getByText('Есть правки')).toBeVisible();
    await expect(supplier.getByText('Сохранено', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(supplierBody).toContainText('Партнёры, ожидайте информацию.');

    // Перегенерация потока поставщиков: правки сбрасываются, тост показан, поток водителей не тронут.
    await supplier.getByRole('button', { name: 'Перегенерировать' }).click();
    await expect(page.locator('.toast')).toContainText('Черновик перегенерирован');
    await expect(supplier.getByText('Есть правки')).toHaveCount(0);
    await expect(supplierBody).not.toContainText('Партнёры, ожидайте информацию.');
    await expect(supplierBody.locator('.editor__token')).toHaveCount(tokensBeforeEdit);
    // Правка SMS водителей сохранилась при перегенерации только письма поставщиков.
    await expect(driver.getByText('Есть правки')).toBeVisible();
    await expect(smsEditor).toContainText('Спасибо.');

    // Нижняя панель: кнопка подтверждения доступна, есть пояснение.
    const confirmTrigger = page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' });
    await expect(confirmTrigger).toBeEnabled();
    await expect(page.locator('.review-bottom-bar__reason')).toContainText('можно подтвердить отправку');
    await confirmTrigger.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Подтвердить отправку?' })).toBeVisible();
    const dialogButtons = dialog.getByRole('button');
    await expect(dialogButtons).toHaveCount(2);
    await expect(dialogButtons.nth(0)).toHaveText('Отмена');
    await expect(dialogButtons.nth(1)).toHaveText(/Подтвердить отправку/);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    expect((await dialog.innerText()).replace(/\s+/g, ' ').trim()).toBe('Подтвердить отправку? Отмена Подтвердить отправку');
    await page.screenshot({ path: 'test-results/screenshots/modal-1920x1080.png' });

    // Фокус-трап: Tab не выводит фокус из диалога.
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const node = document.querySelector('[role="dialog"]');
        const active = document.activeElement;
        return Boolean(node && active && node.contains(active));
      });
      expect(inside, 'фокус остаётся внутри модального окна').toBe(true);
    }
    // Escape закрывает, фокус возвращается на инициатор.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(confirmTrigger).toBeFocused();
    // Повторное открытие с клавиатуры и подтверждение.
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Подтвердить отправку/ }).click();
    await expect(page.locator('.toast')).toContainText('Отправка подтверждена');
    await page.waitForURL(/\/events$/);
    await expect(page.locator('.toast')).toContainText('Отправка подтверждена');

    // Новое событие — в списке, статус «Подтверждено», реальной отправки нет.
    const row = page.locator('.events-table tbody tr').filter({ hasText: FULL_PATH_DESCRIPTION });
    await expect(row).toContainText('Подтверждено');
    const confirmedRes = await request.get(`/api/events/${eventId}`);
    const confirmedBody = (await confirmedRes.json()) as { event: { status: string }; streams: Array<{ status: string }> };
    expect(confirmedBody.event.status).toBe('confirmed');
    expect(confirmedBody.streams.every((stream) => stream.status === 'confirmed')).toBe(true);

    // После подтверждения экран только для чтения; правки/регенерация/подтверждение недоступны.
    await page.goto(`/events/${eventId}/review`);
    await expect(page.getByText('Событие подтверждено. Изменения, перегенерация и отмена недоступны.')).toBeVisible();
    await expect(page.locator('#confirm-reason')).toContainText('Событие уже подтверждено');
    await expect(page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' })).toBeDisabled();
    await expect(page.getByTestId('stream-DRIVER').getByRole('textbox', { name: /Текст SMS/ })).toHaveAttribute('contenteditable', 'false');
    await expect(page.getByTestId('stream-SUPPLIER').getByRole('textbox', { name: /Тема письма/ })).toHaveAttribute('contenteditable', 'false');
    await expect(page.getByRole('button', { name: 'Перегенерировать' })).toHaveCount(2);
    for (const button of await page.getByRole('button', { name: 'Перегенерировать' }).all()) {
      await expect(button).toBeDisabled();
    }
    await expect(page.getByRole('button', { name: /Вставить факт/ })).toHaveCount(0);
    // Правка SMS водителей сохранена в истории, но новых правок в потоке поставщиков нет.
    await expect(page.getByTestId('stream-DRIVER').getByText('Есть правки')).toBeVisible();
    await expect(page.getByTestId('stream-SUPPLIER').getByText('Есть правки')).toHaveCount(0);
  });

  test('баг п.4: «Перегенерировать» в потоке водителей обновляет только SMS водителей, не трогая письмо поставщиков', async ({ page, request }) => {
    const description = 'E2E регрессия перегенерации: приёмка остановлена из-за ИТ-сбоя.';
    await page.goto('/events/new');
    await fillStepOne(page, { eventType: 'IT_OUTAGE', termCode: 'H4', description });
    await page.getByRole('button', { name: 'Получить данные и сгенерировать' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]+\/review$/);
    const eventId = new URL(page.url()).pathname.split('/')[2]!;

    const driver = page.getByTestId('stream-DRIVER');
    const supplier = page.getByTestId('stream-SUPPLIER');
    const smsEditor = driver.getByRole('textbox', { name: /Текст SMS/ });
    const supplierBody = supplier.getByRole('textbox', { name: /Текст письма/ });
    const freshDriverSms = await smsEditor.innerText();
    expect(freshDriverSms).not.toContain('РЕГРЕССИЯ_ВОДИТЕЛЯ');

    // Правим оба потока, чтобы отличить перегенерацию от сохранения.
    await placeCaretAtEnd(smsEditor);
    await page.keyboard.type(' РЕГРЕССИЯ_ВОДИТЕЛЯ.');
    await expect(driver.getByText('Есть правки')).toBeVisible();
    await expect(driver.getByText('Сохранено', { exact: true })).toBeVisible({ timeout: 10_000 });

    await supplierBody.click();
    await placeCaretAtEnd(supplierBody);
    await page.keyboard.type(' РЕГРЕССИЯ_ПОСТАВЩИКА.');
    await expect(supplier.getByText('Есть правки')).toBeVisible();
    await expect(supplier.getByText('Сохранено', { exact: true })).toBeVisible({ timeout: 10_000 });

    // Перегенерируем поток водителей через интерфейс его карточки.
    await driver.getByRole('button', { name: 'Перегенерировать' }).click();
    await expect(page.locator('.toast')).toContainText('Черновик перегенерирован');

    // SMS водителей сброшены к свежему черновику и правок больше нет.
    await expect(driver.getByText('Есть правки')).toHaveCount(0);
    await expect(smsEditor).not.toContainText('РЕГРЕССИЯ_ВОДИТЕЛЯ');
    await expect(smsEditor).toHaveText(freshDriverSms.replace(/\s+/g, ' ').trim());
    // Письмо поставщиков не тронуто: правка на месте.
    await expect(supplier.getByText('Есть правки')).toBeVisible();
    await expect(supplierBody).toContainText('РЕГРЕССИЯ_ПОСТАВЩИКА.');

    // Проверяем состояние в API: изменён только поток водителей.
    const res = await request.get(`/api/events/${eventId}`);
    const body = (await res.json()) as {
      event: { status: string };
      streams: Array<{ audience: string; edited: boolean; finalText: string; version: number }>;
    };
    expect(body.event.status).toBe('on_review');
    const driverStream = body.streams.find((s) => s.audience === 'DRIVER')!;
    const supplierStream = body.streams.find((s) => s.audience === 'SUPPLIER')!;
    expect(driverStream.edited).toBe(false);
    expect(driverStream.finalText).not.toContain('РЕГРЕССИЯ_ВОДИТЕЛЯ');
    expect(supplierStream.edited).toBe(true);
    expect(supplierStream.finalText).toContain('РЕГРЕССИЯ_ПОСТАВЩИКА.');
  });

  test('«До 2 часов»: без потока поставщиков; «Назад» сохраняет поля; черновик переживает перезагрузку; «Отмена»', async ({ page, request }) => {
    await page.goto('/events/new');
    await fillStepOne(page, {
      eventType: 'IT_OUTAGE',
      termCode: 'H2',
      description: DRAFT_DESCRIPTION,
    });
    await page.getByRole('button', { name: 'Получить данные и сгенерировать' }).click();
    await page.waitForURL(/\/events\/[0-9a-f-]+\/review$/);
    const eventId = new URL(page.url()).pathname.split('/')[2]!;

    // «До 2 часов»: поток поставщиков не создаётся, в WMS — только водители.
    await expect(page.getByText('Поставщикам рассылка не предусмотрена для этого срока.').first()).toBeVisible();
    await expect(page.getByTestId('stream-SUPPLIER')).toHaveCount(0);
    await expect(page.getByTestId('stream-DRIVER')).toBeVisible();
    await expect(page.getByText(/Отфильтровано/)).toHaveCount(0);
    await expect(page.getByText('Снимок зафиксирован')).toHaveCount(0);
    await expect(page.locator('.wms-panel').getByText(/Снимок получен: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \(МСК\)/)).toBeVisible();
    await expect(page.locator('.wms-panel').locator('table')).toHaveCount(1);
    const bottomConfirm = page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' });
    await expect(bottomConfirm).toBeEnabled();
    await page.screenshot({ path: 'test-results/screenshots/review-h2-1920x1080.png', fullPage: true });

    // «Назад» возвращает на шаг 1 с сохранёнными полями.
    await page.locator('.review-bottom-bar').getByRole('button', { name: 'Назад' }).click();
    await page.waitForURL(new RegExp(`/events/new\\?eventId=${eventId}`));
    await expect(page.locator('#event-type')).toHaveValue('IT_OUTAGE');
    await expect(page.locator('#term-code')).toHaveValue('H2');
    await expect(page.locator('#description')).toHaveValue(DRAFT_DESCRIPTION);
    await expect(page.locator('#contact-name')).toHaveValue('Группа поддержки поставщиков');
    await expect(page.locator('#contact-phone')).toHaveValue('+7 123 123-45-67');

    // Черновик переживает перезагрузку страницы (URL содержит ID события).
    await page.reload();
    await expect(page.locator('#event-type')).toHaveValue('IT_OUTAGE');
    await expect(page.locator('#term-code')).toHaveValue('H2');
    await expect(page.locator('#description')).toHaveValue(DRAFT_DESCRIPTION);

    // «Отмена» сохранённого неподтверждённого события → статус «Отменено» и список.
    await page.getByRole('button', { name: 'Отмена' }).click();
    await page.waitForURL(/\/events$/);
    const row = page.locator('.events-table tbody tr').filter({ hasText: DRAFT_DESCRIPTION });
    await expect(row).toContainText('Отменено');
    const dtoRes = await request.get(`/api/events/${eventId}`);
    const dto = (await dtoRes.json()) as { event: { status: string; cancelledAt: string | null } };
    expect(dto.event.status).toBe('cancelled');
    expect(dto.event.cancelledAt).not.toBeNull();

    // Отменённое событие открывается только для просмотра.
    await page.goto(`/events/${eventId}/review`);
    await expect(page.getByText('Событие отменено. Данные доступны только для просмотра.')).toBeVisible();
    await expect(page.locator('#confirm-reason')).toContainText('Событие отменено');
    await expect(bottomConfirm).toBeDisabled();
    await expect(page.getByTestId('stream-DRIVER').getByRole('textbox', { name: /Текст SMS/ })).toHaveAttribute('contenteditable', 'false');
  });

  test('состояния: «Событие не найдено», ошибка WMS с повтором, заблокированное событие', async ({ page, request }) => {
    // Неизвестное событие.
    await page.goto('/events/does-not-exist/review');
    await expect(page.getByRole('heading', { level: 1, name: 'Событие не найдено' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'К списку событий', exact: true })).toBeVisible();

    // Ошибка WMS (сид): причина, время попытки, код, «Повторить» и «Назад».
    const errorSeed = await findEvent(request, 'error', 'Протечка кровли');
    await page.goto(`/events/${errorSeed.id}/review`);
    await expect(page.getByRole('heading', { name: 'Демо-WMS недоступна: черновики не сформированы' })).toBeVisible();
    await expect(page.getByText('Демо-WMS временно недоступна').first()).toBeVisible();
    await expect(page.getByText(/Время попытки: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \(МСК\)\. Код: WMS_UNAVAILABLE\./)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Повторить' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Назад' }).first()).toBeVisible();
    await expect(page.getByTestId('stream-DRIVER')).toHaveCount(0);
    const errorConfirm = page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' });
    await expect(errorConfirm).toBeDisabled();
    await expect(page.locator('#confirm-reason')).toContainText('Событие в статусе ошибки');
    await page.screenshot({ path: 'test-results/screenshots/review-wms-error-1920x1080.png', fullPage: true });

    // «Повторить» запускает генерацию заново и приводит к «На проверке».
    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByTestId('stream-DRIVER')).toBeVisible();
    await expect(page.getByTestId('stream-SUPPLIER')).toBeVisible();
    await expect(page.getByText('Снимок зафиксирован')).toHaveCount(0);
    await expect(page.locator('.wms-panel').getByText(/Снимок получен: \d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \(МСК\)/)).toBeVisible();
    await expect(errorConfirm).toBeEnabled();
    const retriedRes = await request.get(`/api/events/${errorSeed.id}`);
    const retried = (await retriedRes.json()) as { event: { status: string } };
    expect(retried.event.status).toBe('on_review');

    // Заблокированное событие (сид): причины, статус потока/получателей, подтверждение недоступно.
    const blockedSeed = await findEvent(request, 'blocked', 'Пиковая перегрузка склада');
    await page.goto(`/events/${blockedSeed.id}/review`);
    const driver = page.getByTestId('stream-DRIVER');
    await expect(driver).toBeVisible();
    await expect(driver.getByText('Заблокирован', { exact: true }).first()).toBeVisible();
    await expect(driver.getByText('Обнаружены блокирующие причины')).toBeVisible();
    await expect(driver.getByText('Заблокирована').first()).toBeVisible();
    await expect(driver.getByRole('button', { name: 'Перегенерировать' })).toBeEnabled();
    const blockedConfirm = page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' });
    await expect(blockedConfirm).toBeDisabled();
    await expect(page.locator('#confirm-reason')).toContainText('Подтверждение заблокировано:');
    await page.screenshot({ path: 'test-results/screenshots/review-blocked-1920x1080.png', fullPage: true });
  });

  test('тема и клавиатура: переключение темы сохраняется, видимый фокус при Tab', async ({ page }) => {
    await page.goto('/events');
    const html = page.locator('html');
    const initial = await html.getAttribute('data-theme');
    expect(['light', 'dark']).toContain(initial);
    const toggle = page.getByRole('button', { name: /Переключить на (светлую|тёмную) тему/ });
    await expect(toggle).toHaveAttribute('type', 'button');
    await toggle.click();
    const next = await html.getAttribute('data-theme');
    expect(next).not.toBe(initial);
    expect(await page.evaluate(() => localStorage.getItem('lp-theme'))).toBe(next);
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', next!);
    // Переключаем обратно в тёмную (основную) тему.
    if (next !== 'dark') {
      await page.getByRole('button', { name: /Переключить на (светлую|тёмную) тему/ }).click();
    }
    await expect(html).toHaveAttribute('data-theme', 'dark');

    // Клавиатурная навигация: Tab с первой страницы даёт видимый фокус.
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Tab');
    const focusInfo = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active) return null;
      const style = getComputedStyle(active);
      const rect = active.getBoundingClientRect();
      return {
        tag: active.tagName,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        boxShadow: style.boxShadow,
        width: rect.width,
        height: rect.height,
      };
    });
    expect(focusInfo).not.toBeNull();
    const hasVisibleFocus =
      (focusInfo!.outlineStyle !== 'none' && parseFloat(focusInfo!.outlineWidth || '0') > 0) ||
      (focusInfo!.boxShadow !== 'none' && focusInfo!.boxShadow !== '');
    expect(hasVisibleFocus, `видимый фокус: ${JSON.stringify(focusInfo)}`).toBe(true);
    await expect(page.locator(':focus')).toBeVisible();
  });
});

const VIEWPORTS = [
  { name: 'desktop-1920', width: 1920, height: 1080 },
  { name: 'desktop-1366', width: 1366, height: 768 },
  { name: 'tablet-1024', width: 1024, height: 768 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'mobile-360', width: 360, height: 800 },
] as const;

test.describe('Адаптивность, скриншоты и axe', () => {
  for (const viewport of VIEWPORTS) {
    test(`${viewport.name}: список и шаг 2 без горизонтального скролла, адаптивные таблицы/карточки, axe`, async ({ page, request }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const vpLabel = `${viewport.width}x${viewport.height}`;

      // Список событий.
      await page.goto('/events');
      await expect(page.getByRole('heading', { level: 1, name: 'События' })).toBeVisible();
      if (viewport.width >= 1280) {
        await expect(page.locator('.events-table')).toBeVisible();
        await expect(page.locator('.events-cards')).toBeHidden();
        // В таблице описание выводится полностью, без «Показать полностью».
        await expect(page.locator('.events-table tbody tr').first().locator('.cell-description')).not.toBeEmpty();
        await expect(page.getByRole('button', { name: 'Показать полностью' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Свернуть' })).toHaveCount(0);
      } else {
        await expect(page.locator('.events-cards')).toBeVisible();
        await expect(page.locator('.events-table')).toBeHidden();
        await expect(page.locator('.event-card').first()).toBeVisible();
        await expect(page.locator('.event-card').first().locator('.badge').first()).toBeVisible();
        // В карточке описание выводится полностью, без «Показать полностью».
        await expect(page.locator('.event-card').first().getByRole('button', { name: 'Показать полностью' })).toHaveCount(0);
        await expect(page.locator('.event-card').first().getByRole('button', { name: 'Свернуть' })).toHaveCount(0);
        await expect(page.locator('.event-card').first().locator('.event-card__grid')).toContainText('Описание');
        await expect(page.locator('.toast')).toBeHidden();
      }
      await assertNoHorizontalOverflow(page, `events ${vpLabel}`);
      await page.screenshot({ path: `test-results/screenshots/events-${vpLabel}.png`, fullPage: true });
      await checkAxe(page, `events ${vpLabel}`);

      // Шаг 2 для события «На проверке» из сида.
      const onReview = await findEvent(request, 'on_review', 'Плановые режимные мероприятия');
      await page.goto(`/events/${onReview.id}/review`);
      await expect(page.getByTestId('stream-DRIVER')).toBeVisible();
      await expect(page.getByTestId('stream-SUPPLIER')).toBeVisible();
      await assertNoHorizontalOverflow(page, `review ${vpLabel}`);

      // Нижняя панель закреплена у нижнего края вьюпорта.
      const bar = page.locator('.review-bottom-bar');
      await expect(bar).toBeVisible();
      const box = await bar.boundingBox();
      expect(box, 'нижняя панель имеет размеры').not.toBeNull();
      expect(box!.y + box!.height, 'нижняя панель прижата к низу вьюпорта').toBeLessThanOrEqual(viewport.height + 1);
      expect(box!.y + box!.height, 'нижняя панель видна в первом экране').toBeGreaterThan(viewport.height - 240);
      await expect(bar.getByRole('button', { name: 'Назад' })).toBeVisible();
      await expect(bar.getByRole('button', { name: 'Подтвердить отправку' })).toBeVisible();

      await page.screenshot({ path: `test-results/screenshots/review-${vpLabel}.png`, fullPage: true });
      await checkAxe(page, `review ${vpLabel}`);

      // Карточка события (только для чтения).
      await page.goto(`/events/${onReview.id}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Карточка события' })).toBeVisible();
      await expect(page.locator('#main-content').getByTestId('stream-DRIVER')).toBeVisible();
      await assertNoHorizontalOverflow(page, `event-card ${vpLabel}`);
      await page.screenshot({ path: `test-results/screenshots/event-card-${vpLabel}.png`, fullPage: true });
      await checkAxe(page, `event-card ${vpLabel}`);

      // Шаг 1 на десктопе и смартфоне.
      if (viewport.width >= 1280 || viewport.width === 360) {
        await page.goto('/events/new');
        await expect(page.getByRole('heading', { level: 1, name: 'Новое событие' })).toBeVisible();
        await assertNoHorizontalOverflow(page, `new ${vpLabel}`);
        await page.screenshot({ path: `test-results/screenshots/new-${vpLabel}.png`, fullPage: true });
        await checkAxe(page, `new ${vpLabel}`);
      }
    });
  }

  test('смартфон 360×800: модальное окно без переполнения, Escape закрывает и возвращает фокус', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const onReview = await findEvent(request, 'on_review', 'Плановые режимные мероприятия');
    await page.goto(`/events/${onReview.id}/review`);
    const trigger = page.locator('.review-bottom-bar').getByRole('button', { name: 'Подтвердить отправку' });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Подтвердить отправку?' })).toBeVisible();
    await expect(dialog.getByRole('button')).toHaveCount(2);
    await assertNoHorizontalOverflow(page, 'modal 360x800');
    await page.screenshot({ path: 'test-results/screenshots/modal-360x800.png' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test.describe('Планшет: полный сценарий в обеих ориентациях', () => {
  for (const viewport of [
    { width: 1024, height: 768, label: '1024x768' },
    { width: 768, height: 1024, label: '768x1024' },
  ]) {
    test(`планшет ${viewport.label}: создание → проверка → подтверждение → список`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const description = `Планшетный сценарий ${viewport.label}: плановые работы на приёмке.`;
      await page.goto('/events/new');
      await expect(page.getByRole('heading', { level: 1, name: 'Новое событие' })).toBeVisible();
      await assertNoHorizontalOverflow(page, `tablet new ${viewport.label}`);
      await fillStepOne(page, {
        eventType: 'WEATHER_FORCE',
        termCode: 'H4',
        description,
      });
      await page.getByRole('button', { name: 'Получить данные и сгенерировать' }).click();
      await page.waitForURL(/\/events\/[0-9a-f-]+\/review$/);
      const eventId = new URL(page.url()).pathname.split('/')[2]!;

      await expect(page.getByTestId('stream-DRIVER')).toBeVisible();
      await expect(page.getByTestId('stream-SUPPLIER')).toBeVisible();
      await assertNoHorizontalOverflow(page, `tablet review ${viewport.label}`);
      const bar = page.locator('.review-bottom-bar');
      const box = await bar.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(box!.y + box!.height).toBeGreaterThan(viewport.height - 240);

      const confirmTrigger = bar.getByRole('button', { name: 'Подтвердить отправку' });
      await expect(confirmTrigger).toBeEnabled();
      await confirmTrigger.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: /Подтвердить отправку/ }).click();
      await expect(page.locator('.toast')).toContainText('Отправка подтверждена');
      await page.waitForURL(/\/events$/);
      await expect(page.locator('.toast')).toContainText('Отправка подтверждена');
      const card = page.locator('.event-card').filter({ hasText: description });
      await expect(card).toContainText('Подтверждено');
      await assertNoHorizontalOverflow(page, `tablet events after confirm ${viewport.label}`);

      const res = await page.request.get(`/api/events/${eventId}`);
      const body = (await res.json()) as { event: { status: string } };
      expect(body.event.status).toBe('confirmed');
    });
  }
});
