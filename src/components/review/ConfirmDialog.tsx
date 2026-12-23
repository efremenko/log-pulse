'use client';

import type { RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  submitting,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  submitting: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog-content"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            const target = returnFocusRef?.current;
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          <Dialog.Title className="dialog-title">Подтвердить отправку?</Dialog.Title>
          <div className="dialog-actions">
            <Dialog.Close asChild>
              <button type="button" className="btn btn--secondary" disabled={submitting}>
                Отмена
              </button>
            </Dialog.Close>
            <button type="button" className="btn btn--primary" onClick={onConfirm} disabled={submitting}>
              {submitting ? <span className="spinner" aria-hidden="true" /> : null}
              Подтвердить отправку
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
