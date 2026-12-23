export const OBJECT_NAME = 'Южные ворота';

export const DEMO_USER = {
  name: 'Иванов И.И.',
  role: 'Менеджер смены',
} as const;

export const DEFAULT_CONTACT = {
  name: 'Группа поддержки поставщиков',
  phone: '+7 123 123-45-67',
} as const;

export const EVENT_TYPES = [
  {
    code: 'TECH_CRASH',
    name: 'Технический сбой / Авария на СЦ',
    description: 'Поломка конвейера, отключение электричества, протечка, закрытие ворот.',
    impact: 'Гарантия отсутствия штрафов для поставщиков, директивный запрет на заезд для водителей.',
    tone: 'Директивный и поддерживающий: запрет заезда водителям, гарантия отсутствия штрафов поставщикам.',
  },
  {
    code: 'IT_OUTAGE',
    name: 'Сбой ИТ-систем (WMS / ТСД)',
    description: 'Не работает приёмка/отгрузка в системе, сбой генерации этикеток или ЭДО.',
    impact: 'Нейтрально-деловой тон, акцент на временной задержке обработки без физического ущерба грузу.',
    tone: 'Нейтрально-деловой: задержка обработки, физической угрозы грузу нет.',
  },
  {
    code: 'OVERLOAD',
    name: 'Пиковая перегрузка склада',
    description: 'Очередь на воротах, нехватка персонала в смену, сдвиг окон приёмки.',
    impact: 'Партнёрский тон для поставщиков (селлеров) с просьбой перенести слот.',
    tone: 'Партнёрский: очередь на воротах, просьба перенести слот.',
  },
  {
    code: 'WEATHER_FORCE',
    name: 'Погодные условия / ЧС',
    description: 'Снегопад, гололёд, перекрытие подъездных путей или федеральных трасс.',
    impact: 'Акцент на безопасность водителей и объективные внешние обстоятельства (форс-мажор) для партнёров.',
    tone: 'Заботливый и объективный: безопасность водителей, форс-мажор для партнёров.',
  },
  {
    code: 'SECURITY_CHECK',
    name: 'Проверка / Ограничение доступа',
    description: 'Режимные мероприятия, проверка службой безопасности или госорганами.',
    impact: 'Максимально сдержанный, официальный тон без раскрытия внутренних деталей для внешних аудиторий.',
    tone: 'Сдержанный официальный: без внутренних деталей для внешних аудиторий.',
  },
] as const;

export type EventTypeCode = (typeof EVENT_TYPES)[number]['code'];
export const EVENT_TYPE_CODES = EVENT_TYPES.map((item) => item.code) as EventTypeCode[];

export const TERMS = [
  { code: 'H2', label: 'До 2 часов', description: 'Локальная задержка' },
  { code: 'H4', label: 'До 4 часов', description: 'Сдвиг внутри текущей смены' },
  { code: 'END_OF_DAY', label: 'До конца текущих суток', description: 'До 23:59 сегодня' },
  { code: 'H24', label: '24 часа', description: 'Сегодня и частично завтра' },
  { code: 'H48', label: '48 часов', description: 'Сегодня и завтра полностью' },
  { code: 'OVER_48', label: 'Более 48 часов', description: 'Длительный простой' },
  { code: 'EXACT', label: 'Указать точную дату и время', description: 'Ручной ввод (МСК)' },
] as const;

export type TermCode = (typeof TERMS)[number]['code'];
export const TERM_CODES = TERMS.map((item) => item.code) as TermCode[];

export type Audience = 'DRIVER' | 'SUPPLIER';
export type Channel = 'SMS' | 'EMAIL';

export const AUDIENCE_CHANNEL: Record<Audience, Channel> = {
  DRIVER: 'SMS',
  SUPPLIER: 'EMAIL',
};

export const STREAM_TITLES: Record<Audience, string> = {
  DRIVER: 'Водители — SMS',
  SUPPLIER: 'Поставщики — Email',
};

export type EventStatus =
  | 'draft'
  | 'generating'
  | 'on_review'
  | 'blocked'
  | 'error'
  | 'confirmed'
  | 'cancelled';

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  draft: 'Черновик',
  generating: 'Генерация',
  on_review: 'На проверке',
  blocked: 'Заблокировано',
  error: 'Ошибка',
  confirmed: 'Подтверждено',
  cancelled: 'Отменено',
};

export type StreamStatus = 'pending' | 'generating' | 'draft' | 'blocked' | 'confirmed' | 'error';

export const STREAM_STATUS_LABELS: Record<StreamStatus, string> = {
  pending: 'Ожидает',
  generating: 'Генерация',
  draft: 'Черновик',
  blocked: 'Заблокирован',
  confirmed: 'Подтверждён',
  error: 'Ошибка',
};

export type RecipientStatus = 'OK' | 'WARNING' | 'BLOCKED';

export const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
  OK: 'ОК',
  WARNING: 'Предупреждение',
  BLOCKED: 'Заблокирована',
};

export const EMAIL_SIGNATURE = 'С уважением,\nГруппа поддержки поставщиков\nСЦ «Южные ворота»';

/** Автоматические темы писем — точно по таблице 4.3 ТЗ. */
export const EMAIL_SUBJECT_TEMPLATES: Record<EventTypeCode, string> = {
  TECH_CRASH: 'Перенос поставок на СЦ Южные Ворота {{fact:event_date}} — без штрафов',
  IT_OUTAGE: 'Временная задержка приёмки по поставкам на СЦ Южные Ворота',
  OVERLOAD: 'Важно: смещение слота приёмки по поставкам (СЦ Южные Ворота)',
  WEATHER_FORCE: 'Ограничение подъезда к СЦ Южные Ворота: перенос поставок',
  SECURITY_CHECK: 'Приёмка приостановлена по техническим причинам, слот перенесён без штрафов',
};

export function getEventType(code: string) {
  return EVENT_TYPES.find((item) => item.code === code) ?? null;
}

export function getTerm(code: string) {
  return TERMS.find((item) => item.code === code) ?? null;
}

export function isEventTypeCode(value: string): value is EventTypeCode {
  return (EVENT_TYPE_CODES as string[]).includes(value);
}

export function isTermCode(value: string): value is TermCode {
  return (TERM_CODES as string[]).includes(value);
}

export function eventTypeLabel(code: string): string {
  return getEventType(code)?.name ?? code;
}

export function termLabel(code: string): string {
  return getTerm(code)?.label ?? code;
}

export function eventStatusLabel(code: string): string {
  return EVENT_STATUS_LABELS[code as EventStatus] ?? code;
}

export function streamStatusLabel(code: string): string {
  return STREAM_STATUS_LABELS[code as StreamStatus] ?? code;
}
