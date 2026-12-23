export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;
  readonly reasons?: string[];
  readonly meta?: Record<string, string | number | boolean | null>;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { fields?: Record<string, string>; reasons?: string[]; meta?: Record<string, string | number | boolean | null> } = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = options.fields;
    this.reasons = options.reasons;
    this.meta = options.meta;
  }
}

export function validationError(fields: Record<string, string>): AppError {
  return new AppError(422, 'VALIDATION_ERROR', 'Проверьте заполнение полей', { fields });
}
