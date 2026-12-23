'use client';

import { useCallback, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowLeft, Sparkles, X } from 'lucide-react';
import { EVENT_TYPES, TERMS, getEventType, getTerm } from '@/domain/catalogs';
import { normalizeRussianPhone, parseMoscowDateAndTime } from '@/domain/datetime';
import type { EventDetailsDto } from '@/application/dto';
import { ApiError, apiRequest } from '@/lib/api';
import { AppHeader } from './AppHeader';
import { GenerationProgress, type GenerationPhase } from './GenerationProgress';

export interface StepOneInitial {
  eventType: string;
  eventDate: string;
  eventTime: string;
  termCode: string;
  exactDate: string;
  exactTime: string;
  contactName: string;
  contactPhone: string;
  description: string;
}

export interface StepOneProps {
  eventId: string | null;
  version: number | null;
  initial: StepOneInitial;
}

type FieldKey =
  | 'eventType'
  | 'eventAt'
  | 'termCode'
  | 'exactDeadlineAt'
  | 'contactName'
  | 'contactPhone'
  | 'description';

type Errors = Partial<Record<FieldKey, string>>;

const FIELD_ORDER: FieldKey[] = [
  'eventType',
  'eventAt',
  'termCode',
  'exactDeadlineAt',
  'contactName',
  'contactPhone',
  'description',
];

const FOCUS_ID: Record<FieldKey, string> = {
  eventType: 'event-type',
  eventAt: 'event-date',
  termCode: 'term-code',
  exactDeadlineAt: 'exact-date',
  contactName: 'contact-name',
  contactPhone: 'contact-phone',
  description: 'description',
};

