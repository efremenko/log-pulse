import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as eventsRoute from '@/app/api/events/route';
import * as eventRoute from '@/app/api/events/[id]/route';
import * as generateRoute from '@/app/api/events/[id]/generate/route';
import * as confirmRoute from '@/app/api/events/[id]/confirm/route';
import * as cancelRoute from '@/app/api/events/[id]/cancel/route';
import * as streamRoute from '@/app/api/events/[id]/streams/[streamId]/route';
import * as regenerateRoute from '@/app/api/events/[id]/streams/[streamId]/regenerate/route';
import * as healthRoute from '@/app/api/health/route';
import type { EventDetailsDto, EventSummaryDto } from '@/application/dto';
import type { EditorDoc } from '@/domain/editor';
import { resetGlobalDatabase } from '@/infrastructure/db/client';
import { streams } from '@/infrastructure/db/schema';
import { getRuntime } from '@/infrastructure/container';

interface ErrorBody {
  error: { code: string; message: string; fields?: Record<string, string>; reasons?: string[] };
}

const BASE = 'http://localhost:3000';

function resetRuntime(): void {
  const g = globalThis as { __logpulseRuntime?: { dbHandle: { close(): void } } };
  if (g.__logpulseRuntime) {
    try {
      g.__logpulseRuntime.dbHandle.close();
    } catch {
      // уже закрыта
    }
    g.__logpulseRuntime = undefined;
  }
  resetGlobalDatabase();
  process.env.DATABASE_PATH = ':memory:';
  process.env.LLM_PROVIDER = 'demo';
  process.env.LLM_BASE_URL = '';
  process.env.LLM_API_KEY = '';
  process.env.LLM_TIMEOUT_MS = '25000';
  process.env.WMS_TIMEOUT_MS = '2000';
  process.env.DEMO_WMS_DELAY_MS = '0';
  process.env.DEMO_WMS_FAILURE = '';
  process.env.DEMO_LLM_FAILURE = '';
  process.env.DEMO_ANONYMIZER_FAILURE = '';
  process.env.DEMO_TEMPLATE_FAILURE = '';
}

function req(method: string, url: string, body?: unknown): Request {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`${BASE}${url}`, init);
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

const param = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

const STEP_ONE = {
  eventType: 'TECH_CRASH',
  eventAt: '2026-03-10T07:00:00.000Z',
  termCode: 'H4',
  contactName: 'Группа поддержки поставщиков',
  contactPhone: '+7 123 123-45-67',
  description: 'Аварийное отключение конвейера: приёмка временно остановлена.',
};

async function createDraft(over: Record<string, unknown> = {}): Promise<EventDetailsDto> {
  const res = await eventsRoute.POST(req('POST', '/api/events', { ...STEP_ONE, ...over }));
  expect(res.status).toBe(200);
  return readJson<EventDetailsDto>(res);
}

async function generate(id: string): Promise<EventDetailsDto> {
  const res = await generateRoute.POST(req('POST', `/api/events/${id}/generate`), param({ id }));
  expect(res.status).toBe(200);
  return readJson<EventDetailsDto>(res);
}

function appendText(doc: EditorDoc, text: string): EditorDoc {
  return { nodes: [...doc.nodes, { type: 'text', text }] };
}

beforeEach(() => {
  resetRuntime();
});

afterEach(() => {
  resetRuntime();
});

