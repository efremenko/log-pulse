import { describe, expect, it } from 'vitest';
import { TERMS, type TermCode } from '@/domain/catalogs';
import { computeDeadline, hasSupplierStream } from '@/domain/terms';
import { buildRecipientGroups, filterWmsRows } from '@/domain/wms';
import {
  DEMO_WMS_META,
  DemoWmsAdapter,
  WMS_ERROR_TEXT,
  WmsError,
  type WmsErrorCode,
} from '@/infrastructure/wms';

const adapter = () => new DemoWmsAdapter({ delayMs: 0, failure: null, timeoutMs: 1000 });

describe('DemoWmsAdapter: детерминированный демо-источник без сети', () => {
  it('возвращает 24 рейса водителей (16 уникальных) и 17 поставок (14 уникальных) с вымышленными данными example.test', async () => {
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const dataset = await adapter().fetchDataset({ eventAt, now: eventAt });

    expect(dataset.drivers).toHaveLength(24);
    expect(dataset.suppliers).toHaveLength(17);
    expect(new Set(dataset.drivers.map((d) => d.phone)).size).toBe(16);
    expect(new Set(dataset.suppliers.map((s) => s.email.trim().toLowerCase())).size).toBe(14);
    expect(DEMO_WMS_META.uniqueDrivers).toBe(16);
    expect(DEMO_WMS_META.uniqueSuppliers).toBe(14);

    // Все водители и поставщики имеют непустые имена, номера поставок/заказов и уникальные id строк.
    expect(new Set(dataset.drivers.map((d) => d.id)).size).toBe(24);
    expect(new Set(dataset.suppliers.map((s) => s.id)).size).toBe(17);
    for (const d of dataset.drivers) {
      expect(d.kind).toBe('driver');
      expect(d.name.trim().length).toBeGreaterThan(0);
      expect(d.phone).toMatch(/^\+7 900 100-00-\d{2}$/);
      expect(d.orderNumber).toMatch(/^З-\d+$/);
    }
    for (const s of dataset.suppliers) {
      expect(s.kind).toBe('supplier');
      expect(s.name).toMatch(/^ООО «.+»$/);
      expect(s.email.toLowerCase()).toMatch(/^sales\d{2}@example\.test$/);
      expect(s.email.toLowerCase().endsWith('@example.test')).toBe(true);
      expect(s.supplyNumber).toMatch(/^П-\d+$/);
      expect(typeof s.amount).toBe('number');
      expect(s.amount!).toBeGreaterThan(0);
    }
    // Дубли телефонов водителей: ровно 8 повторных строк (24 − 16).
    const phoneCounts = new Map<string, number>();
    for (const d of dataset.drivers) phoneCounts.set(d.phone, (phoneCounts.get(d.phone) ?? 0) + 1);
    expect([...phoneCounts.values()].filter((c) => c === 2)).toHaveLength(8);
    // Дубли email поставщиков: 3 повторные строки, одна из них — в верхнем регистре (проверка нормализации).
    const emailCounts = new Map<string, number>();
    for (const s of dataset.suppliers) {
      const key = s.email.trim().toLowerCase();
      emailCounts.set(key, (emailCounts.get(key) ?? 0) + 1);
    }
    expect([...emailCounts.values()].filter((c) => c === 2)).toHaveLength(3);
    expect(dataset.suppliers.some((s) => s.email !== s.email.toLowerCase())).toBe(true);

    // В данных нет реальных доменов/почт и заведомо вымышленных «реальных» названий.
    const serialized = JSON.stringify(dataset);
    expect(serialized).not.toMatch(/@(?!example\.test)[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('детерминизм: одинаковый eventAt даёт одинаковый набор строк; разный eventAt сдвигает слоты', async () => {
    const a = new Date('2026-03-10T07:00:00.000Z');
    const b = new Date('2026-03-11T12:34:56.000Z');
    const first = await adapter().fetchDataset({ eventAt: a, now: a });
    const second = await adapter().fetchDataset({ eventAt: a, now: new Date('2026-04-01T00:00:00.000Z') });
    expect(second).toEqual(first);

    const shifted = await adapter().fetchDataset({ eventAt: b, now: b });
    expect(shifted.drivers[0]!.plannedAt).toBe('2026-03-11T12:34:56.000Z');
    expect(shifted.drivers[1]!.plannedAt).toBe('2026-03-11T13:09:56.000Z');
    expect(shifted.suppliers[0]!.plannedAt).toBe('2026-03-11T12:34:56.000Z');
    // Все слоты — не раньше eventAt (окно срока открывается временем события).
    for (const row of [...shifted.drivers, ...shifted.suppliers]) {
      expect(new Date(row.plannedAt).getTime()).toBeGreaterThanOrEqual(b.getTime());
    }
  });

  it('покрывает все сроки: для каждого из 7 сроков в окне есть и водители, и поставщики (кроме H2 — поставщики не нужны)', async () => {
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const dataset = await adapter().fetchDataset({ eventAt, now: eventAt });
    for (const term of TERMS) {
      const deadline = computeDeadline(term.code, eventAt).deadlineAt;
      const filtered = filterWmsRows(dataset, eventAt, deadline);
      expect(filtered.drivers.length, `водители для ${term.code}`).toBeGreaterThan(0);
      if (hasSupplierStream(term.code)) {
        expect(filtered.suppliers.length, `поставщики для ${term.code}`).toBeGreaterThan(0);
      }
      // Все отфильтрованные строки лежат в окне [eventAt, deadlineAt].
      for (const row of [...filtered.drivers, ...filtered.suppliers]) {
        const t = new Date(row.plannedAt).getTime();
        expect(t).toBeGreaterThanOrEqual(eventAt.getTime());
        if (deadline) expect(t).toBeLessThanOrEqual(deadline.getTime());
      }
    }
  });

  it('покрытие окон по срокам: число строк растёт с расширением срока, OVER_48 включает все 24 рейса и 17 поставок', async () => {
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const dataset = await adapter().fetchDataset({ eventAt, now: eventAt });
    const counts: Record<TermCode, { drivers: number; suppliers: number }> = {
      H2: { drivers: 0, suppliers: 0 },
      H4: { drivers: 0, suppliers: 0 },
      END_OF_DAY: { drivers: 0, suppliers: 0 },
      H24: { drivers: 0, suppliers: 0 },
      H48: { drivers: 0, suppliers: 0 },
      OVER_48: { drivers: 0, suppliers: 0 },
      EXACT: { drivers: 0, suppliers: 0 },
    };
    for (const term of TERMS) {
      const deadline = term.code === 'EXACT' ? new Date(eventAt.getTime() + 3 * 3_600_000) : computeDeadline(term.code, eventAt).deadlineAt;
      const filtered = filterWmsRows(dataset, eventAt, deadline);
      counts[term.code] = { drivers: filtered.drivers.length, suppliers: filtered.suppliers.length };
    }
    expect(counts.H2).toEqual({ drivers: 4, suppliers: 3 });
    expect(counts.H4).toEqual({ drivers: 7, suppliers: 5 });
    expect(counts.END_OF_DAY).toEqual({ drivers: 12, suppliers: 9 });
    expect(counts.H24).toEqual({ drivers: 16, suppliers: 12 });
    expect(counts.H48).toEqual({ drivers: 22, suppliers: 15 });
    expect(counts.OVER_48).toEqual({ drivers: 24, suppliers: 17 });
    expect(counts.EXACT).toEqual({ drivers: 5, suppliers: 4 });
    // Монотонность по включению окна.
    expect(counts.H2.drivers).toBeLessThan(counts.H4.drivers);
    expect(counts.H4.drivers).toBeLessThan(counts.END_OF_DAY.drivers);
    expect(counts.END_OF_DAY.drivers).toBeLessThanOrEqual(counts.H24.drivers);
    expect(counts.H24.drivers).toBeLessThanOrEqual(counts.H48.drivers);
    expect(counts.H48.drivers).toBeLessThan(counts.OVER_48.drivers);
  });

  it('в каждом сроке с потоком поставщиков есть дубли контактов минимум по одному на поток (водители и поставщики)', async () => {
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const dataset = await adapter().fetchDataset({ eventAt, now: eventAt });
    for (const term of TERMS) {
      const deadline = computeDeadline(term.code, eventAt).deadlineAt;
      const filtered = filterWmsRows(dataset, eventAt, deadline);
      const withSuppliers = hasSupplierStream(term.code) ? filtered.suppliers : [];
      const groups = buildRecipientGroups(filtered.drivers, withSuppliers, hasSupplierStream(term.code));
      const driverGroups = groups.filter((g) => g.audience === 'DRIVER');
      const supplierGroups = groups.filter((g) => g.audience === 'SUPPLIER');
      // Для длинных сроков (48 ч и более) в окно попадают дубли контактов: строк больше, чем уникальных получателей.
      if (term.code === 'H48' || term.code === 'OVER_48') {
        expect(driverGroups.length).toBeLessThan(filtered.drivers.length);
        expect(supplierGroups.length).toBeLessThan(withSuppliers.length);
        expect(driverGroups.some((g) => g.linkedNumbers.filter((l) => l.kind === 'order').length >= 2)).toBe(true);
        expect(supplierGroups.some((g) => g.linkedNumbers.filter((l) => l.kind === 'supply').length >= 2)).toBe(true);
      }
      // Нормализованные контакты уникальны внутри потока.
      expect(new Set(driverGroups.map((g) => g.contactNormalized)).size).toBe(driverGroups.length);
      expect(new Set(supplierGroups.map((g) => g.contactNormalized)).size).toBe(supplierGroups.length);
    }
  });

  it('нормальный ответ укладывается в 2 секунды при штатной задержке', async () => {
    const real = new DemoWmsAdapter({ delayMs: 40, failure: null, timeoutMs: 2000 });
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const started = Date.now();
    const dataset = await real.fetchDataset({ eventAt, now: eventAt });
    const elapsed = Date.now() - started;
    expect(dataset.drivers).toHaveLength(24);
    expect(elapsed).toBeGreaterThanOrEqual(35);
    expect(elapsed).toBeLessThan(2000);
  });

  it('воспроизводимые сбои: error → WMS_UNAVAILABLE, timeout → WMS_TIMEOUT после ожидания, empty/no_drivers/no_suppliers', async () => {
    const eventAt = new Date('2026-03-10T07:00:00.000Z');
    const expectWmsError = async (adapterInstance: DemoWmsAdapter, code: WmsErrorCode) => {
      let caught: unknown;
      try {
        await adapterInstance.fetchDataset({ eventAt, now: eventAt });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(WmsError);
      expect((caught as WmsError).code).toBe(code);
      expect((caught as WmsError).message).toBe(WMS_ERROR_TEXT[code]);
    };

    await expectWmsError(new DemoWmsAdapter({ delayMs: 0, failure: 'error', timeoutMs: 50 }), 'WMS_UNAVAILABLE');
    await expectWmsError(new DemoWmsAdapter({ delayMs: 0, failure: 'timeout', timeoutMs: 25 }), 'WMS_TIMEOUT');

    const timeoutStarted = Date.now();
    await expectWmsError(new DemoWmsAdapter({ delayMs: 0, failure: 'timeout', timeoutMs: 25 }), 'WMS_TIMEOUT');
    expect(Date.now() - timeoutStarted).toBeGreaterThanOrEqual(40);

    const empty = await new DemoWmsAdapter({ delayMs: 0, failure: 'empty', timeoutMs: 50 }).fetchDataset({ eventAt, now: eventAt });
    expect(empty).toEqual({ drivers: [], suppliers: [] });

    const noDrivers = await new DemoWmsAdapter({ delayMs: 0, failure: 'no_drivers', timeoutMs: 50 }).fetchDataset({ eventAt, now: eventAt });
    expect(noDrivers.drivers).toEqual([]);
    expect(noDrivers.suppliers).toHaveLength(17);

    const noSuppliers = await new DemoWmsAdapter({ delayMs: 0, failure: 'no_suppliers', timeoutMs: 50 }).fetchDataset({ eventAt, now: eventAt });
    expect(noSuppliers.drivers).toHaveLength(24);
    expect(noSuppliers.suppliers).toEqual([]);
  });
});
