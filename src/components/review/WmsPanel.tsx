'use client';

import { AlertTriangle, Database, Truck, Users } from 'lucide-react';
import type { SnapshotDto } from '@/application/dto';
import { formatMoscowDateTime } from '@/domain/datetime';

export function WmsPanel({
  snapshot,
  includeSuppliers,
}: {
  snapshot: SnapshotDto | null;
  includeSuppliers: boolean;
}) {
  if (!snapshot) return null;

  return (
    <section className="panel wms-panel" aria-labelledby="wms-title">
      <div className="panel__header">
        <h2 id="wms-title" className="panel__title">
          <Database size={18} aria-hidden="true" />
          Данные WMS
        </h2>
      </div>

      {snapshot.status === 'error' ? (
        <div className="alert alert--danger" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <div className="alert__title">{snapshot.errorMessage ?? 'Демо-WMS недоступна'}</div>
            <div className="small">
              Время попытки: {formatMoscowDateTime(new Date(snapshot.fetchedAt))} (МСК). Код: {snapshot.errorCode ?? 'WMS_UNAVAILABLE'}.
              Черновики не сформированы — повторите генерацию.
            </div>
          </div>
        </div>
      ) : snapshot.filtered ? (
        <>
          <div className="wms-meta">
            <span>Снимок получен: {formatMoscowDateTime(new Date(snapshot.fetchedAt))} (МСК)</span>
          </div>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Показаны только строки, попавшие в окно действия срока. Поток поставщиков: {includeSuppliers ? 'формируется' : 'не предусмотрен'}.
          </p>
          <div className="wms-columns">
            <div className="wms-column">
              <div className="wms-column__title">
                <Truck size={16} aria-hidden="true" />
                Водители — рейсы в окне
                <span className="badge badge--neutral">{snapshot.filtered.drivers.length}</span>
              </div>
              {snapshot.filtered.drivers.length === 0 ? (
                <p className="small muted">В окне срока нет рейсов водителей.</p>
              ) : (
                <div className="wms-scroll" role="region" aria-label="Отфильтрованные рейсы водителей" tabIndex={0}>
                  <table className="wms-table">
                    <caption className="visually-hidden">Отфильтрованные рейсы водителей</caption>
                    <thead>
                      <tr>
                        <th scope="col">Водитель</th>
                        <th scope="col">Телефон</th>
                        <th scope="col">План (МСК)</th>
                        <th scope="col">Заказ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.filtered.drivers.map((row) => (
                        <tr key={row.id}>
                          <td>{row.name}</td>
                          <td className="nowrap">{row.phone}</td>
                          <td className="nowrap">{formatMoscowDateTime(new Date(row.plannedAt))}</td>
                          <td className="nowrap">{row.orderNumber}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {includeSuppliers ? (
              <div className="wms-column">
                <div className="wms-column__title">
                  <Users size={16} aria-hidden="true" />
                  Поставщики — поставки в окне
                  <span className="badge badge--neutral">{snapshot.filtered.suppliers.length}</span>
                </div>
                {snapshot.filtered.suppliers.length === 0 ? (
                  <p className="small muted">В окне срока нет поставок поставщиков.</p>
                ) : (
                  <div className="wms-scroll" role="region" aria-label="Отфильтрованные поставки поставщиков" tabIndex={0}>
                    <table className="wms-table">
                      <caption className="visually-hidden">Отфильтрованные поставки поставщиков</caption>
                      <thead>
                        <tr>
                          <th scope="col">Поставщик</th>
                          <th scope="col">Email</th>
                          <th scope="col">План (МСК)</th>
                          <th scope="col">Поставка</th>
                          <th scope="col">Сумма</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.filtered.suppliers.map((row) => (
                          <tr key={row.id}>
                            <td>{row.name}</td>
                            <td>{row.email}</td>
                            <td className="nowrap">{formatMoscowDateTime(new Date(row.plannedAt))}</td>
                            <td className="nowrap">{row.supplyNumber}</td>
                            <td className="nowrap">{typeof row.amount === 'number' ? `${row.amount.toLocaleString('ru-RU')} ₽` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : (
              <div className="wms-column">
                <div className="wms-column__title">
                  <Users size={16} aria-hidden="true" />
                  Поставщики
                </div>
                <p className="small muted">Поставщикам рассылка не предусмотрена для этого срока.</p>
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
