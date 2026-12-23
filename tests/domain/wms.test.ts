import { describe, expect, it } from 'vitest';
import {
  buildRecipientGroups,
  filterWmsRows,
  toDisplayRows,
  type DriverTrip,
  type SupplierDelivery,
  type WmsDataset,
} from '@/domain/wms';

const at = (iso: string) => new Date(iso);

const driver = (over: Partial<DriverTrip>): DriverTrip => ({
  id: 'd',
  kind: 'driver',
  name: 'Водитель',
  phone: '+7 900 100-00-01',
  plannedAt: '2026-03-10T08:00:00.000Z',
  orderNumber: 'З-1',
  ...over,
});

const supplier = (over: Partial<SupplierDelivery>): SupplierDelivery => ({
  id: 's',
  kind: 'supplier',
  name: 'Поставщик',
  email: 'sales@example.test',
  plannedAt: '2026-03-10T08:00:00.000Z',
  supplyNumber: 'П-2',
  amount: 1000,
  ...over,
});

describe('filterWmsRows: окно срока [eventAt, deadlineAt]', () => {
  const eventAt = at('2026-03-10T07:00:00.000Z');
  const deadlineAt = at('2026-03-10T09:00:00.000Z');
  const dataset: WmsDataset = {
    drivers: [
      driver({ id: 'before', plannedAt: '2026-03-10T06:59:59.999Z' }),
      driver({ id: 'start', plannedAt: '2026-03-10T07:00:00.000Z' }),
      driver({ id: 'inside', plannedAt: '2026-03-10T08:00:00.000Z' }),
      driver({ id: 'end', plannedAt: '2026-03-10T09:00:00.000Z' }),
      driver({ id: 'after', plannedAt: '2026-03-10T09:00:00.001Z' }),
    ],
    suppliers: [
      supplier({ id: 's-before', plannedAt: '2026-03-10T06:59:59.999Z' }),
      supplier({ id: 's-start', plannedAt: '2026-03-10T07:00:00.000Z' }),
      supplier({ id: 's-end', plannedAt: '2026-03-10T09:00:00.000Z' }),
      supplier({ id: 's-after', plannedAt: '2026-03-10T09:00:00.001Z' }),
    ],
  };

  it('включает обе границы окна и исключает всё за его пределами', () => {
    const result = filterWmsRows(dataset, eventAt, deadlineAt);
    expect(result.drivers.map((d) => d.id)).toEqual(['start', 'inside', 'end']);
    expect(result.suppliers.map((s) => s.id)).toEqual(['s-start', 's-end']);
  });

  it('для «Более 48 часов» (deadlineAt = null) включает все plannedAt >= eventAt', () => {
    const result = filterWmsRows(dataset, eventAt, null);
    expect(result.drivers.map((d) => d.id)).toEqual(['start', 'inside', 'end', 'after']);
    expect(result.suppliers.map((s) => s.id)).toEqual(['s-start', 's-end', 's-after']);
  });

  it('тип события не участвует в отборе: функция зависит только от окна', () => {
    const first = filterWmsRows(dataset, eventAt, deadlineAt);
    const second = filterWmsRows(dataset, eventAt, deadlineAt);
    expect(second).toEqual(first);
  });
});

describe('buildRecipientGroups: дедупликация и объединение связанных документов', () => {
  it('водители дедуплицируются по нормализованному телефону (8/7/+7 и форматирование)', () => {
    const drivers: DriverTrip[] = [
      driver({ id: '1', phone: '+7 (900) 123-45-67', name: 'Первый', orderNumber: 'З-1', plannedAt: '2026-03-10T09:00:00.000Z' }),
      driver({ id: '2', phone: '8 900 123 45 67', name: 'Дубль', orderNumber: 'З-2', plannedAt: '2026-03-10T07:30:00.000Z' }),
      driver({ id: '3', phone: '9001234567', name: 'Ещё дубль', orderNumber: 'З-3', plannedAt: '2026-03-10T08:00:00.000Z' }),
      driver({ id: '4', phone: '+7 900 765-43-21', name: 'Второй', orderNumber: 'З-4', plannedAt: '2026-03-10T08:00:00.000Z' }),
      driver({ id: '5', phone: 'не телефон', name: 'Мусор', orderNumber: 'З-5' }),
    ];
    const groups = buildRecipientGroups(drivers, [], false);
    expect(groups).toHaveLength(2);
    const first = groups[0]!;
    expect(first.audience).toBe('DRIVER');
    expect(first.channel).toBe('SMS');
    expect(first.contactNormalized).toBe('79001234567');
    expect(first.contact).toBe('+7 900 123-45-67');
    // Порядок групп — по первому плановому времени (07:30), а не по порядку входа.
    expect(first.name).toBe('Первый');
    expect(first.linkedNumbers).toEqual([
      { kind: 'order', number: 'З-1' },
      { kind: 'order', number: 'З-2' },
      { kind: 'order', number: 'З-3' },
    ]);
    // Плановые времена отсортированы и уникальны.
    expect(first.plannedTimes).toEqual([
      '2026-03-10T07:30:00.000Z',
      '2026-03-10T08:00:00.000Z',
      '2026-03-10T09:00:00.000Z',
    ]);
    expect(groups[1]!.contactNormalized).toBe('79007654321');
  });

  it('поставщики дедуплицируются по email без учёта регистра и пробелов', () => {
    const suppliers: SupplierDelivery[] = [
      supplier({ id: '1', email: 'Sales01@Example.Test', name: 'ООО «Альфа»', supplyNumber: 'П-10', plannedAt: '2026-03-10T08:00:00.000Z' }),
      supplier({ id: '2', email: '  sales01@example.test ', name: 'ООО «Альфа» дубль', supplyNumber: 'П-11', plannedAt: '2026-03-10T08:30:00.000Z' }),
      supplier({ id: '3', email: 'sales02@example.test', name: 'ООО «Бета»', supplyNumber: 'П-12', plannedAt: '2026-03-10T07:15:00.000Z' }),
    ];
    const groups = buildRecipientGroups([], suppliers, true);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.audience).toBe('SUPPLIER');
    expect(groups[0]!.channel).toBe('EMAIL');
    expect(groups[0]!.contactNormalized).toBe('sales02@example.test');
    expect(groups[1]!.contactNormalized).toBe('sales01@example.test');
    expect(groups[1]!.linkedNumbers).toEqual([
      { kind: 'supply', number: 'П-10' },
      { kind: 'supply', number: 'П-11' },
    ]);
  });

  it('при includeSuppliers = false поставщики не попадают в получателей', () => {
    const groups = buildRecipientGroups([driver({})], [supplier({})], false);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.audience).toBe('DRIVER');
  });

  it('toDisplayRows возвращает только переданные (отфильтрованные) строки', () => {
    const rows = toDisplayRows({
      drivers: [driver({ id: '1', orderNumber: 'З-1' })],
      suppliers: [supplier({ id: '2', supplyNumber: 'П-2', amount: 1500 })],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: 'driver', number: 'З-1', link: 'З-1' });
    expect(rows[1]).toMatchObject({ kind: 'supplier', number: 'П-2', amount: 1500 });
  });
});