export function NewEventForm({ eventId: initialEventId, version: initialVersion, initial }: StepOneProps) {
  const router = useRouter();
  const [eventId, setEventId] = useState<string | null>(initialEventId);
  const [version, setVersion] = useState<number | null>(initialVersion);
  const [eventType, setEventType] = useState(initial.eventType);
  const [eventDate, setEventDate] = useState(initial.eventDate);
  const [eventTime, setEventTime] = useState(initial.eventTime);
  const [termCode, setTermCode] = useState(initial.termCode);
  const [exactDate, setExactDate] = useState(initial.exactDate);
  const [exactTime, setExactTime] = useState(initial.exactTime);
  const [contactName, setContactName] = useState(initial.contactName);
  const [contactPhone, setContactPhone] = useState(initial.contactPhone);
  const [description, setDescription] = useState(initial.description);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<'idle' | GenerationPhase>('idle');
  const [cancelling, setCancelling] = useState(false);

  const fieldRefs = useRef<Partial<Record<FieldKey, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>>>({});

  const focusFirstError = useCallback((nextErrors: Errors) => {
    const first = FIELD_ORDER.find((key) => nextErrors[key]);
    if (!first) return;
    const el = fieldRefs.current[first] ?? document.getElementById(FOCUS_ID[first]);
    el?.focus();
  }, []);

  const clearError = (key: FieldKey) => {
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const applyServerFields = useCallback(
    (fields: Record<string, string> | undefined) => {
      if (!fields) return false;
      const mapped: Errors = {};
      for (const key of FIELD_ORDER) {
        const value = fields[key];
        if (value) mapped[key] = value;
      }
      // Сервер может вернуть ошибки по полям, которых нет в клиентской форме.
      const extra = Object.values(fields).find((value) => value && !Object.keys(mapped).some((k) => mapped[k as FieldKey] === value));
      if (Object.keys(mapped).length > 0) {
        setErrors(mapped);
        requestAnimationFrame(() => focusFirstError(mapped));
        return true;
      }
      void extra;
      return false;
    },
    [focusFirstError],
  );

  const validate = (): Errors => {
    const next: Errors = {};
    const type = getEventType(eventType);
    if (!type) next.eventType = 'Выберите тип события';
    const term = getTerm(termCode);
    if (!term) next.termCode = 'Выберите срок устранения';
    let eventAt: Date | null = null;
    if (!eventDate || !eventTime) {
      next.eventAt = 'Укажите дату и время события';
    } else {
      eventAt = parseMoscowDateAndTime(eventDate, eventTime);
      if (!eventAt) next.eventAt = 'Укажите корректные дату и время события (МСК)';
    }
    if (term && term.code === 'EXACT') {
      if (!exactDate || !exactTime) {
        next.exactDeadlineAt = 'Укажите точную дату и время (МСК)';
      } else {
        const exact = parseMoscowDateAndTime(exactDate, exactTime);
        if (!exact) next.exactDeadlineAt = 'Укажите корректные дату и время (МСК)';
        else if (eventAt && exact.getTime() <= eventAt.getTime()) {
          next.exactDeadlineAt = 'Срок устранения должен быть позже времени события';
        }
      }
    }
    if (!contactName.trim()) next.contactName = 'Укажите название контакта';
    else if (contactName.trim().length > 120) next.contactName = 'Название контакта не должно превышать 120 символов';
    if (!contactPhone.trim()) next.contactPhone = 'Укажите телефон контакта';
    else if (!normalizeRussianPhone(contactPhone)) next.contactPhone = 'Укажите корректный российский номер телефона';
    const trimmedDescription = description.trim();
    if (trimmedDescription.length < 10) next.description = 'Описание должно содержать не менее 10 символов';
    else if (trimmedDescription.length > 4000) next.description = 'Описание должно содержать не более 4000 символов';
    return next;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phase !== 'idle' || cancelling) return;
    setFormError(null);
    const nextErrors = validate();
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      focusFirstError(nextErrors);
      return;
    }
    setErrors({});
    const eventAt = parseMoscowDateAndTime(eventDate, eventTime);
    if (!eventAt) return;
    let exactDeadlineAt: string | null = null;
    if (termCode === 'EXACT') {
      const exact = parseMoscowDateAndTime(exactDate, exactTime);
      if (!exact) return;
      exactDeadlineAt = exact.toISOString();
    }

    const payload: Record<string, unknown> = {
      eventType,
      eventAt: eventAt.toISOString(),
      termCode,
      exactDeadlineAt,
      contactName: contactName.trim(),
      contactPhone: contactPhone.trim(),
      description: description.trim(),
    };
    if (eventId) {
      payload.id = eventId;
      if (version !== null) payload.version = version;
    }

    let saved: EventDetailsDto;
    try {
      setPhase('saving');
      saved = await apiRequest<EventDetailsDto>('/api/events', { method: 'POST', body: JSON.stringify(payload) });
    } catch (error) {
      setPhase('idle');
      if (error instanceof ApiError) {
        applyServerFields(error.fields);
        setFormError(error.message);
      } else {
        setFormError('Не удалось сохранить событие. Повторите попытку.');
      }
      return;
    }

    setEventId(saved.event.id);
    setVersion(saved.event.version);

    try {
      setPhase('generating');
      const generated = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(saved.event.id)}/generate`, {
        method: 'POST',
        body: JSON.stringify({ version: saved.event.version }),
      });
      setVersion(generated.event.version);
      router.push(`/events/${encodeURIComponent(saved.event.id)}/review`);
    } catch (error) {
      setPhase('idle');
      if (error instanceof ApiError) {
        if (error.code === 'VERSION_CONFLICT') {
          setFormError('Событие уже изменено. Обновите страницу и повторите действие.');
        } else {
          setFormError(error.message);
        }
      } else {
        setFormError('Не удалось запросить данные WMS и сгенерировать черновики. Повторите попытку.');
      }
    }
  };

  const handleCancel = async () => {
    if (phase !== 'idle' || cancelling) return;
    setFormError(null);
    if (!eventId) {
      router.push('/events');
      return;
    }
    setCancelling(true);
    try {
      await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify(version !== null ? { version } : {}),
      });
      router.push('/events');
    } catch (error) {
      setCancelling(false);
      setFormError(
        error instanceof ApiError ? error.message : 'Не удалось отменить событие. Повторите попытку.',
      );
    }
  };

  const busy = phase !== 'idle' || cancelling;
  const selectedType = getEventType(eventType);
  const selectedTerm = getTerm(termCode);
  const dateInvalid = Boolean(errors.eventAt);

  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page">
        <div className="wizard-header">
          <div>
            <h1 className="page-title">Новое событие</h1>
            <p className="page-subtitle">Шаг 1 из 2. Заполните параметры события — затем LogPulse запросит данные WMS и подготовит черновики.</p>
          </div>
          <nav aria-label="Этапы мастера">
            <ol className="stepper">
              <li className="stepper__item stepper__item--active" aria-current="step">
                Шаг 1: Настройка уведомления
              </li>
              <li className="stepper__sep" aria-hidden="true">
                →
              </li>
              <li className="stepper__item">Шаг 2: Проверка и подтверждение</li>
            </ol>
          </nav>
        </div>

        <section className="panel form-panel" aria-labelledby="step1-title">
          <h2 id="step1-title" className="section-title">
            Событие
          </h2>

          {formError ? (
            <div className="alert alert--danger" role="alert" style={{ marginBottom: 16 }}>
              <AlertCircle size={18} aria-hidden="true" />
              <span>{formError}</span>
            </div>
          ) : null}

          {phase !== 'idle' ? (
            <div style={{ marginBottom: 16 }}>
              <GenerationProgress phase={phase} title={phase === 'saving' ? 'Сохраняем событие' : 'Получаем данные WMS и генерируем черновики'} />
            </div>
          ) : null}

          <form onSubmit={handleSubmit} noValidate aria-busy={busy}>
            <div className="form-grid">
              <div className="field field--full">
                <label className="field__label" htmlFor="event-type">
                  Тип события
                </label>
                <select
                  id="event-type"
                  className="select"
                  value={eventType}
                  ref={(el) => {
                    fieldRefs.current.eventType = el;
                  }}
                  aria-invalid={Boolean(errors.eventType)}
                  aria-describedby={errors.eventType ? 'event-type-error' : 'event-type-hint'}
                  disabled={busy}
                  onChange={(e) => {
                    setEventType(e.target.value);
                    clearError('eventType');
                  }}
                >
                  <option value="">Выберите тип события</option>
                  {EVENT_TYPES.map((type) => (
                    <option key={type.code} value={type.code}>
                      {type.name}
                    </option>
                  ))}
                </select>
                {errors.eventType ? (
                  <span className="field__error" id="event-type-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {errors.eventType}
                  </span>
                ) : (
                  <span className="field__hint" id="event-type-hint">
                    {selectedType ? `${selectedType.description} ${selectedType.impact}` : 'От типа зависят формулировки писем и SMS.'}
                  </span>
                )}
              </div>

              <div className="field">
                <span className="field__label" id="event-at-label">
                  Дата и время события (МСК)
                </span>
                <div className="date-input" role="group" aria-labelledby="event-at-label">
                  <input
                    id="event-date"
                    type="date"
                    className="input"
                    value={eventDate}
                    ref={(el) => {
                      fieldRefs.current.eventAt = el;
                    }}
                    aria-label="Дата события"
                    aria-invalid={dateInvalid}
                    aria-describedby={dateInvalid ? 'event-at-error' : 'event-at-hint'}
                    disabled={busy}
                    onChange={(e) => {
                      setEventDate(e.target.value);
                      clearError('eventAt');
                    }}
                  />
                  <input
                    id="event-time"
                    type="time"
                    className="input"
                    value={eventTime}
                    aria-label="Время события"
                    aria-invalid={dateInvalid}
                    aria-describedby={dateInvalid ? 'event-at-error' : 'event-at-hint'}
                    disabled={busy}
                    onChange={(e) => {
                      setEventTime(e.target.value);
                      clearError('eventAt');
                    }}
                  />
                </div>
                {errors.eventAt ? (
                  <span className="field__error" id="event-at-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {errors.eventAt}
                  </span>
                ) : (
                  <span className="field__hint" id="event-at-hint">
                    Время указывается по Москве (UTC+3), без учёта часового пояса браузера.
                  </span>
                )}
              </div>

              <div className="field">
                <label className="field__label" htmlFor="term-code">
                  Срок устранения
                </label>
                <select
                  id="term-code"
                  className="select"
                  value={termCode}
                  ref={(el) => {
                    fieldRefs.current.termCode = el;
                  }}
                  aria-invalid={Boolean(errors.termCode)}
                  aria-describedby={errors.termCode ? 'term-code-error' : 'term-code-hint'}
                  disabled={busy}
                  onChange={(e) => {
                    setTermCode(e.target.value);
                    clearError('termCode');
                    clearError('exactDeadlineAt');
                  }}
                >
                  <option value="">Выберите срок устранения</option>
                  {TERMS.map((term) => (
                    <option key={term.code} value={term.code}>
                      {term.label}
                    </option>
                  ))}
                </select>
                {errors.termCode ? (
                  <span className="field__error" id="term-code-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {errors.termCode}
                  </span>
                ) : (
                  <span className="field__hint" id="term-code-hint">
                    {selectedTerm
                      ? selectedTerm.code === 'H2'
                        ? 'До 2 часов: письма поставщикам не формируются, только SMS водителям.'
                        : selectedTerm.code === 'OVER_48'
                          ? 'Более 48 часов: точный срок сообщим дополнительно, в письме — инструкция про «Северные ворота».'
                          : `${selectedTerm.description}. Срок отсчитывается от времени события.`
                      : 'От срока зависят дедлайн и текст сообщений.'}
                  </span>
                )}
              </div>

              {termCode === 'EXACT' ? (
                <div className="field field--full">
                  <span className="field__label" id="exact-at-label">
                    Точная дата и время устранения (МСК)
                  </span>
                  <div className="date-input" role="group" aria-labelledby="exact-at-label">
                    <input
                      id="exact-date"
                      type="date"
                      className="input"
                      value={exactDate}
                      ref={(el) => {
                        fieldRefs.current.exactDeadlineAt = el;
                      }}
                      aria-label="Точная дата устранения"
                      aria-invalid={Boolean(errors.exactDeadlineAt)}
                      aria-describedby={errors.exactDeadlineAt ? 'exact-at-error' : 'exact-at-hint'}
                      disabled={busy}
                      onChange={(e) => {
                        setExactDate(e.target.value);
                        clearError('exactDeadlineAt');
                      }}
                    />
                    <input
                      id="exact-time"
                      type="time"
                      className="input"
                      value={exactTime}
                      aria-label="Точное время устранения"
                      aria-invalid={Boolean(errors.exactDeadlineAt)}
                      aria-describedby={errors.exactDeadlineAt ? 'exact-at-error' : 'exact-at-hint'}
                      disabled={busy}
                      onChange={(e) => {
                        setExactTime(e.target.value);
                        clearError('exactDeadlineAt');
                      }}
                    />
                  </div>
                  {errors.exactDeadlineAt ? (
                    <span className="field__error" id="exact-at-error" role="alert">
                      <AlertCircle size={14} aria-hidden="true" />
                      {errors.exactDeadlineAt}
                    </span>
                  ) : (
                    <span className="field__hint" id="exact-at-hint">
                      Должно быть позже времени события. Время — московское (UTC+3).
                    </span>
                  )}
                </div>
              ) : null}

              <div className="field">
                <label className="field__label" htmlFor="contact-name">
                  Контакт для вопросов
                </label>
                <input
                  id="contact-name"
                  type="text"
                  className="input"
                  value={contactName}
                  maxLength={120}
                  ref={(el) => {
                    fieldRefs.current.contactName = el;
                  }}
                  aria-invalid={Boolean(errors.contactName)}
                  aria-describedby={errors.contactName ? 'contact-name-error' : undefined}
                  disabled={busy}
                  onChange={(e) => {
                    setContactName(e.target.value);
                    clearError('contactName');
                  }}
                />
                {errors.contactName ? (
                  <span className="field__error" id="contact-name-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {errors.contactName}
                  </span>
                ) : null}
              </div>

              <div className="field">
                <label className="field__label" htmlFor="contact-phone">
                  Телефон контакта
                </label>
                <input
                  id="contact-phone"
                  type="tel"
                  inputMode="tel"
                  className="input"
                  value={contactPhone}
                  placeholder="+7 123 123-45-67"
                  ref={(el) => {
                    fieldRefs.current.contactPhone = el;
                  }}
                  aria-invalid={Boolean(errors.contactPhone)}
                  aria-describedby={errors.contactPhone ? 'contact-phone-error' : 'contact-phone-hint'}
                  disabled={busy}
                  onChange={(e) => {
                    setContactPhone(e.target.value);
                    clearError('contactPhone');
                  }}
                />
                {errors.contactPhone ? (
                  <span className="field__error" id="contact-phone-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {errors.contactPhone}
                  </span>
                ) : (
                  <span className="field__hint" id="contact-phone-hint">
                    Российский номер, например +7 123 123-45-67. Можно изменить.
                  </span>
                )}
              </div>

              <div className="field field--full">
                <label className="field__label" htmlFor="description">
                  Описание события
                </label>
                <textarea
                  id="description"
                  className="textarea"
                  value={description}
                  rows={5}
                  ref={(el) => {
                    fieldRefs.current.description = el;
                  }}
                  aria-invalid={Boolean(errors.description)}
                  aria-describedby={errors.description ? 'description-error description-counter' : 'description-hint description-counter'}
                  disabled={busy}
                  placeholder="Что произошло на объекте, какие ограничения действуют и что важно знать получателям"
                  onChange={(e) => {
                    setDescription(e.target.value);
                    clearError('description');
                  }}
                />
                <div className="row row--between">
                  {errors.description ? (
                    <span className="field__error" id="description-error" role="alert">
                      <AlertCircle size={14} aria-hidden="true" />
                      {errors.description}
                    </span>
                  ) : (
                    <span className="field__hint" id="description-hint">
                      От 10 до 4000 символов. Описание используется для генерации текстов и не заменяет факты.
                    </span>
                  )}
                  <span
                    id="description-counter"
                    className={`small ${description.trim().length > 4000 ? 'field__error' : 'muted'}`}
                    aria-live="polite"
                  >
                    {description.length} / 4000
                  </span>
                </div>
              </div>
            </div>

            <div className="form-actions">
              <button type="button" className="btn btn--ghost" onClick={handleCancel} disabled={busy}>
                {cancelling ? <span className="spinner" aria-hidden="true" /> : <X size={18} aria-hidden="true" />}
                Отмена
              </button>
              <div className="form-actions__right">
                <button type="submit" className="btn btn--primary" disabled={busy}>
                  {busy ? <span className="spinner" aria-hidden="true" /> : <Sparkles size={18} aria-hidden="true" />}
                  {busy ? 'Получаем данные и генерируем…' : 'Получить данные и сгенерировать'}
                </button>
              </div>
            </div>
          </form>
        </section>

        <p className="small muted" style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
          <ArrowLeft size={14} aria-hidden="true" />
          Отмена несохранённой формы просто вернёт к списку; сохранённый черновик будет переведён в статус «Отменено».
        </p>
      </main>
    </>
  );
}