describe('API /api/health и /api/events (список и шаг 1)', () => {
  it('GET /api/health → 200 {status: ok}', async () => {
    const res = await healthRoute.GET();
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ status: 'ok', service: 'LogPulse' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('GET /api/events: пустой список, затем созданные события; Cache-Control: no-store', async () => {
    const empty = await eventsRoute.GET(req('GET', '/api/events'));
    expect(empty.status).toBe(200);
    expect(await readJson(empty)).toEqual({ events: [] });
    expect(empty.headers.get('Cache-Control')).toBe('no-store');

    const created = await createDraft();
    const list = await eventsRoute.GET(req('GET', '/api/events'));
    const body = await readJson<{ events: EventSummaryDto[] }>(list);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({ id: created.event.id, status: 'draft', objectName: 'Южные ворота' });
  });

  it('POST /api/events: валидный запрос → 200 и черновик с серверными атрибутами; лишние поля и невалидные поля → 422', async () => {
    const res = await eventsRoute.POST(req('POST', '/api/events', STEP_ONE));
    expect(res.status).toBe(200);
    const details = await readJson<EventDetailsDto>(res);
    expect(details.event).toMatchObject({
      status: 'draft',
      objectName: 'Южные ворота',
      authorName: 'Иванов И.И.',
      authorRole: 'Менеджер смены',
      contactPhone: '+7 123 123-45-67',
      version: 1,
    });

    const invalidBody = await eventsRoute.POST(
      req('POST', '/api/events', { ...STEP_ONE, eventType: '', description: 'мало' }),
    );
    expect(invalidBody.status).toBe(422);
    const invalid = await readJson<ErrorBody>(invalidBody);
    expect(invalid.error.code).toBe('VALIDATION_ERROR');
    expect(invalid.error.fields).toMatchObject({ eventType: 'Выберите тип события из справочника', description: 'Описание должно содержать не менее 10 символов' });

    // Попытка подменить серверные поля (objectName, status, authorName) → 422.
    const strictBody = await eventsRoute.POST(
      req('POST', '/api/events', { ...STEP_ONE, status: 'confirmed', objectName: 'Северные ворота' }),
    );
    expect(strictBody.status).toBe(422);
    const strict = await readJson<ErrorBody>(strictBody);
    expect(strict.error.code).toBe('VALIDATION_ERROR');
    expect(strict.error.fields!._form).toBe('Некорректный формат запроса');
  });

  it('некорректный JSON → 400 INVALID_JSON; пустое тело → 400', async () => {
    const bad = await eventsRoute.POST(req('POST', '/api/events', '{not json'));
    expect(bad.status).toBe(400);
    expect((await readJson<ErrorBody>(bad)).error.code).toBe('INVALID_JSON');
    const empty = await eventsRoute.POST(req('POST', '/api/events'));
    expect(empty.status).toBe(400);
    expect((await readJson<ErrorBody>(empty)).error.code).toBe('INVALID_JSON');
  });

  it('ошибки не содержат стектрейсов и не отражают ПДн из запроса', async () => {
    const canaryName = 'Иванов Иван Иванович';
    const canaryPhone = '+7 900 765-43-21';
    const canaryDescription = 'Иван 765';
    // Невалидное описание с ПДн (короче 10 символов) + валидные контактные ПДн:
    // сервер не должен отражать их в теле ошибки.
    const res = await eventsRoute.POST(
      req('POST', '/api/events', {
        ...STEP_ONE,
        contactName: canaryName,
        contactPhone: canaryPhone,
        description: canaryDescription,
      }),
    );
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(text).not.toContain(canaryName);
    expect(text).not.toContain(canaryPhone);
    expect(text).not.toContain(canaryDescription);
    expect(text).not.toContain('stack');
    expect(text).not.toMatch(/\.ts:\d+/);
    const parsed = JSON.parse(text) as ErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(parsed.error).sort()).toEqual(['code', 'fields', 'message']);
  });

  it('GET /api/events: фильтры status/type/period/from/to и ошибки фильтров', async () => {
    await createDraft({ eventAt: '2026-03-10T07:00:00.000Z' });
    await createDraft({ eventAt: '2026-03-09T07:00:00.000Z', eventType: 'IT_OUTAGE' });

    const byType = await eventsRoute.GET(req('GET', '/api/events?type=IT_OUTAGE'));
    expect((await readJson<{ events: EventSummaryDto[] }>(byType)).events.map((e) => e.eventType)).toEqual(['IT_OUTAGE']);

    const byStatus = await eventsRoute.GET(req('GET', '/api/events?status=cancelled'));
    expect((await readJson<{ events: EventSummaryDto[] }>(byStatus)).events).toEqual([]);

    const byRange = await eventsRoute.GET(req('GET', '/api/events?period=custom&from=2026-03-10&to=2026-03-10'));
    expect((await readJson<{ events: EventSummaryDto[] }>(byRange)).events).toHaveLength(1);

    const bad = await eventsRoute.GET(req('GET', '/api/events?status=nope&period=bad'));
    expect(bad.status).toBe(422);
    const body = await readJson<ErrorBody>(bad);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.fields).toEqual({ status: 'Некорректный статус события' });
  });
});

