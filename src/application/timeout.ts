export class TimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label}: превышен таймаут ${timeoutMs} мс`);
    this.name = 'TimeoutError';
  }
}

/**
 * Ограничение ожидания внешнего вызова. Таймер очищается при завершении промиса.
 * По истечении срока отклоняет с TimeoutError (исходный промис не блокирует процесс).
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'Операция'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(label, timeoutMs)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
