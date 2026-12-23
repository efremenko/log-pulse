import { z } from 'zod';
import { editorDocSchema } from '@/domain/editor';

export const stepOneSchema = z
  .object({
    id: z.string().min(1).optional(),
    version: z.number().int().positive().optional(),
    eventType: z.string(),
    eventAt: z.string(),
    termCode: z.string(),
    exactDeadlineAt: z.string().nullish(),
    contactName: z.string(),
    contactPhone: z.string(),
    description: z.string(),
  })
  .strict();

export const emptyOrVersionSchema = z
  .object({
    version: z.number().int().positive().optional(),
  })
  .strict();

export const streamPatchSchema = z
  .object({
    bodyDoc: editorDocSchema.optional(),
    subjectDoc: editorDocSchema.optional(),
    version: z.number().int().positive(),
  })
  .strict()
  .refine((value) => value.bodyDoc !== undefined || value.subjectDoc !== undefined, {
    message: 'Нужно передать документ текста или темы',
  });

export type StepOneInput = z.infer<typeof stepOneSchema>;
export type StreamPatchInput = z.infer<typeof streamPatchSchema>;
export type EmptyOrVersionInput = z.infer<typeof emptyOrVersionSchema>;

/** Проверка ISO-строки с явной таймзоной (Z или ±HH:MM). */
export function parseIsoDate(value: string): Date | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return null;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}
