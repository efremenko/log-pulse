// @vitest-environment jsdom
import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ProtectedEditor, type ProtectedEditorHandle } from '@/components/ProtectedEditor';
import type { EditorDoc } from '@/domain/editor';

const factLabels = {
  'fact-date': 'дата события',
  'fact-phone': 'телефон',
  'fact-address': 'адрес',
};

const initialDoc: EditorDoc = {
  nodes: [
    { type: 'text', text: 'Уважаемые партнёры! ' },
    { type: 'token', factId: 'fact-date' },
    { type: 'text', text: ' приёмка ограничена.' },
  ],
};

function setup(overrides: Partial<{ value: EditorDoc; disabled: boolean; multiline: boolean }> = {}) {
  const onChange = vi.fn();
  const ref = createRef<ProtectedEditorHandle>();
  const value = overrides.value ?? initialDoc;
  const utils = render(
    <ProtectedEditor
      ref={ref}
      id="sms-body"
      label="Текст SMS"
      value={value}
      onChange={onChange}
      factLabels={factLabels}
      disabled={overrides.disabled}
      multiline={overrides.multiline}
    />,
  );
  const editor = screen.getByRole('textbox', { name: 'Текст SMS' });
  return { ...utils, editor, onChange, ref };
}

function fireBeforeInput(el: HTMLElement, init: { inputType: string; data?: string }): boolean {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: init.inputType,
    data: init.data ?? null,
  });
  fireEvent(el, event);
  return !event.defaultPrevented;
}

