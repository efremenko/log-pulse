// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '@/components/review/ConfirmDialog';

function setup(overrides: Partial<{ open: boolean; submitting: boolean }> = {}) {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn();
  const open = overrides.open ?? true;
  const utils = render(
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
      submitting={overrides.submitting ?? false}
    />,
  );
  return { ...utils, onOpenChange, onConfirm };
}

describe('ConfirmDialog: модальное окно подтверждения', () => {
  it('содержит только заголовок «Подтвердить отправку?» и две кнопки — без сводок, предупреждений и чекбоксов', () => {
    setup();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Подтвердить отправку?' })).toBeInTheDocument();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Отмена', 'Подтвердить отправку']);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    // Внутри окна нет никакого дополнительного текста, кроме заголовка и подписей кнопок.
    const text = (dialog.textContent ?? '').replace(/\s+/g, '');
    expect(text).toBe('Подтвердитьотправку?ОтменаПодтвердитьотправку');
    expect(dialog).not.toHaveAttribute('aria-describedby');
  });

  it('«Отмена» вызывает onOpenChange(false); «Подтвердить отправку» вызывает onConfirm', async () => {
    const { onOpenChange, onConfirm } = setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Подтвердить отправку' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('Escape закрывает окно, когда запрос не отправляется', () => {
    const { onOpenChange } = setup();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('во время submitting обе кнопки disabled, клики и Escape не срабатывают', async () => {
    const { onOpenChange, onConfirm } = setup({ submitting: true });
    const user = userEvent.setup();
    const confirm = screen.getByRole('button', { name: /Подтвердить отправку/ });
    const cancel = screen.getByRole('button', { name: 'Отмена' });
    expect(confirm).toBeDisabled();
    expect(cancel).toBeDisabled();
    expect(confirm.querySelector('.spinner')).toBeTruthy();

    await user.click(confirm);
    await user.click(cancel);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('в закрытом состоянии окно не отображается', () => {
    setup({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
