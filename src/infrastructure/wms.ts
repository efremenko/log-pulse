import type { WmsPort } from '@/application/ports';
import type { DriverTrip, SupplierDelivery, WmsDataset } from '@/domain/wms';
import type { DemoWmsFailure } from './config';

export type WmsErrorCode = 'WMS_UNAVAILABLE' | 'WMS_TIMEOUT' | 'WMS_BAD_RESPONSE';

export class WmsError extends Error {
  readonly code: WmsErrorCode;
  constructor(code: WmsErrorCode, message: string) {
    super(message);
    this.name = 'WmsError';
    this.code = code;
  }
}

export const WMS_ERROR_TEXT: Record<WmsErrorCode, string> = {
  WMS_UNAVAILABLE: 'Демо-WMS временно недоступна',
  WMS_TIMEOUT: 'Демо-WMS не ответила за отведённое время',
  WMS_BAD_RESPONSE: 'Демо-WMS вернула некорректный ответ',
};

const DRIVER_NAMES = [
  'Соколов Алексей',
  'Морозов Дмитрий',
  'Волков Сергей',
  'Зайцев Андрей',
  'Павлов Николай',
  'Семёнов Михаил',
  'Голубев Игорь',
  'Виноградов Павел',
  'Богданов Роман',
  'Воробьёв Егор',
  'Фёдоров Максим',
  'Михайлов Артём',
  'Беляев Кирилл',
  'Тарасов Олег',
  'Белов Виктор',
  'Комаров Денис',
] as const;

const SUPPLIER_NAMES = [
  'ООО «Вектор-Тест»',
  'ООО «Северный Трейд»',
  'ООО «Ладога Поставка»',
  'ООО «Меркурий-Маркет»',
  'ООО «Полярная Линия»',
  'ООО «Орбита-Товары»',
  'ООО «Рубеж-Логистик»',
  'ООО «Аврора Дистрибуция»',
  'ООО «Маяк-Ритейл»',
  'ООО «Гранит-Снаб»',
  'ООО «Сфера Поставок»',
  'ООО «Атлас-Трейд»',
  'ООО «Импульс-Маркет»',
  'ООО «Орион-Логистик»',
] as const;

const DRIVER_OFFSETS_MIN = [
  0, 35, 80, 110, 150, 190, 230, 300, 360, 420, 540, 690, 840, 1050, 1260, 1410, 1620, 1800, 2100, 2400, 2700, 2820,
  3360, 4320,
];

const SUPPLIER_OFFSETS_MIN = [0, 50, 100, 160, 220, 320, 480, 600, 780, 960, 1200, 1440, 1860, 2340, 2760, 3420, 4380];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Детерминированный демо-источник WMS. Без сети.
 * Слоты формируются относительно `eventAt`, поэтому данные всегда актуальны
 * для выбранного времени события и покрывают все сроки.
 */
export class DemoWmsAdapter implements WmsPort {
  readonly sourceName = 'Демо-WMS';
  constructor(
    private readonly options: {
      delayMs: number;
      failure: DemoWmsFailure | null;
      timeoutMs: number;
    },
  ) {}

  async fetchDataset(input: { eventAt: Date; now: Date }): Promise<WmsDataset> {
    const { delayMs, failure, timeoutMs } = this.options;
    if (failure === 'timeout') {
      await delay(Math.max(delayMs, timeoutMs + 20));
      throw new WmsError('WMS_TIMEOUT', WMS_ERROR_TEXT.WMS_TIMEOUT);
    }
    if (failure === 'error') {
      await delay(Math.min(delayMs, 200));
      throw new WmsError('WMS_UNAVAILABLE', WMS_ERROR_TEXT.WMS_UNAVAILABLE);
    }
    if (delayMs > 0) await delay(delayMs);
    const base = input.eventAt.getTime();
    const drivers = buildDrivers(base);
    const suppliers = buildSuppliers(base);
    return {
      drivers: failure === 'empty' || failure === 'no_drivers' ? [] : drivers,
      suppliers: failure === 'empty' || failure === 'no_suppliers' ? [] : suppliers,
    };
  }
}

const at = (base: number, offsetMin: number): string => new Date(base + offsetMin * 60_000).toISOString();

function buildDrivers(base: number): DriverTrip[] {
  return DRIVER_OFFSETS_MIN.map((offset, index) => {
    const identity = index < DRIVER_NAMES.length ? index : index - DRIVER_NAMES.length;
    const driverNo = identity + 1;
    const rowNo = index + 1;
    return {
      id: `drv-${rowNo}`,
      kind: 'driver' as const,
      name: DRIVER_NAMES[identity] ?? 'Водитель Демо',
      phone: `+7 900 100-00-${String(driverNo).padStart(2, '0')}`,
      plannedAt: at(base, offset),
      orderNumber: `З-${5100 + rowNo}`,
    };
  });
}

function buildSuppliers(base: number): SupplierDelivery[] {
  // 17 строк на 14 уникальных поставщиков: 3 дубля контакта (email) для проверки дедупликации.
  return SUPPLIER_OFFSETS_MIN.map((offset, index) => {
    const identity = index < SUPPLIER_NAMES.length ? index : index - SUPPLIER_NAMES.length;
    const supplierNo = identity + 1;
    const rowNo = index + 1;
    const email = `sales${String(supplierNo).padStart(2, '0')}@example.test`;
    return {
      id: `sup-${rowNo}`,
      kind: 'supplier' as const,
      name: SUPPLIER_NAMES[identity] ?? 'Поставщик Демо',
      email: identity === 0 && index !== 0 ? email.toUpperCase() : email,
      plannedAt: at(base, offset),
      supplyNumber: `П-${2100 + rowNo}`,
      amount: 12_500 + (index % 7) * 3_400,
    };
  });
}

/** Экспорт для тестов и документации: состав демо-датчиков. */
export const DEMO_WMS_META = {
  uniqueDrivers: DRIVER_NAMES.length,
  uniqueSuppliers: SUPPLIER_NAMES.length,
  driverOffsetsMin: DRIVER_OFFSETS_MIN,
  supplierOffsetsMin: SUPPLIER_OFFSETS_MIN,
} as const;