function placeCaretAtEnd(el: HTMLElement): void {
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('ProtectedEditor: защита цифр и токенов', () => {
  it('отображает подпись «Цифры и номера защищены», текст и защищённые факты отдельными неделимыми чипами', () => {
    const { editor } = setup();
    expect(screen.getByText('Цифры и номера защищены')).toBeInTheDocument();
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(editor).toHaveAttribute('role', 'textbox');
    expect(editor).toHaveAttribute('aria-label', 'Текст SMS');
    expect(editor).toHaveAttribute('aria-multiline', 'true');
    expect(editor).toHaveAccessibleDescription(/Цифры и номера защищены/);
    const chip = editor.querySelector<HTMLElement>('[data-fact-id="fact-date"]')!;
    expect(chip).toBeTruthy();
    expect(chip.getAttribute('contenteditable')).toBe('false');
    expect(chip.textContent).toContain('дата события');
    expect(editor.textContent).toContain('Уважаемые партнёры!');
    expect(editor.textContent).toContain('приёмка ограничена.');
  });

  it('блокирует ввод ASCII- и Unicode-цифр на keydown и показывает подсказку', async () => {
    const { editor } = setup();
    // Обычная буква не блокируется.
    const allowed = fireEvent.keyDown(editor, { key: 'а' });
    expect(allowed).toBe(true);

    for (const key of ['0', '5', '9', '٥', '٣', '१']) {
      const notPrevented = fireEvent.keyDown(editor, { key });
      expect(notPrevented, `клавиша ${key} должна быть заблокирована`).toBe(false);
    }
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Цифры и номера защищены');
    expect(editor).toHaveAttribute('aria-describedby', expect.stringContaining('sms-body-hint'));
  });

  it('блокирует ввод цифр на beforeinput (включая вставку и замену)', () => {
    const { editor, onChange } = setup();
    const insertDigit = fireBeforeInput(editor, { inputType: 'insertText', data: '7' });
    expect(insertDigit).toBe(false);
    const insertCombo = fireBeforeInput(editor, { inputType: 'insertCompositionText', data: '12' });
    expect(insertCombo).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Цифры и номера защищены');
    expect(onChange).not.toHaveBeenCalled();

    // Буквенный beforeinput не блокируется компонентом (реальную вставку делает браузер).
    const insertLetter = fireBeforeInput(editor, { inputType: 'insertText', data: 'а' });
    expect(insertLetter).toBe(true);
  });

  it('блокирует вставку и drop текста с цифрами; чистый текст вставляется через onChange', () => {
    const { editor, onChange } = setup();
    placeCaretAtEnd(editor);

    const pasteDigits = fireEvent.paste(editor, {
      clipboardData: { getData: () => 'Код 123' },
    });
    expect(pasteDigits).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Цифры и номера защищены');
    expect(onChange).not.toHaveBeenCalled();

    const pasteUnicodeDigits = fireEvent.paste(editor, {
      clipboardData: { getData: () => 'Телефон ٩٨٧' },
    });
    expect(pasteUnicodeDigits).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    const dropDigits = fireEvent.drop(editor, {
      dataTransfer: { getData: () => '42' },
    });
    expect(dropDigits).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    const pastePlain = fireEvent.paste(editor, {
      clipboardData: { getData: () => ' Дополнительно.' },
    });
    expect(pastePlain).toBe(false); // компонент всегда сам вставляет очищенный текст
    expect(onChange).toHaveBeenCalledTimes(1);
    const emitted = onChange.mock.calls[0]![0] as EditorDoc;
    const flat = emitted.nodes.map((n) => (n.type === 'text' ? n.text : '[[TOKEN]]')).join('');
    expect(flat).toContain('Дополнительно.');
    expect(flat).not.toContain('123');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    onChange.mockClear();
    const dropPlain = fireEvent.drop(editor, {
      dataTransfer: { getData: () => ' Ещё текст.' },
    });
    expect(dropPlain).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('вставка токена через ref.insertToken(factId) добавляет неделимый чип и эмитит документ', async () => {
    const { editor, onChange, ref } = setup();
    placeCaretAtEnd(editor);
    let ok = false;
    // Вне React-обработчика ref доступен сразу после render.
    ok = ref.current!.insertToken('fact-phone');
    expect(ok).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    const doc = onChange.mock.calls[0]![0] as EditorDoc;
    expect(doc.nodes[doc.nodes.length - 1]).toEqual({ type: 'token', factId: 'fact-phone' });

    // Повторный вызов с тем же фактом допустим, пока курсор не внутри токена.
    ok = ref.current!.insertToken('fact-address');
    expect(ok).toBe(true);
    expect(editor.querySelectorAll('[data-fact-id]')).toHaveLength(3);
    expect(document.activeElement).toBe(editor);
  });

  it('не даёт удалить токен Backspace/Delete рядом с ним и вырезать/заменить выделение с токеном', () => {
    const { editor, onChange, ref } = setup();
    placeCaretAtEnd(editor);
    // Ставим курсор сразу после чипа-даты: ищем текстовый узел « приёмка...» и ставим offset 0.
    const dateChip = editor.querySelector<HTMLElement>('[data-fact-id="fact-date"]')!;
    const range = document.createRange();
    range.setStartAfter(dateChip);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const backspace = fireEvent.keyDown(editor, { key: 'Backspace' });
    expect(backspace).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Цифры и номера защищены');

    // Delete до токена (курсор перед чипом) тоже блокируется.
    range.setStartBefore(dateChip);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const del = fireEvent.keyDown(editor, { key: 'Delete' });
    expect(del).toBe(false);

    // Выделяем чип целиком и пытаемся вырезать.
    const chipRange = document.createRange();
    chipRange.selectNode(dateChip);
    selection.removeAllRanges();
    selection.addRange(chipRange);
    const cut = fireEvent.cut(editor);
    expect(cut).toBe(false);

    // Вставка текста поверх выделения с токеном блокируется.
    const pasteOverToken = fireEvent.paste(editor, {
      clipboardData: { getData: () => 'Замена' },
    });
    expect(pasteOverToken).toBe(false);

    // beforeinput deleteContentBackward при курсоре сразу после токена блокируется.
    range.setStartAfter(dateChip);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const beforeDelete = fireBeforeInput(editor, { inputType: 'deleteContentBackward' });
    expect(beforeDelete).toBe(false);

    // Вставка через API поверх выделения с токеном отклоняется.
    selection.removeAllRanges();
    selection.addRange(chipRange);
    expect(ref.current!.insertToken('fact-phone')).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(editor.querySelector('[data-fact-id="fact-date"]')).toBeTruthy();
  });

  it('в однострочном режиме Enter не вставляет перенос, а многострочная вставка превращается в пробел; в многострочном — перевод строки', () => {
    const single = setup({ multiline: false, value: { nodes: [{ type: 'text', text: 'Тема' }] } });
    expect(single.editor).toHaveAttribute('aria-multiline', 'false');
    placeCaretAtEnd(single.editor);
    const enter = fireEvent.keyDown(single.editor, { key: 'Enter' });
    expect(enter).toBe(false);
    expect(single.onChange).not.toHaveBeenCalled();

    // Вставка многострочного текста в однострочное поле превращает переносы в пробелы.
    fireEvent.paste(single.editor, { clipboardData: { getData: () => ' Первая\nВторая' } });
    expect(single.onChange).toHaveBeenCalledTimes(1);
    const singleDoc = single.onChange.mock.calls[0]![0] as EditorDoc;
    const singleText = singleDoc.nodes.map((n) => (n.type === 'text' ? n.text : '')).join('');
    expect(singleText).toContain('Первая Вторая');
    expect(singleText).not.toContain('\n');
    single.unmount();

    const multi = setup();
    placeCaretAtEnd(multi.editor);
    const enterMulti = fireEvent.keyDown(multi.editor, { key: 'Enter' });
    expect(enterMulti).toBe(false);
    expect(multi.onChange).toHaveBeenCalledTimes(1);
    const multiDoc = multi.onChange.mock.calls[0]![0] as EditorDoc;
    expect(multiDoc.nodes.some((n) => n.type === 'text' && n.text.includes('\n'))).toBe(true);
  });

  it('в disabled-режиме контент не редактируется, токены не вставляются, подсказка не появляется', async () => {
    const { editor, ref } = setup({ disabled: true });
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(editor).toHaveAttribute('aria-disabled', 'true');
    expect(ref.current!.insertToken('fact-phone')).toBe(false);
    const user = userEvent.setup();
    await user.click(editor);
    fireEvent.keyDown(editor, { key: '5' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
