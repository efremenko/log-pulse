// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FactDto, StreamDto } from '@/application/dto';
import { ProcessingStages, WORKFLOW_STAGES, type StageState } from '@/components/GenerationProgress';
import { FactsPanel, factIssuesFor } from '@/components/review/FactsPanel';
import type { ValidationIssue } from '@/domain/validation';

const FACTS: FactDto[] = [
  {
    id: 'f-optional',
    key: 'contact_name',
    kind: 'text',
    label: 'Контактное лицо',
    value: 'Группа поддержки',
    requiredFor: [],
    optionalFor: ['DRIVER'],
  },
  {
    id: 'f-object',
    key: 'object_name',
    kind: 'text',
    label: 'Объект',
    value: 'Южные ворота',
    requiredFor: ['DRIVER'],
    optionalFor: [],
  },
  {
    id: 'f-phone',
    key: 'contact_phone',
    kind: 'phone',
    label: 'Телефон для вопросов',
    value: '+7 123 123-45-67',
    requiredFor: ['DRIVER'],
    optionalFor: [],
  },
];

function driverStream(overrides: Partial<StreamDto> = {}): StreamDto {
  return {
    id: 's-driver',
    eventId: 'e-1',
    audience: 'DRIVER',
    channel: 'SMS',
    status: 'draft',
    version: 1,
    templateKey: 'DRIVER:IT_OUTAGE:H4:v2',
    subjectDoc: null,
    bodyDoc: {
      nodes: [
        { type: 'text', text: 'Южные ворота: отгрузка до 14:00. ' },
        { type: 'token', factId: 'f-phone' },
        { type: 'text', text: '.' },
      ],
    },
    finalSubject: null,
    finalText: 'Южные ворота: отгрузка до 14:00. +7 123 123-45-67.',
    smsLength: 50,
    smsSegments: 1,
    validation: { valid: false, issues: [], smsStatus: 'ok' },
    blockReasons: [],
    llmUsed: true,
    fallbackReason: null,
    edited: false,
    errorMessage: null,
    updatedAt: '2026-03-10T07:05:00.000Z',
    ...overrides,
  };
}

const ISSUES: ValidationIssue[] = [
  { code: 'DIGIT_IN_TEXT', message: 'Обнаружены незащищённые цифры: «5»', factKey: 'object_name', scope: 'body' },
  { code: 'REQUIRED_FACT_MISSING', message: 'Потерян обязательный факт: Объект', factKey: 'object_name', scope: 'body' },
  { code: 'FOREIGN_TOKEN', message: 'Ошибка темы: не относится к факту', factKey: 'contact_phone', scope: 'subject' },
  { code: 'FOREIGN_TOKEN', message: 'Чужой факт', factKey: 'affected_supplies', scope: 'body' },
];

