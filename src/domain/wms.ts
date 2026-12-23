import { normalizePhoneDigits } from './datetime';
import type { Audience, Channel } from './catalogs';

export interface DriverTrip {
  id: string;
  kind: 'driver';
  name: string;
  phone: string;
  /** ISO UTC */
  plannedAt: string;
  /** Водитель связан только с заказом; поставки ему не показываем. */
  orderNumber: string;
}

export interface SupplierDelivery {
  id: string;
  kind: 'supplier';
  name: string;
  email: string;
  /** ISO UTC */
  plannedAt: string;
  /** Поставщик связан только с поставками; заказы ему не показываем. */
  supplyNumber: string;
  amount?: number;
}

export interface WmsDataset {
  drivers: DriverTrip[];
  suppliers: SupplierDelivery[];
}

export interface FilteredWmsRows {
  drivers: DriverTrip[];
  suppliers: SupplierDelivery[];
}

export interface LinkedNumber {
  kind: 'supply' | 'order';
  number: string;
}

/** Номера связанных сущностей получателя заданного вида (поставки или заказы). */
export function linkedNumbersOfKind(
  linked: LinkedNumber[] | null | undefined,
  kind: LinkedNumber['kind'],
): string[] {
  if (!Array.isArray(linked)) return [];
  return linked
    .filter((item) => item && item.kind === kind && typeof item.number === 'string' && item.number.trim().length > 0)
    .map((item) => item.number.trim());
}

export interface RecipientGroup {
  audience: Audience;
  channel: Channel;
  name: string;
  contact: string;
  contactNormalized: string;
  linkedNumbers: LinkedNumber[];
  plannedTimes: string[];
}

function formatPhoneFromDigits(digits: string): string {
  if (/^7\d{10}$/.test(digits)) {
    return `+7 ${digits.slice(1, 4)} ${digits.slice(4, 7)}-${digits.slice(7, 9)}-${digits.slice(9, 11)}`;
  }
  return `+${digits}`;
}

/**
 * Отбор строк WMS по окну срока: plannedAt >= eventAt и (deadlineAt === null || plannedAt <= deadlineAt).
 * Верхняя граница включается. Тип события на отбор строк не влияет.
 */
export function filterWmsRows(dataset: WmsDataset, eventAt: Date, deadlineAt: Date | null): FilteredWmsRows {
  const from = eventAt.getTime();
  const to = deadlineAt ? deadlineAt.getTime() : Number.POSITIVE_INFINITY;
  const within = (plannedAt: string) => {
    const t = new Date(plannedAt).getTime();
    return Number.isFinite(t) && t >= from && t <= to;
  };
  return {
    drivers: dataset.drivers.filter((row) => within(row.plannedAt)),
    suppliers: dataset.suppliers.filter((row) => within(row.plannedAt)),
  };
}

function addLinked(list: LinkedNumber[], item: LinkedNumber): void {
  if (!item.number || !item.number.trim()) return;
  if (!list.some((x) => x.kind === item.kind && x.number === item.number)) {
    list.push(item);
  }
}

/**
 * Подбор и дедупликация получателей:
 * - водители — по нормализованному телефону;
 * - поставщики — по нормализованному email (нижний регистр, trim).
 * Связанные поставки/заказы объединяются, дубли контактов не создают новых получателей.
 */
export function buildRecipientGroups(
  drivers: DriverTrip[],
  suppliers: SupplierDelivery[],
  includeSuppliers: boolean,
): RecipientGroup[] {
  type Acc = {
    audience: Audience;
    channel: Channel;
    name: string;
    contact: string;
    contactNormalized: string;
    linkedNumbers: LinkedNumber[];
    plannedTimes: string[];
    firstPlannedAt: number;
  };

  const driverMap = new Map<string, Acc>();
  for (const row of drivers) {
    const normalized = normalizePhoneDigits(row.phone);
    if (!normalized) continue;
    let acc = driverMap.get(normalized);
    if (!acc) {
      acc = {
        audience: 'DRIVER',
        channel: 'SMS',
        name: row.name,
        contact: formatPhoneFromDigits(normalized),
        contactNormalized: normalized,
        linkedNumbers: [],
        plannedTimes: [],
        firstPlannedAt: Number.POSITIVE_INFINITY,
      };
      driverMap.set(normalized, acc);
    }
    addLinked(acc.linkedNumbers, { kind: 'order', number: row.orderNumber });
    const t = new Date(row.plannedAt).getTime();
    if (!acc.plannedTimes.includes(row.plannedAt)) acc.plannedTimes.push(row.plannedAt);
    if (t < acc.firstPlannedAt) acc.firstPlannedAt = t;
  }

  const supplierMap = new Map<string, Acc>();
  if (includeSuppliers) {
    for (const row of suppliers) {
      const normalized = row.email.trim().toLowerCase();
      if (!normalized) continue;
      let acc = supplierMap.get(normalized);
      if (!acc) {
        acc = {
          audience: 'SUPPLIER',
          channel: 'EMAIL',
          name: row.name,
          contact: normalized,
          contactNormalized: normalized,
          linkedNumbers: [],
          plannedTimes: [],
          firstPlannedAt: Number.POSITIVE_INFINITY,
        };
        supplierMap.set(normalized, acc);
      }
      addLinked(acc.linkedNumbers, { kind: 'supply', number: row.supplyNumber });
      const t = new Date(row.plannedAt).getTime();
      if (!acc.plannedTimes.includes(row.plannedAt)) acc.plannedTimes.push(row.plannedAt);
      if (t < acc.firstPlannedAt) acc.firstPlannedAt = t;
    }
  }

  const toGroup = (acc: Acc): RecipientGroup => ({
    audience: acc.audience,
    channel: acc.channel,
    name: acc.name,
    contact: acc.contact,
    contactNormalized: acc.contactNormalized,
    linkedNumbers: acc.linkedNumbers,
    plannedTimes: [...acc.plannedTimes].sort((a, b) => new Date(a).getTime() - new Date(b).getTime()),
  });

  const sortAccs = (list: Acc[]) =>
    list
      .sort((a, b) => {
        if (a.firstPlannedAt !== b.firstPlannedAt) return a.firstPlannedAt - b.firstPlannedAt;
        return a.name.localeCompare(b.name, 'ru');
      })
      .map(toGroup);

  return [...sortAccs([...driverMap.values()]), ...sortAccs([...supplierMap.values()])];
}

export interface WmsDisplayRow {
  kind: 'driver' | 'supplier';
  kindLabel: string;
  number: string;
  plannedAt: string;
  recipient: string;
  link: string;
  amount?: number;
}

/** Строки для панели «Данные WMS»: только отфильтрованные рейсы и поставки. */
export function toDisplayRows(rows: FilteredWmsRows): WmsDisplayRow[] {
  const result: WmsDisplayRow[] = [];
  for (const row of rows.drivers) {
    result.push({
      kind: 'driver',
      kindLabel: 'Водитель',
      number: row.orderNumber,
      plannedAt: row.plannedAt,
      recipient: row.name,
      link: row.orderNumber,
    });
  }
  for (const row of rows.suppliers) {
    result.push({
      kind: 'supplier',
      kindLabel: 'Поставка',
      number: row.supplyNumber,
      plannedAt: row.plannedAt,
      recipient: row.name,
      link: row.supplyNumber,
      amount: row.amount,
    });
  }
  return result.sort((a, b) => new Date(a.plannedAt).getTime() - new Date(b.plannedAt).getTime());
}
