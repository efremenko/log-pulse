// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  EventDetailsDto,
  EventSummaryDto,
  FactDto,
  RecipientDto,
  StreamDto,
} from '@/application/dto';

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: pushMock, prefetch: vi.fn() }),
  usePathname: () => '/events',
  useSearchParams: () => new URLSearchParams(),
}));

import { StreamCard } from '@/components/review/StreamCard';
import { EventCardScreen } from '@/components/EventCardScreen';
import { EventsScreen } from '@/components/EventsScreen';

const FACTS: FactDto[] = [
  {
    id: 'f-object',
    key: 'object_name',
    kind: 'text',
    label: 'Объект',
    value: 'Южные ворота',
    requiredFor: ['DRIVER', 'SUPPLIER'],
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
  {
    id: 'f-optional',
    key: 'contact_name',
    kind: 'text',
    label: 'Контактное лицо',
    value: 'Группа поддержки',
    requiredFor: [],
    optionalFor: ['DRIVER'],
  },
];

const FACT_LABELS: Record<string, string> = Object.fromEntries(FACTS.map((fact) => [fact.id, fact.label]));

function driverStream(overrides: Partial<StreamDto> = {}): StreamDto {
  return {
    id: 's-driver',
    eventId: 'e-1',
    audience: 'DRIVER',
    channel: 'SMS',
    status: 'draft',
    version: 1,
    templateKey: 'DRIVER:TECH_CRASH:H4:v2',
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
    validation: { valid: true, issues: [], smsStatus: 'ok' },
    blockReasons: [],
    llmUsed: true,
    fallbackReason: null,
    edited: false,
    errorMessage: null,
    updatedAt: '2026-03-10T07:05:00.000Z',
    ...overrides,
  };
}

function supplierStream(overrides: Partial<StreamDto> = {}): StreamDto {
  return {
    id: 's-supplier',
    eventId: 'e-1',
    audience: 'SUPPLIER',
    channel: 'EMAIL',
    status: 'draft',
    version: 1,
    templateKey: 'SUPPLIER:TECH_CRASH:H4:v2',
    subjectDoc: { nodes: [{ type: 'text', text: 'Перенос поставок' }] },
    bodyDoc: { nodes: [{ type: 'text', text: 'Уважаемые партнёры, планируется перенос.' }] },
    finalSubject: 'Перенос поставок',
    finalText: 'Уважаемые партнёры, планируется перенос.',
    smsLength: null,
    smsSegments: null,
    validation: { valid: true, issues: [], smsStatus: 'not_applicable' },
    blockReasons: [],
    llmUsed: true,
    fallbackReason: null,
    edited: false,
    errorMessage: null,
    updatedAt: '2026-03-10T07:05:00.000Z',
    ...overrides,
  };
}

function recipient(overrides: Partial<RecipientDto> = {}): RecipientDto {
  return {
    id: 'r-1',
    streamId: 's-driver',
    eventId: 'e-1',
    audience: 'DRIVER',
    channel: 'SMS',
    name: 'Петров П.',
    contact: '+7 900 000-00-00',
    linked: [{ kind: 'order', number: 'ORD-1' }],
    plannedTimes: ['2026-03-10T09:00:00.000Z'],
    status: 'OK',
    blockReasons: [],
    personalizedText: 'Южные ворота: отгрузка до 14:00. +7 900 000-00-00.',
    personalizedSubject: null,
    ...overrides,
  };
}

const SIGNATURE = 'С уважением,\nСЦ «Южные ворота»';

describe('StreamCard: режим просмотра (карточка события)', () => {
  it('не показывает кнопки правки и перегенерации, выводит текст готовым значением', () => {
    render(
      <StreamCard
        stream={driverStream()}
        facts={FACTS}
        factLabels={FACT_LABELS}
        recipients={[recipient()]}
        templateSignature={SIGNATURE}
        mode="view"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Перегенерировать' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Вставить факт/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    // Получатели и итоговый текст видны.
    expect(screen.getByText('Петров П.')).toBeInTheDocument();
    expect(screen.getByTestId('body-s-driver')).toHaveTextContent('+7 123 123-45-67');
    expect(screen.getByText('Проверка фактов пройдена')).toBeInTheDocument();
  });

  it('email-поток: тема, текст и фиксированная подпись как готовый текст; выбор получателя предпросмотра работает', async () => {
    const user = userEvent.setup();
    const recipients: RecipientDto[] = [
      recipient({ id: 'r-a', streamId: 's-supplier', audience: 'SUPPLIER', channel: 'EMAIL', name: 'ООО «А»', contact: 'a@example.com', personalizedSubject: 'Перенос А', personalizedText: 'Текст для А' }),
      recipient({ id: 'r-b', streamId: 's-supplier', audience: 'SUPPLIER', channel: 'EMAIL', name: 'ООО «Б»', contact: 'b@example.com', personalizedSubject: 'Перенос Б', personalizedText: 'Текст для Б' }),
    ];
    render(
      <StreamCard
        stream={supplierStream()}
        facts={FACTS}
        factLabels={FACT_LABELS}
        recipients={recipients}
        templateSignature={SIGNATURE}
        mode="view"
      />,
    );
    expect(screen.getByTestId('subject-s-supplier')).toHaveTextContent('Перенос поставок');
    expect(screen.getByTestId('body-s-supplier')).toHaveTextContent('Уважаемые партнёры');
    expect(screen.getByText(/СЦ «Южные ворота»/)).toBeInTheDocument();
    const select = screen.getByLabelText('Получатель для предпросмотра');
    await user.selectOptions(select, 'r-b');
    expect(screen.getByTestId('email-preview-subject')).toHaveTextContent('Перенос Б');
    expect(screen.getByTestId('email-preview-body')).toHaveTextContent('Текст для Б');
  });
});

describe('StreamCard: режим редактирования (шаг 2)', () => {
  it('показывает редакторы, кнопку перегенерации и «Вставить» у опциональных фактов', () => {
    render(
      <StreamCard
        stream={driverStream()}
        facts={FACTS}
        factLabels={FACT_LABELS}
        recipients={[recipient()]}
        templateSignature={SIGNATURE}
        mode="edit"
        editable
        onRegenerate={() => undefined}
      />,
    );
    expect(screen.getByRole('textbox', { name: /Текст SMS/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Перегенерировать' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Вставить факт «Контактное лицо»' })).toBeInTheDocument();
  });
});

function eventDetails(overrides: Partial<EventDetailsDto> = {}): EventDetailsDto {
  return {
    event: {
      id: 'e-1',
      objectName: 'Южные ворота',
      eventType: 'TECH_CRASH',
      eventAt: '2026-03-10T06:00:00.000Z',
      termCode: 'H4',
      exactDeadlineAt: null,
      deadlineAt: '2026-03-10T10:00:00.000Z',
      contactName: 'Группа поддержки',
      contactPhone: '+7 123 123-45-67',
      description: 'Аварийная остановка конвейера на приёмке.',
      status: 'on_review',
      authorName: 'Иванов И.И.',
      authorRole: 'Менеджер смены',
      createdAt: '2026-03-10T06:00:00.000Z',
      updatedAt: '2026-03-10T06:05:00.000Z',
      confirmedAt: null,
      cancelledAt: null,
      version: 1,
      failure: null,
    },
    snapshot: null,
    facts: FACTS,
    streams: [driverStream({ status: 'draft' }), supplierStream({ status: 'draft' })],
    recipients: [
      recipient(),
      recipient({ id: 'r-2', streamId: 's-supplier', audience: 'SUPPLIER', channel: 'EMAIL', name: 'ООО «А»', contact: 'a@example.com', personalizedText: 'Текст для А' }),
    ],
    ...overrides,
  };
}

describe('EventCardScreen: карточка события только для чтения', () => {
  it('показывает контекст, WMS-потоки и не содержит действий и ссылок на редактирование', () => {
    render(<EventCardScreen initial={eventDetails()} templateSignature={SIGNATURE} />);
    const main = document.getElementById('main-content')!;
    expect(screen.getByRole('heading', { level: 1, name: 'Карточка события' })).toBeInTheDocument();
    expect(within(main).getByText('Аварийная остановка конвейера на приёмке.')).toBeInTheDocument();
    expect(within(main).getAllByText('Южные ворота').length).toBeGreaterThan(0);
    expect(within(main).getByText('Иванов И.И.')).toBeInTheDocument();
    // Никаких действий: подтверждения, перегенерации, вставки фактов, ссылок.
    expect(within(main).queryByRole('button')).not.toBeInTheDocument();
    expect(within(main).queryByRole('link')).not.toBeInTheDocument();
    expect(within(main).getByTestId('stream-DRIVER')).toBeInTheDocument();
    expect(within(main).getByTestId('stream-SUPPLIER')).toBeInTheDocument();
  });

  it('для статуса «Черновик» показывает только контекст и пояснение без данных WMS', () => {
    render(
      <EventCardScreen
        initial={eventDetails({
          event: { ...eventDetails().event, status: 'draft' },
          snapshot: null,
          streams: [],
          recipients: [],
        })}
        templateSignature={SIGNATURE}
      />,
    );
    expect(screen.getByText('Черновики ещё не сформированы')).toBeInTheDocument();
    expect(screen.queryByTestId('stream-DRIVER')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Данные WMS' })).not.toBeInTheDocument();
  });

  it('для статуса «Ошибка» показывает этап, код и время попытки без кнопок', () => {
    render(
      <EventCardScreen
        initial={eventDetails({
          event: {
            ...eventDetails().event,
            status: 'error',
            failure: {
              stage: 'wms',
              code: 'WMS_UNAVAILABLE',
              message: 'Демо-WMS временно недоступна',
              at: '2026-03-10T06:03:00.000Z',
            },
          },
          streams: [],
          recipients: [],
        })}
        templateSignature={SIGNATURE}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Демо-WMS недоступна: черновики не сформированы' })).toBeInTheDocument();
    expect(screen.getByText('Демо-WMS временно недоступна')).toBeInTheDocument();
    expect(screen.getByText(/Код: WMS_UNAVAILABLE/)).toBeInTheDocument();
    const main = document.getElementById('main-content')!;
    expect(within(main).queryByRole('button')).not.toBeInTheDocument();
  });
});

const SUMMARY: EventSummaryDto = {
  id: 'e-42',
  eventAt: '2026-03-10T06:00:00.000Z',
  objectName: 'Южные ворота',
  eventType: 'TECH_CRASH',
  termCode: 'H4',
  description: 'Аварийная остановка конвейера на приёмке.',
  status: 'on_review',
  authorName: 'Иванов И.И.',
  createdAt: '2026-03-10T06:00:00.000Z',
  recipientSummary: { drivers: 7, suppliers: 5, includeSuppliers: true },
};

describe('EventsScreen: переход в карточку события', () => {
  it('строка таблицы содержит ссылку на карточку события', () => {
    render(
      <EventsScreen
        events={[SUMMARY]}
        filters={{ period: 'all', from: '', to: '', status: 'all', type: 'all' }}
        totalAllEvents={1}
      />,
    );
    const row = document.querySelector('.events-table tbody tr.event-row') as HTMLElement;
    expect(row).toBeTruthy();
    const link = within(row).getByRole('link');
    expect(link).toHaveAttribute('href', '/events/e-42');
  });

  it('карточка мобильного списка является ссылкой на событие', () => {
    render(
      <EventsScreen
        events={[SUMMARY]}
        filters={{ period: 'all', from: '', to: '', status: 'all', type: 'all' }}
        totalAllEvents={1}
      />,
    );
    const cardLink = document.querySelector('.event-card-link') as HTMLAnchorElement;
    expect(cardLink).toBeTruthy();
    expect(cardLink).toHaveAttribute('href', '/events/e-42');
    expect(cardLink.querySelector('.event-card')).toBeTruthy();
  });
});