describe('FactsPanel: обязательные факты сверху, «Вставить» только у опциональных, ошибки у факта', () => {
  it('сортирует обязательные факты перед опциональными, сохраняя порядок внутри групп', () => {
    const { container } = render(
      <FactsPanel facts={FACTS} stream={driverStream()} editable issues={[]} onInsert={() => undefined} />,
    );
    const labels = Array.from(container.querySelectorAll('.fact-item .fact-item__label > span:first-child')).map(
      (el) => el.textContent,
    );
    expect(labels).toEqual(['Объект', 'Телефон для вопросов', 'Контактное лицо']);
    const items = Array.from(container.querySelectorAll('.fact-item'));
    expect(items[0]!.textContent).toContain('обязателен');
    expect(items[2]!.textContent).toContain('опционален');
  });

  it('кнопка «Вставить» есть только у опциональных фактов и передаёт его id', async () => {
    const user = userEvent.setup();
    const onInsert = vi.fn();
    render(<FactsPanel facts={FACTS} stream={driverStream()} editable issues={[]} onInsert={onInsert} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Вставить факт «Контактное лицо»');
    await user.click(buttons[0]!);
    expect(onInsert).toHaveBeenCalledWith('f-optional');
    // У обязательных фактов кнопки нет.
    expect(screen.queryByRole('button', { name: /Вставить факт «Объект»/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Вставить факт «Телефон для вопросов»/ })).not.toBeInTheDocument();
  });

  it('опциональный факт: кнопка «Вставить» неактивна, если факт уже вставлен', () => {
    const withOptional = driverStream({
      bodyDoc: {
        nodes: [
          { type: 'token', factId: 'f-object' },
          { type: 'text', text: '. ' },
          { type: 'token', factId: 'f-optional' },
          { type: 'text', text: '. ' },
          { type: 'token', factId: 'f-phone' },
          { type: 'text', text: '.' },
        ],
      },
    });
    render(<FactsPanel facts={FACTS} stream={withOptional} editable issues={[]} onInsert={() => undefined} />);
    const button = screen.getByRole('button', { name: 'Вставить факт «Контактное лицо»' });
    expect(button).toBeDisabled();
  });

  it('ошибки по факту показываются у самого факта; ошибки темы и чужих фактов сюда не попадают', () => {
    const { container } = render(
      <FactsPanel facts={FACTS} stream={driverStream()} editable issues={ISSUES} onInsert={() => undefined} />,
    );
    const items = Array.from(container.querySelectorAll('.fact-item'));
    const objectItem = items.find((el) => el.textContent?.includes('Объект'))!;
    expect(within(objectItem as HTMLElement).getByRole('alert')).toHaveTextContent(
      'Обнаружены незащищённые цифры: «5»',
    );
    expect(within(objectItem as HTMLElement).getByRole('alert')).toHaveTextContent(
      'Потерян обязательный факт: Объект',
    );
    const phoneItem = items.find((el) => el.textContent?.includes('Телефон для вопросов'))!;
    expect(within(phoneItem as HTMLElement).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Ошибка темы: не относится к факту')).not.toBeInTheDocument();
    expect(screen.queryByText('Чужой факт')).not.toBeInTheDocument();
  });

  it('у отсутствующего обязательного факта нет кнопки «Вставить»: восстановление только через перегенерацию', () => {
    const { container } = render(
      <FactsPanel
        facts={FACTS}
        stream={driverStream({ bodyDoc: { nodes: [{ type: 'token', factId: 'f-phone' }] } })}
        editable
        issues={[]}
        onInsert={() => undefined}
      />,
    );
    const objectItem = Array.from(container.querySelectorAll('.fact-item')).find((el) =>
      el.textContent?.includes('Объект'),
    ) as HTMLElement;
    expect(within(objectItem).getByText('не вставлен — обязателен для потока')).toBeInTheDocument();
    expect(within(objectItem).queryByRole('button')).not.toBeInTheDocument();
    expect(objectItem.className).toContain('fact-item--missing');
  });

  it('factIssuesFor оставляет только body-ошибки нужного факта', () => {
    expect(factIssuesFor(ISSUES, 'object_name').map((i) => i.code)).toEqual([
      'DIGIT_IN_TEXT',
      'REQUIRED_FACT_MISSING',
    ]);
    expect(factIssuesFor(ISSUES, 'contact_phone')).toEqual([]);
    expect(factIssuesFor(ISSUES, 'affected_supplies')).toHaveLength(1);
  });
});

describe('ProcessingStages: прохождение всех пяти этапов работы под названиями шагов', () => {
  it('показывает все 5 этапов с понятными названиями в фиксированном порядке', () => {
    const states: StageState[] = ['success', 'success', 'success', 'success', 'success'];
    const { container } = render(<ProcessingStages states={states} />);
    const items = Array.from(container.querySelectorAll('.stage-item'));
    expect(items).toHaveLength(5);
    expect(items.map((el) => el.getAttribute('data-stage'))).toEqual(WORKFLOW_STAGES.map((s) => s.key));
    expect(items.map((el) => el.querySelector('span')?.textContent)).toEqual(WORKFLOW_STAGES.map((s) => s.label));
    expect(items.every((el) => el.getAttribute('data-state') === 'success')).toBe(true);
    expect(items.every((el) => el.className.includes('stage-item--success'))).toBe(true);
    expect(screen.getByRole('list', { name: 'Прохождение этапов обработки' })).toBeInTheDocument();
  });

  it('различает успех, неуспех, активный и ожидающий этапы', () => {
    const { container } = render(<ProcessingStages states={['success', 'failure', 'active', 'pending', 'success']} />);
    const items = Array.from(container.querySelectorAll('.stage-item'));
    expect(items.map((el) => el.getAttribute('data-state'))).toEqual([
      'success',
      'failure',
      'active',
      'pending',
      'success',
    ]);
    expect(items[1]!.className).toContain('stage-item--failure');
    expect(items[2]!.className).toContain('stage-item--active');
    expect(items[2]!.textContent).toContain('в процессе');
    expect(items[1]!.textContent).toContain('ошибка');
    expect(items[0]!.textContent).toContain('выполнено');
    expect(items[3]!.textContent).toContain('ожидает');
    // Недостающие состояния считаются ожидающими и не ломают рендер.
    const { container: short } = render(<ProcessingStages states={['success']} />);
    expect(short.querySelectorAll('.stage-item')).toHaveLength(5);
    expect(short.querySelectorAll('.stage-item[data-state="pending"]')).toHaveLength(4);
  });
});
