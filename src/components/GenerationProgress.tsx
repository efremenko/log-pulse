'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, CircleAlert, LoaderCircle } from 'lucide-react';

export type GenerationPhase = 'saving' | 'wms' | 'generating';

export const WORKFLOW_STAGES = [
  { key: 'save', label: 'Сохранение события' },
  { key: 'wms', label: 'Запрос данных WMS' },
  { key: 'anonymize', label: 'Обезличивание' },
  { key: 'generate', label: 'Генерация' },
  { key: 'check', label: 'Проверка фактов' },
] as const;

export type StageState = 'success' | 'failure' | 'active' | 'pending';

export function GenerationProgress({
  phase,
  title = 'Идёт генерация черновиков',
}: {
  phase: GenerationPhase;
  title?: string;
}) {
  const [cycle, setCycle] = useState(2);

  useEffect(() => {
    if (phase !== 'generating') return;
    const timer = setInterval(() => {
      setCycle((value) => (value >= 4 ? 2 : value + 1));
    }, 550);
    return () => clearInterval(timer);
  }, [phase]);

  const activeIndex = phase === 'saving' ? 0 : phase === 'wms' ? 1 : cycle;

  return (
    <div className="panel panel--subtle" role="status" aria-live="polite">
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="spinner" aria-hidden="true" />
        <strong>{title}</strong>
      </div>
      <div className="progress-steps">
        {WORKFLOW_STAGES.map((step, index) => (
          <span key={step.key} style={{ display: 'contents' }}>
            <span className={`progress-step${index === activeIndex ? ' progress-step--active' : ''}`}>
              <span className="progress-step__dot" aria-hidden="true" />
              {step.label}
            </span>
            {index < WORKFLOW_STAGES.length - 1 ? (
              <span className="progress-arrow" aria-hidden="true">
                →
              </span>
            ) : null}
          </span>
        ))}
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>
        Этапы: обезличивание → генерация → проверка. Пожалуйста, не закрывайте страницу.
      </p>
    </div>
  );
}

/** Прохождение всех этапов работы на шаге 2: успех, ошибка, активный или ожидающий этап. */
export function ProcessingStages({ states }: { states: StageState[] }) {
  return (
    <ol className="stages-list" aria-label="Прохождение этапов обработки">
      {WORKFLOW_STAGES.map((stage, index) => {
        const state = states[index] ?? 'pending';
        const stateLabel =
          state === 'success'
            ? 'выполнено'
            : state === 'failure'
              ? 'ошибка'
              : state === 'active'
                ? 'в процессе'
                : 'ожидает';
        return (
          <li
            key={stage.key}
            className={`stage-item stage-item--${state}`}
            data-stage={stage.key}
            data-state={state}
            aria-label={`${stage.label}: ${stateLabel}`}
          >
            {state === 'success' ? (
              <CheckCircle2 size={15} aria-hidden="true" />
            ) : state === 'failure' ? (
              <CircleAlert size={15} aria-hidden="true" />
            ) : state === 'active' ? (
              <LoaderCircle size={15} aria-hidden="true" className="stage-item__spin" />
            ) : (
              <Circle size={15} aria-hidden="true" />
            )}
            <span>{stage.label}</span>
            <span className="stage-item__state">{stateLabel}</span>
          </li>
        );
      })}
    </ol>
  );
}