describe('API генерации и получения события', () => {
  it('POST /api/events/:id/generate (пустое тело) → 200 on_review, снимок WMS, потоки, факты, получатели; GET /api/events/:id отдаёт то же', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    expect(generated.event.status).toBe('on_review');
    expect(generated.snapshot).toMatchObject({ status: 'ok', source: 'Демо-WMS', counts: { drivers: 7, suppliers: 5 } });
    expect(generated.streams).toHaveLength(2);
    expect(generated.recipients).toHaveLength(12);
    expect(generated.facts.length).toBeGreaterThan(0);
    expect(JSON.stringify(generated)).not.toContain('rawData');

    const got = await eventRoute.GET(req('GET', `/api/events/${draft.event.id}`), param({ id: draft.event.id }));
    expect(got.status).toBe(200);
    expect(await readJson(got)).toEqual(generated);
  });

  it('«До 2 часов» через API: один поток (водители), в списке suppliers = null, includeSuppliers = false', async () => {
    const draft = await createDraft({ termCode: 'H2' });
    const generated = await generate(draft.event.id);
    expect(generated.streams.map((s) => s.audience)).toEqual(['DRIVER']);
    expect(generated.recipients.every((r) => r.audience === 'DRIVER')).toBe(true);
    const list = await readJson<{ events: EventSummaryDto[] }>(await eventsRoute.GET(req('GET', '/api/events')));
    expect(list.events[0]!.recipientSummary).toEqual({ drivers: 4, suppliers: null, includeSuppliers: false });
  });

  it('повторная генерация через API заменяет потоки; неверная version → 409 VERSION_CONFLICT; некорректная version → 422', async () => {
    const draft = await createDraft();
    const first = await generate(draft.event.id);
    const second = await generate(draft.event.id);
    expect(second.streams.map((s) => s.id)).not.toEqual(first.streams.map((s) => s.id));
    expect(second.streams).toHaveLength(2);

    const conflict = await generateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/generate`, { version: 1 }),
      param({ id: draft.event.id }),
    );
    expect(conflict.status).toBe(409);
    expect((await readJson<ErrorBody>(conflict)).error.code).toBe('VERSION_CONFLICT');

    const badVersion = await generateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/generate`, { version: 'abc' }),
      param({ id: draft.event.id }),
    );
    expect(badVersion.status).toBe(422);
    expect((await readJson<ErrorBody>(badVersion)).error.code).toBe('VALIDATION_ERROR');

    const badJson = await generateRoute.POST(req('POST', `/api/events/${draft.event.id}/generate`, '{bad'), param({ id: draft.event.id }));
    expect(badJson.status).toBe(400);
    expect((await readJson<ErrorBody>(badJson)).error.code).toBe('INVALID_JSON');

    const extra = await generateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/generate`, { force: true }),
      param({ id: draft.event.id }),
    );
    expect(extra.status).toBe(422);
  });

  it('неизвестное событие → 404 EVENT_NOT_FOUND для GET/generate/confirm/cancel', async () => {
    const notFound = async (res: Response) => {
      expect(res.status).toBe(404);
      const body = await readJson<ErrorBody>(res);
      expect(body.error.code).toBe('EVENT_NOT_FOUND');
      expect(body.error.message).toBe('Событие не найдено');
    };
    await notFound(await eventRoute.GET(req('GET', '/api/events/nope'), param({ id: 'nope' })));
    await notFound(await generateRoute.POST(req('POST', '/api/events/nope/generate'), param({ id: 'nope' })));
    await notFound(await confirmRoute.POST(req('POST', '/api/events/nope/confirm'), param({ id: 'nope' })));
    await notFound(await cancelRoute.POST(req('POST', '/api/events/nope/cancel'), param({ id: 'nope' })));
  });
});

describe('API PATCH потока, перегенерация, подтверждение и отмена', () => {
  it('полный путь по HTTP: создать → сгенерировать → отредактировать → перегенерировать → подтвердить → повторно подтвердить', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;

    const patchRes = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/${driver.id}`, {
        bodyDoc: appendText(driver.bodyDoc, ' Спасибо.'),
        version: driver.version,
      }),
      param({ id: draft.event.id, streamId: driver.id }),
    );
    expect(patchRes.status).toBe(200);
    const patched = await readJson<EventDetailsDto>(patchRes);
    expect(patched.event.status).toBe('on_review');
    const patchedDriver = patched.streams.find((s) => s.audience === 'DRIVER')!;
    expect(patchedDriver.edited).toBe(true);
    expect(patchedDriver.finalText).toBe(driver.finalText + ' Спасибо.');

    const regenRes = await regenerateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/streams/${driver.id}/regenerate`, { version: patchedDriver.version }),
      param({ id: draft.event.id, streamId: driver.id }),
    );
    expect(regenRes.status).toBe(200);
    const regenerated = await readJson<EventDetailsDto>(regenRes);
    const freshDriver = regenerated.streams.find((s) => s.audience === 'DRIVER')!;
    expect(freshDriver.edited).toBe(false);
    expect(freshDriver.finalText).toBe(driver.finalText);

    const confirmRes = await confirmRoute.POST(
      req('POST', `/api/events/${draft.event.id}/confirm`, { version: regenerated.event.version }),
      param({ id: draft.event.id }),
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = await readJson<EventDetailsDto>(confirmRes);
    expect(confirmed.event.status).toBe('confirmed');
    expect(confirmed.streams.every((s) => s.status === 'confirmed')).toBe(true);

    const again = await confirmRoute.POST(
      req('POST', `/api/events/${draft.event.id}/confirm`),
      param({ id: draft.event.id }),
    );
    expect(again.status).toBe(200);
    expect(await readJson(again)).toEqual(confirmed);

    const list = await readJson<{ events: EventSummaryDto[] }>(await eventsRoute.GET(req('GET', '/api/events?status=confirmed')));
    expect(list.events.map((e) => e.id)).toEqual([draft.event.id]);
  });

  it('PATCH: только EditorDoc + version; HTML и готовый текст → 422; цифра → блокировка; неверная версия → 409', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const ctx = param({ id: draft.event.id, streamId: driver.id });

    const html = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/${driver.id}`, { bodyDoc: '<p>HTML</p>', version: driver.version }),
      ctx,
    );
    expect(html.status).toBe(422);
    expect((await readJson<ErrorBody>(html)).error.code).toBe('VALIDATION_ERROR');

    const readyText = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/${driver.id}`, { bodyDoc: driver.bodyDoc, finalText: 'подмена', version: driver.version }),
      ctx,
    );
    expect(readyText.status).toBe(422);

    const stale = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/${driver.id}`, { bodyDoc: driver.bodyDoc, version: driver.version + 9 }),
      ctx,
    );
    expect(stale.status).toBe(409);
    expect((await readJson<ErrorBody>(stale)).error.code).toBe('VERSION_CONFLICT');

    // Вставка цифры → 200, но событие и поток заблокированы с причиной.
    const digit = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/${driver.id}`, {
        bodyDoc: appendText(driver.bodyDoc, ' Код 42.'),
        version: driver.version,
      }),
      ctx,
    );
    expect(digit.status).toBe(200);
    const blocked = await readJson<EventDetailsDto>(digit);
    expect(blocked.event.status).toBe('blocked');
    const blockedDriver = blocked.streams.find((s) => s.audience === 'DRIVER')!;
    expect(blockedDriver.status).toBe('blocked');
    expect(blockedDriver.blockReasons.join(' ')).toContain('42');
    expect(blocked.recipients.filter((r) => r.audience === 'DRIVER').every((r) => r.status === 'BLOCKED')).toBe(true);

    // Подтверждение заблокированного события → 409 INVALID_STATUS.
    const confirm = await confirmRoute.POST(
      req('POST', `/api/events/${draft.event.id}/confirm`),
      param({ id: draft.event.id }),
    );
    expect(confirm.status).toBe(409);
    expect((await readJson<ErrorBody>(confirm)).error.code).toBe('INVALID_STATUS');
  });

  it('PATCH: неизвестный поток → 404 STREAM_NOT_FOUND; невалидный JSON → 400', async () => {
    const draft = await createDraft();
    await generate(draft.event.id);
    const ctx = param({ id: draft.event.id, streamId: 'nope' });
    const notFound = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/nope`, { bodyDoc: { nodes: [] }, version: 1 }),
      ctx,
    );
    expect(notFound.status).toBe(404);
    expect((await readJson<ErrorBody>(notFound)).error.code).toBe('STREAM_NOT_FOUND');

    const badJson = await streamRoute.PATCH(req('PATCH', `/api/events/${draft.event.id}/streams/nope`, '{bad'), ctx);
    expect(badJson.status).toBe(400);
    expect((await readJson<ErrorBody>(badJson)).error.code).toBe('INVALID_JSON');

    const missingVersion = await streamRoute.PATCH(
      req('PATCH', `/api/events/${draft.event.id}/streams/nope`, { bodyDoc: { nodes: [] } }),
      ctx,
    );
    expect(missingVersion.status).toBe(422);
  });

  it('подтверждение с повторной проверкой в транзакции: подмена потока в БД → 422 CONFIRMATION_BLOCKED с reasons, затем GET показывает blocked', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const runtime = getRuntime();
    runtime.dbHandle.db
      .update(streams)
      .set({ bodyDoc: appendText(driver.bodyDoc, ' Код 999.') })
      .where(eq(streams.id, driver.id))
      .run();

    const res = await confirmRoute.POST(
      req('POST', `/api/events/${draft.event.id}/confirm`, { version: generated.event.version }),
      param({ id: draft.event.id }),
    );
    expect(res.status).toBe(422);
    const body = await readJson<ErrorBody>(res);
    expect(body.error.code).toBe('CONFIRMATION_BLOCKED');
    expect(body.error.reasons!.join(' ')).toContain('Обнаружены незащищённые цифры: «999»');
    expect(body.error.message).not.toContain('999');

    const after = await readJson<EventDetailsDto>(
      await eventRoute.GET(req('GET', `/api/events/${draft.event.id}`), param({ id: draft.event.id })),
    );
    expect(after.event.status).toBe('blocked');
    expect(after.streams.find((s) => s.audience === 'DRIVER')!.status).toBe('blocked');
  });

  it('после подтверждения PATCH/regenerate/generate/cancel/шаг 1 → 409 EVENT_CONFIRMED и данные не меняются', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    const driver = generated.streams.find((s) => s.audience === 'DRIVER')!;
    const confirmed = await readJson<EventDetailsDto>(
      await confirmRoute.POST(req('POST', `/api/events/${draft.event.id}/confirm`), param({ id: draft.event.id })),
    );
    const id = draft.event.id;
    const ctxStream = param({ id, streamId: driver.id });

    const patch = await streamRoute.PATCH(
      req('PATCH', `/api/events/${id}/streams/${driver.id}`, { bodyDoc: appendText(driver.bodyDoc, ' Правка.'), version: driver.version }),
      ctxStream,
    );
    expect(patch.status).toBe(409);
    expect((await readJson<ErrorBody>(patch)).error.code).toBe('EVENT_CONFIRMED');

    const regen = await regenerateRoute.POST(req('POST', `/api/events/${id}/streams/${driver.id}/regenerate`), ctxStream);
    expect(regen.status).toBe(409);
    expect((await readJson<ErrorBody>(regen)).error.code).toBe('EVENT_CONFIRMED');

    const gen = await generateRoute.POST(req('POST', `/api/events/${id}/generate`), param({ id }));
    expect(gen.status).toBe(409);
    expect((await readJson<ErrorBody>(gen)).error.code).toBe('EVENT_CONFIRMED');

    const cancel = await cancelRoute.POST(req('POST', `/api/events/${id}/cancel`), param({ id }));
    expect(cancel.status).toBe(409);
    expect((await readJson<ErrorBody>(cancel)).error.code).toBe('EVENT_CONFIRMED');

    const step1 = await eventsRoute.POST(req('POST', '/api/events', { ...STEP_ONE, id, description: 'Попытка изменить подтверждённое событие.' }));
    expect(step1.status).toBe(409);
    expect((await readJson<ErrorBody>(step1)).error.code).toBe('EVENT_CONFIRMED');

    const after = await readJson<EventDetailsDto>(await eventRoute.GET(req('GET', `/api/events/${id}`), param({ id })));
    expect(after).toEqual(confirmed);
  });

  it('отмена: POST cancel → 200 cancelled, повторно идемпотентно; генерация после отмены → 409 EVENT_CANCELLED; событие видно в списке', async () => {
    const draft = await createDraft();
    const first = await cancelRoute.POST(req('POST', `/api/events/${draft.event.id}/cancel`, { version: draft.event.version }), param({ id: draft.event.id }));
    expect(first.status).toBe(200);
    const cancelled = await readJson<EventDetailsDto>(first);
    expect(cancelled.event.status).toBe('cancelled');
    expect(cancelled.event.cancelledAt).not.toBeNull();

    const again = await cancelRoute.POST(req('POST', `/api/events/${draft.event.id}/cancel`), param({ id: draft.event.id }));
    expect(again.status).toBe(200);
    expect(await readJson(again)).toEqual(cancelled);

    const gen = await generateRoute.POST(req('POST', `/api/events/${draft.event.id}/generate`), param({ id: draft.event.id }));
    expect(gen.status).toBe(409);
    expect((await readJson<ErrorBody>(gen)).error.code).toBe('EVENT_CANCELLED');

    // Правка потока отменённого события отклоняется 409 EVENT_CANCELLED.
    const other = await createDraft();
    const otherGenerated = await generate(other.event.id);
    const otherDriver = otherGenerated.streams.find((s) => s.audience === 'DRIVER')!;
    await cancelRoute.POST(req('POST', `/api/events/${other.event.id}/cancel`), param({ id: other.event.id }));
    const patch = await streamRoute.PATCH(
      req('PATCH', `/api/events/${other.event.id}/streams/${otherDriver.id}`, { bodyDoc: otherDriver.bodyDoc, version: otherDriver.version }),
      param({ id: other.event.id, streamId: otherDriver.id }),
    );
    expect(patch.status).toBe(409);
    expect((await readJson<ErrorBody>(patch)).error.code).toBe('EVENT_CANCELLED');

    const regen = await regenerateRoute.POST(
      req('POST', `/api/events/${other.event.id}/streams/${otherDriver.id}/regenerate`),
      param({ id: other.event.id, streamId: otherDriver.id }),
    );
    expect(regen.status).toBe(409);
    expect((await readJson<ErrorBody>(regen)).error.code).toBe('EVENT_CANCELLED');

    // Правка несуществующего потока у отменённого события — 404 (поток не найден).
    const missingStream = await streamRoute.PATCH(
      req('PATCH', `/api/events/${other.event.id}/streams/x`, { bodyDoc: { nodes: [] }, version: 1 }),
      param({ id: other.event.id, streamId: 'x' }),
    );
    expect(missingStream.status).toBe(404);
    expect((await readJson<ErrorBody>(missingStream)).error.code).toBe('STREAM_NOT_FOUND');

    const list = await readJson<{ events: EventSummaryDto[] }>(await eventsRoute.GET(req('GET', '/api/events?status=cancelled')));
    expect(list.events.map((e) => e.id)).toContain(draft.event.id);
    expect(list.events.find((e) => e.id === draft.event.id)!.status).toBe('cancelled');
    // Другие статусы событие не возвращают.
    const confirmedList = await readJson<{ events: EventSummaryDto[] }>(await eventsRoute.GET(req('GET', '/api/events?status=confirmed')));
    expect(confirmedList.events.map((e) => e.id)).not.toContain(draft.event.id);
  });

  it('перегенерация: неизвестный поток → 404; после подтверждения → 409; неверная версия → 409', async () => {
    const draft = await createDraft();
    const generated = await generate(draft.event.id);
    const supplier = generated.streams.find((s) => s.audience === 'SUPPLIER')!;
    const missing = await regenerateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/streams/nope/regenerate`),
      param({ id: draft.event.id, streamId: 'nope' }),
    );
    expect(missing.status).toBe(404);

    const stale = await regenerateRoute.POST(
      req('POST', `/api/events/${draft.event.id}/streams/${supplier.id}/regenerate`, { version: supplier.version + 5 }),
      param({ id: draft.event.id, streamId: supplier.id }),
    );
    expect(stale.status).toBe(409);
    expect((await readJson<ErrorBody>(stale)).error.code).toBe('VERSION_CONFLICT');
  });
});
