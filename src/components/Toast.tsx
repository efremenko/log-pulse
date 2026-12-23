'use client';

import { useEffect } from 'react';
import { CircleCheck } from 'lucide-react';

export function Toast({
  message,
  onClose,
  durationMs = 5000,
}: {
  message: string | null;
  onClose: () => void;
  durationMs?: number;
}) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(onClose, durationMs);
    return () => clearTimeout(timer);
  }, [message, onClose, durationMs]);

  return (
    <div className="toast" role="status" aria-live="polite" hidden={!message}>
      <CircleCheck size={18} aria-hidden="true" />
      <span>{message}</span>
      {message ? (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Скрыть уведомление">
          Скрыть
        </button>
      ) : null}
    </div>
  );
}
