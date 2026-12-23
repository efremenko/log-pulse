'use client';
/* eslint-disable react-hooks/refs -- обработчики редактора и ref-колбэки читают refs только в событиях и commit-фазе, не во время рендера */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  Clock,
  Lock,
  RefreshCw,
  Users,
} from 'lucide-react';
import type { EventDetailsDto, FactDto, StreamDto } from '@/application/dto';
import { eventTypeLabel, termLabel } from '@/domain/catalogs';
import { formatMoscowDateTime, formatMoscowDateTimeLong } from '@/domain/datetime';
import type { EditorDoc } from '@/domain/editor';
import { canEditStreams } from '@/domain/status';
import { ApiError, apiRequest } from '@/lib/api';
import { AppHeader } from './AppHeader';
import { GenerationProgress, ProcessingStages, type StageState } from './GenerationProgress';
import { Toast } from './Toast';
import { ConfirmDialog } from './review/ConfirmDialog';
import { WmsPanel } from './review/WmsPanel';
import { StreamCard } from './review/StreamCard';
import type { ProtectedEditorHandle } from './ProtectedEditor';
import { EventStatusBadge } from './StatusBadge';

interface PendingPatch {
  bodyDoc?: EditorDoc;
  subjectDoc?: EditorDoc;
  version: number;
}

type SaveState = 'saving' | 'saved' | 'error';

interface BannerState {
  tone: 'danger' | 'warning' | 'info';
  text: string;
  reasons?: string[];
}

const AUTOSAVE_DELAY_MS = 650;

function factLabelMap(facts: FactDto[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const fact of facts) {
    map[fact.id] = fact.label;
  }
  return map;
}

function errorText(error: unknown, fallback: string): { text: string; reasons?: string[] } {
  if (error instanceof ApiError) {
    const fieldText = error.fields ? Object.values(error.fields).join(' ') : undefined;
    return {
      text: error.message || fallback,
      reasons: error.reasons ?? (fieldText ? [fieldText] : undefined),
    };
  }
  return { text: fallback };
}

/** Статусы пяти этапов обработки для блока шага 2. */
function computeStageStates(details: EventDetailsDto, busy: string | null): StageState[] {
  const { status, failure, snapshot, streams } = { ...details.event, snapshot: details.snapshot, streams: details.streams };
  if (status === 'draft') return ['success', 'pending', 'pending', 'pending', 'pending'];
  if (status === 'generating' || busy === 'generate') {
    return ['success', 'active', 'pending', 'pending', 'pending'];
  }
  if (status === 'error') {
    const wmsFailed = failure?.stage === 'wms' || snapshot?.status === 'error';
    return wmsFailed
      ? ['success', 'failure', 'pending', 'pending', 'pending']
      : ['success', 'success', 'success', 'failure', 'pending'];
  }
  const anonymizationFailed = streams.some((stream) => stream.fallbackReason === 'anonymization_failed');
  const generationFailed = streams.some((stream) => stream.status === 'error');
  const noStreams = streams.length === 0;
  const checksFailed =
    noStreams || streams.some((stream) => stream.status === 'blocked' || stream.status === 'error');
  return [
    'success',
    snapshot?.status === 'error' ? 'failure' : 'success',
    anonymizationFailed ? 'failure' : 'success',
    generationFailed || noStreams ? 'failure' : 'success',
    checksFailed ? 'failure' : 'success',
  ];
}

export function ReviewScreen({
  initial,
  templateSignature,
}: {
  initial: EventDetailsDto;
  templateSignature: string;
}) {
  const router = useRouter();
  const eventId = initial.event.id;
  const [details, setDetails] = useState<EventDetailsDto>(initial);
  const detailsRef = useRef<EventDetailsDto>(initial);
  const [toast, setToast] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [regenerating, setRegenerating] = useState<string | null>(null);

  const pendingRef = useRef<Map<string, PendingPatch>>(new Map());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const bodyEditorsRef = useRef<Map<string, ProtectedEditorHandle>>(new Map());
  const subjectEditorsRef = useRef<Map<string, ProtectedEditorHandle>>(new Map());
  const activeEditorRef = useRef<'body' | 'subject'>('body');
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmTriggerRef = useRef<HTMLButtonElement | null>(null);

  const commitDetails = useCallback((next: EventDetailsDto) => {
    detailsRef.current = next;
    setDetails(next);
  }, []);

  const clearPending = useCallback((streamId?: string) => {
    const timers = timersRef.current;
    if (streamId) {
      const timer = timers.get(streamId);
      if (timer) clearTimeout(timer);
      timers.delete(streamId);
      pendingRef.current.delete(streamId);
      return;
    }
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    pendingRef.current.clear();
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    };
  }, []);

  /** Применяет ответ сервера, сохраняя локальные несохранённые правки других потоков. */
  const applyServerDetails = useCallback(
    (updated: EventDetailsDto) => {
      const pending = pendingRef.current;
      const merged: EventDetailsDto = {
        ...updated,
        streams: updated.streams.map((stream) => {
          const patch = pending.get(stream.id);
          if (!patch) return stream;
          patch.version = stream.version;
          return {
            ...stream,
            bodyDoc: patch.bodyDoc ?? stream.bodyDoc,
            subjectDoc: patch.subjectDoc !== undefined ? patch.subjectDoc : stream.subjectDoc,
          };
        }),
      };
      commitDetails(merged);
    },
    [commitDetails],
  );

  const refreshDetails = useCallback(async () => {
    clearPending();
    setSaveStates({});
    setBusy('refresh');
    try {
      const updated = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}`);
      commitDetails(updated);
    } catch (error) {
      const info = errorText(error, 'Не удалось обновить данные события. Повторите попытку.');
      setBanner({ tone: 'danger', text: info.text, reasons: info.reasons });
    } finally {
      setBusy(null);
    }
  }, [clearPending, commitDetails, eventId]);

  const flushStream = useCallback(
    async (streamId: string) => {
      const pending = pendingRef.current;
      const entry = pending.get(streamId);
      if (!entry) return;
      pending.delete(streamId);
      const timer = timersRef.current.get(streamId);
      if (timer) {
        clearTimeout(timer);
        timersRef.current.delete(streamId);
      }
      if (entry.bodyDoc === undefined && entry.subjectDoc === undefined) return;
      setSaveStates((prev) => ({ ...prev, [streamId]: 'saving' }));
      try {
        const payload: Record<string, unknown> = { version: entry.version };
        if (entry.bodyDoc !== undefined) payload.bodyDoc = entry.bodyDoc;
        if (entry.subjectDoc !== undefined) payload.subjectDoc = entry.subjectDoc;
        const updated = await apiRequest<EventDetailsDto>(
          `/api/events/${encodeURIComponent(eventId)}/streams/${encodeURIComponent(streamId)}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        );
        applyServerDetails(updated);
        setSaveStates((prev) => (pendingRef.current.has(streamId) ? prev : { ...prev, [streamId]: 'saved' }));
      } catch (error) {
        setSaveStates((prev) => ({ ...prev, [streamId]: 'error' }));
        if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') {
          setBanner({
            tone: 'danger',
            text: 'Черновик уже изменён в другом окне или вкладке. Нажмите «Обновить данные» и внесите правку заново.',
          });
        } else {
          const info = errorText(error, 'Не удалось сохранить изменения. Проверьте соединение и повторите правку.');
          setBanner({ tone: 'danger', text: info.text, reasons: info.reasons });
        }
      }
    },
    [applyServerDetails, eventId],
  );

  const queueStreamPatch = useCallback(
    (streamId: string, patch: { bodyDoc?: EditorDoc; subjectDoc?: EditorDoc }) => {
      const currentStream = detailsRef.current.streams.find((stream) => stream.id === streamId);
      if (!currentStream) return;
      const pending = pendingRef.current;
      const entry: PendingPatch = pending.get(streamId) ?? { version: currentStream.version };
      if (patch.bodyDoc !== undefined) entry.bodyDoc = patch.bodyDoc;
      if (patch.subjectDoc !== undefined) entry.subjectDoc = patch.subjectDoc;
      pending.set(streamId, entry);

      // Оптимистично обновляем документ в состоянии, чтобы редактор и счётчик отвечали сразу.
      const optimistic: EventDetailsDto = {
        ...detailsRef.current,
        streams: detailsRef.current.streams.map((stream) =>
          stream.id === streamId
            ? {
                ...stream,
                bodyDoc: patch.bodyDoc ?? stream.bodyDoc,
                subjectDoc: patch.subjectDoc !== undefined ? patch.subjectDoc : stream.subjectDoc,
              }
            : stream,
        ),
      };
      commitDetails(optimistic);
      setSaveStates((prev) => ({ ...prev, [streamId]: 'saving' }));

      const existingTimer = timersRef.current.get(streamId);
      if (existingTimer) clearTimeout(existingTimer);
      timersRef.current.set(
        streamId,
        setTimeout(() => {
          void flushStream(streamId);
        }, AUTOSAVE_DELAY_MS),
      );
    },
    [commitDetails, flushStream],
  );

  // Ожидание завершения генерации, если страница открыта в статусе «Генерация».
  useEffect(() => {
    if (details.event.status !== 'generating' || busy === 'generate') return;
    const interval = setInterval(() => {
      void (async () => {
        try {
          const updated = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}`);
          if (updated.event.status !== 'generating') {
            commitDetails(updated);
          }
        } catch {
          // Тихо ждём следующей попытки опроса
        }
      })();
    }, 1500);
    return () => clearInterval(interval);
  }, [details.event.status, busy, commitDetails, eventId]);

  const handleGenerate = async () => {
    if (busy) return;
    setBanner(null);
    setBusy('generate');
    try {
      const current = detailsRef.current;
      const updated = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}/generate`, {
        method: 'POST',
        body: JSON.stringify({ version: current.event.version }),
      });
      clearPending();
      setSaveStates({});
      commitDetails(updated);
    } catch (error) {
      const info = errorText(error, 'Не удалось выполнить генерацию. Повторите попытку.');
      setBanner({ tone: 'danger', text: info.text, reasons: info.reasons });
    } finally {
      setBusy(null);
    }
  };

  const handleRegenerate = async (streamId: string) => {
    if (busy || regenerating) return;
    const stream = detailsRef.current.streams.find((item) => item.id === streamId);
    if (!stream) return;
    clearPending(streamId);
    setSaveStates((prev) => {
      const next = { ...prev };
      delete next[streamId];
      return next;
    });
    setBanner(null);
    setRegenerating(streamId);
    try {
      const updated = await apiRequest<EventDetailsDto>(
        `/api/events/${encodeURIComponent(eventId)}/streams/${encodeURIComponent(streamId)}/regenerate`,
        { method: 'POST', body: JSON.stringify({ version: stream.version }) },
      );
      applyServerDetails(updated);
      setToast('Черновик перегенерирован');
    } catch (error) {
      const info = errorText(error, 'Не удалось перегенерировать поток. Повторите попытку.');
      setBanner({ tone: 'danger', text: info.text, reasons: info.reasons });
    } finally {
      setRegenerating(null);
    }
  };

  const handleConfirm = async () => {
    if (confirming) return;
    setConfirming(true);
    setBanner(null);
    try {
      const current = detailsRef.current;
      const updated = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ version: current.event.version }),
      });
      commitDetails(updated);
      setDialogOpen(false);
      setToast('Отправка подтверждена');
      try {
        sessionStorage.setItem('lp-toast', 'Отправка подтверждена');
      } catch {
        // sessionStorage недоступен — тост покажется только на этом экране
      }
      redirectTimerRef.current = setTimeout(() => {
        router.push('/events');
      }, 900);
    } catch (error) {
      setDialogOpen(false);
      if (error instanceof ApiError && error.code === 'CONFIRMATION_BLOCKED') {
        setBanner({
          tone: 'danger',
          text: 'Подтверждение недоступно: обнаружены блокирующие причины. Исправьте черновики и повторите проверку.',
          reasons: error.reasons,
        });
        try {
          const fresh = await apiRequest<EventDetailsDto>(`/api/events/${encodeURIComponent(eventId)}`);
          clearPending();
          setSaveStates({});
          commitDetails(fresh);
        } catch {
          // Баннер с причинами уже показан
        }
      } else {
        const info = errorText(error, 'Не удалось подтвердить отправку. Повторите попытку.');
        setBanner({ tone: 'danger', text: info.text, reasons: info.reasons });
      }
    } finally {
      setConfirming(false);
    }
  };

  const handleInsertFact = (streamId: string, factId: string) => {
    const stream = detailsRef.current.streams.find((item) => item.id === streamId);
    if (!stream) return;
    const useSubject = stream.channel === 'EMAIL' && activeEditorRef.current === 'subject';
    const handle = useSubject ? subjectEditorsRef.current.get(streamId) : bodyEditorsRef.current.get(streamId);
    handle?.insertToken(factId);
  };

  const status = details.event.status;
  const editable = canEditStreams(status) && busy === null && !confirming;
  const savingAny = Object.values(saveStates).some((state) => state === 'saving');
  const saveErrorAny = Object.values(saveStates).some((state) => state === 'error');
  const includeSuppliers = details.event.termCode !== 'H2';
  const factLabels = useMemo(() => factLabelMap(details.facts), [details.facts]);

  const firstBlockReason =
    details.streams.flatMap((stream) => stream.blockReasons).find((reason) => Boolean(reason)) ??
    details.recipients.flatMap((recipient) => recipient.blockReasons).find((reason) => Boolean(reason)) ??
    null;

  const confirmDisabledReason = ((): string | null => {
    if (status === 'confirmed') return 'Событие уже подтверждено — повторное подтверждение и изменения недоступны';
    if (status === 'cancelled') return 'Событие отменено — подтверждение недоступно';
    if (status === 'generating') return 'Дождитесь завершения генерации';
    if (busy === 'generate') return 'Дождитесь завершения генерации';
    if (busy === 'refresh') return 'Дождитесь обновления данных';
    if (confirming) return 'Подтверждение отправляется…';
    if (status === 'draft') return 'Черновики ещё не сформированы — выполните генерацию';
    if (status === 'error') return 'Событие в статусе ошибки — повторите генерацию';
    if (savingAny) return 'Дождитесь сохранения изменений';
    if (saveErrorAny) return 'Есть несохранённые изменения — исправьте ошибку сохранения или обновите данные';
    if (status === 'blocked') {
      return firstBlockReason
        ? `Подтверждение заблокировано: ${firstBlockReason}`
        : 'Подтверждение заблокировано: устраните причины блокировки';
    }
    if (status !== 'on_review') return 'Подтверждение доступно только для статуса «На проверке»';
    if (details.streams.length === 0) return 'Черновики потоков не сформированы';
    if (details.streams.some((stream) => stream.status !== 'draft')) {
      return 'Не все потоки прошли проверку';
    }
    return null;
  })();

  const failure = details.event.failure;
  const readOnly = status === 'confirmed' || status === 'cancelled';
  const showWizard = busy !== 'generate' && status !== 'draft' && status !== 'error' && status !== 'generating';
  const stageStates = computeStageStates(details, busy);

  const handleBack = () => {
    if (readOnly) router.push('/events');
    else router.push(`/events/new?eventId=${encodeURIComponent(eventId)}`);
  };

  const driverStream = details.streams.find((stream) => stream.audience === 'DRIVER') ?? null;
  const supplierStream = details.streams.find((stream) => stream.audience === 'SUPPLIER') ?? null;

  const renderStreamCard = (stream: StreamDto) => {
    const streamEditable = editable && stream.status !== 'generating';
    const saveState = saveStates[stream.id];
    const isRegenerating = regenerating === stream.id;
    const anyBusy = busy !== null || regenerating !== null || confirming;
    const regenerateDisabled = !canEditStreams(status) || anyBusy || saveState === 'saving' || isRegenerating;
    return (
      <StreamCard
        key={stream.id}
        stream={stream}
        facts={details.facts}
        factLabels={factLabels}
        recipients={details.recipients}
        templateSignature={templateSignature}
        mode="edit"
        editable={streamEditable}
        saveState={saveState}
        isRegenerating={isRegenerating}
        regenerateDisabled={regenerateDisabled}
        regenerateTitle={
          !canEditStreams(status)
            ? 'Перегенерация недоступна в этом статусе'
            : saveState === 'saving'
              ? 'Дождитесь сохранения изменений'
              : undefined
        }
        onRegenerate={() => void handleRegenerate(stream.id)}
        onChangeBody={(doc) => queueStreamPatch(stream.id, { bodyDoc: doc })}
        onChangeSubject={(doc) => queueStreamPatch(stream.id, { subjectDoc: doc })}
        onInsertFact={(factId) => handleInsertFact(stream.id, factId)}
        registerBodyEditor={(handle) => {
          if (handle) bodyEditorsRef.current.set(stream.id, handle);
          else bodyEditorsRef.current.delete(stream.id);
        }}
        onFocusSubject={() => {
          activeEditorRef.current = 'subject';
        }}
        onFocusBody={() => {
          activeEditorRef.current = 'body';
        }}
      />
    );
  };

  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page">
        <div className="wizard-header">
          <div>
            <h1 className="page-title">Проверка и подтверждение</h1>
            <p className="page-subtitle">
              Шаг 2 из 2. Проверьте данные WMS, получателей и черновики сообщений. Тексты можно править, цифры и номера защищены.
            </p>
          </div>
          <nav aria-label="Этапы мастера">
            <ol className="stepper">
              <li className={`stepper__item ${readOnly ? '' : 'stepper__item--done'}`}>
                {readOnly ? (
                  'Шаг 1: Настройка уведомления'
                ) : (
                  <Link href={`/events/new?eventId=${encodeURIComponent(eventId)}`}>
                    Шаг 1: Настройка уведомления
                  </Link>
                )}
              </li>
              <li className="stepper__sep" aria-hidden="true">
                →
              </li>
              <li className="stepper__item stepper__item--active" aria-current="step">
                Шаг 2: Проверка и подтверждение
              </li>
            </ol>
          </nav>
          <ProcessingStages states={stageStates} />
        </div>

        {banner ? (
          <div className={`alert alert--${banner.tone}`} role="alert" style={{ marginBottom: 16 }}>
            <AlertTriangle size={18} aria-hidden="true" />
            <div style={{ flex: 1 }}>
              <div className="alert__title">{banner.text}</div>
              {banner.reasons && banner.reasons.length > 0 ? (
                <ul className="checks-list" style={{ marginTop: 6 }}>
                  {banner.reasons.map((reason, index) => (
                    <li key={index}>{reason}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => void refreshDetails()} disabled={busy !== null}>
              Обновить данные
            </button>
          </div>
        ) : null}

        {readOnly ? (
          <div className={`alert ${status === 'confirmed' ? 'alert--success' : 'alert--warning'}`} role="status" style={{ marginBottom: 16 }}>
            {status === 'confirmed' ? <CheckCircle2 size={18} aria-hidden="true" /> : <Clock size={18} aria-hidden="true" />}
            <div>
              <div className="alert__title">
                {status === 'confirmed'
                  ? 'Событие подтверждено. Изменения, перегенерация и отмена недоступны.'
                  : 'Событие отменено. Данные доступны только для просмотра.'}
              </div>
              <div className="small">
                {status === 'confirmed' && details.event.confirmedAt
                  ? `Подтверждено: ${formatMoscowDateTimeLong(new Date(details.event.confirmedAt))}.`
                  : status === 'cancelled' && details.event.cancelledAt
                    ? `Отменено: ${formatMoscowDateTimeLong(new Date(details.event.cancelledAt))}.`
                    : ''}
              </div>
            </div>
          </div>
        ) : null}

        <section className="panel" aria-labelledby="event-context-title">
          <div className="panel__header">
            <h2 id="event-context-title" className="panel__title">
              Событие
            </h2>
            <EventStatusBadgeView status={status} />
          </div>
          <div className="context-grid">
            <div className="context-item">
              <div className="context-item__label">Объект</div>
              <div className="context-item__value">{details.event.objectName}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Тип события</div>
              <div className="context-item__value">{eventTypeLabel(details.event.eventType)}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Дата и время события</div>
              <div className="context-item__value">{formatMoscowDateTimeLong(new Date(details.event.eventAt))}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Срок устранения</div>
              <div className="context-item__value">{termLabel(details.event.termCode)}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Срок готовности</div>
              <div className="context-item__value">
                {details.event.termCode === 'OVER_48'
                  ? 'Точный срок сообщим дополнительно'
                  : details.event.deadlineAt
                    ? formatMoscowDateTimeLong(new Date(details.event.deadlineAt))
                    : '—'}
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Контакт для вопросов</div>
              <div className="context-item__value">
                {details.event.contactName}
                <div className="small text-secondary">{details.event.contactPhone}</div>
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Автор</div>
              <div className="context-item__value">
                {details.event.authorName}
                <div className="small text-secondary">{details.event.authorRole}</div>
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Создано</div>
              <div className="context-item__value">{formatMoscowDateTimeLong(new Date(details.event.createdAt))}</div>
            </div>
          </div>
          <div className="context-description">{details.event.description}</div>
        </section>

        {busy === 'generate' ? (
          <div style={{ marginTop: 16 }}>
            <GenerationProgress phase="generating" />
          </div>
        ) : null}

        {status === 'generating' && busy !== 'generate' ? (
          <div style={{ marginTop: 16 }} className="stack">
            <GenerationProgress phase="generating" />
            <div className="row">
              <button type="button" className="btn btn--secondary" onClick={() => void refreshDetails()} disabled={busy !== null}>
                {busy === 'refresh' ? <span className="spinner" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                Обновить состояние
              </button>
            </div>
          </div>
        ) : null}

        {status === 'draft' && busy !== 'generate' ? (
          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="draft-title">
            <h2 id="draft-title" className="section-title">
              Черновики ещё не сформированы
            </h2>
            <p className="muted" style={{ marginBottom: 14 }}>
              Событие сохранено как черновик. Чтобы получить данные WMS и подготовить сообщения, запустите генерацию.
            </p>
            <div className="row">
              <button type="button" className="btn btn--primary" onClick={() => void handleGenerate()} disabled={busy !== null}>
                <RefreshCw size={16} aria-hidden="true" />
                Получить данные и сгенерировать
              </button>
              <button type="button" className="btn btn--secondary" onClick={handleBack}>
                <ArrowLeft size={16} aria-hidden="true" />
                К редактированию события
              </button>
            </div>
          </section>
        ) : null}

        {status === 'error' && busy !== 'generate' ? (
          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="error-title">
            <div className="alert alert--danger" role="alert">
              <CircleAlert size={20} aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <h2 id="error-title" className="alert__title">
                  {failure?.stage === 'wms' ? 'Демо-WMS недоступна: черновики не сформированы' : 'Ошибка генерации черновиков'}
                </h2>
                <p style={{ marginTop: 4 }}>{failure?.message ?? 'Не удалось подготовить черновики сообщений. Попробуйте повторить генерацию.'}</p>
                {failure ? (
                  <p className="small" style={{ marginTop: 4 }}>
                    Время попытки: {formatMoscowDateTime(new Date(failure.at))} (МСК). Код: {failure.code}.
                  </p>
                ) : null}
              </div>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <button type="button" className="btn btn--primary" onClick={() => void handleGenerate()} disabled={busy !== null}>
                {busy === 'generate' ? <span className="spinner" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                Повторить
              </button>
              <button type="button" className="btn btn--secondary" onClick={handleBack}>
                <ArrowLeft size={16} aria-hidden="true" />
                Назад
              </button>
            </div>
          </section>
        ) : null}

        {showWizard ? (
          <>
            <WmsPanel snapshot={details.snapshot} includeSuppliers={includeSuppliers} />

            {details.streams.length === 0 ? (
              <div className="alert alert--warning" style={{ marginTop: 16 }} role="status">
                <AlertTriangle size={18} aria-hidden="true" />
                <span>Потоки сообщений не сформированы. Запустите генерацию повторно.</span>
              </div>
            ) : (
              <div className="review-grid">
                {driverStream ? (
                  renderStreamCard(driverStream)
                ) : (
                  <article className="stream-card stream-card--driver">
                    <div className="alert alert--danger" role="alert">
                      <AlertTriangle size={18} aria-hidden="true" />
                      <span>Поток «Водители — SMS» не сформирован.</span>
                    </div>
                  </article>
                )}
                {includeSuppliers ? (
                  supplierStream ? (
                    renderStreamCard(supplierStream)
                  ) : (
                    <article className="stream-card stream-card--supplier">
                      <div className="alert alert--danger" role="alert">
                        <AlertTriangle size={18} aria-hidden="true" />
                        <span>Поток «Поставщики — Email» не сформирован.</span>
                      </div>
                    </article>
                  )
                ) : (
                  <aside className="panel panel--subtle" aria-label="Поток поставщиков">
                    <div className="panel__header">
                      <h2 className="panel__title">
                        <Users size={18} aria-hidden="true" />
                        Поставщики — Email
                      </h2>
                      <span className="badge badge--neutral">Не формируется</span>
                    </div>
                    <div className="alert alert--info">
                      <Lock size={18} aria-hidden="true" />
                      <span>Поставщикам рассылка не предусмотрена для этого срока.</span>
                    </div>
                    <p className="small muted" style={{ marginTop: 10 }}>
                      Для срока «До 2 часов» поток поставщиков не создаётся: письма и получатели-поставщики отсутствуют.
                    </p>
                  </aside>
                )}
              </div>
            )}
          </>
        ) : null}

        <div className="review-bottom-bar" role="region" aria-label="Действия с событием">
          <div className="review-bottom-bar__inner">
            <button type="button" className="btn btn--secondary" onClick={handleBack} disabled={confirming}>
              <ArrowLeft size={16} aria-hidden="true" />
              Назад
            </button>
            {confirmDisabledReason ? (
              <span className="review-bottom-bar__reason" id="confirm-reason">
                {confirmDisabledReason}
              </span>
            ) : (
              <span className="review-bottom-bar__reason" id="confirm-reason">
                Все потоки проверены — можно подтвердить отправку.
              </span>
            )}
            <div className="review-bottom-bar__actions">
              <button
                ref={confirmTriggerRef}
                type="button"
                className="btn btn--primary"
                onClick={() => setDialogOpen(true)}
                disabled={confirmDisabledReason !== null}
                aria-describedby="confirm-reason"
              >
                <CheckCircle2 size={18} aria-hidden="true" />
                Подтвердить отправку
              </button>
            </div>
          </div>
        </div>
      </main>

      <ConfirmDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onConfirm={() => void handleConfirm()}
        submitting={confirming}
        returnFocusRef={confirmTriggerRef}
      />
      <Toast message={toast} onClose={() => setToast(null)} />
    </>
  );
}

function EventStatusBadgeView({ status }: { status: EventDetailsDto['event']['status'] }) {
  return <EventStatusBadge status={status} />;
}
