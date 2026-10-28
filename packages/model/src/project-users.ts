import { z } from 'zod';

// Menu tokens are preserved exactly: a space is not silently normalized into another grant.
const unicode = (value: string) =>
  new TextDecoder().decode(new TextEncoder().encode(value)) === value;
const safeText = (value: string) =>
  unicode(value) &&
  [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
const id = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      value === value.trim() && safeText(value) && new TextEncoder().encode(value).length <= 256,
  );
const instant = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  try {
    return new Date(value).toISOString() === value;
  } catch {
    return false;
  }
});
export const menuGrantSchema = z
  .string()
  .max(4096)
  .refine((value) => {
    if (value === '') return true;
    const tokens = value.split(',');
    return (
      tokens.every((token) => token.trim() !== '' && safeText(token)) &&
      (!tokens.includes('ALL') || tokens.length === 1)
    );
  });
export const projectUserSchema = z
  .object({
    id,
    name: z.string().trim().min(1).max(256).refine(safeText),
    employeeNumber: z.string().max(256).refine(safeText),
    email: z.union([z.literal(''), z.email().max(256)]),
    validFrom: instant,
    validUntil: instant.nullable(),
    enabled: z.boolean(),
    menuGrant: menuGrantSchema,
  })
  .strict()
  .refine((value) => value.validUntil === null || value.validFrom < value.validUntil, {
    message: '有効期間の終了は開始より後にしてください。',
    path: ['validUntil'],
  });
const password = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      unicode(value) && !/[\0\r\n]/.test(value) && new TextEncoder().encode(value).length <= 1024,
  );
/** Java String.length() uses UTF-16 code units; existing current passwords may be shorter. */
export const newProjectPasswordSchema = password.refine((value) => value.length >= 5, {
  message: '新しいパスワードは5文字以上にしてください。',
});
export const createProjectUserSchema = projectUserSchema
  .safeExtend({ password, confirmation: password })
  .refine((value) => value.password === value.confirmation, {
    message: 'パスワードが一致しません。',
  });
export const editProjectUserSchema = projectUserSchema.safeExtend({
  revision: z.number().int().positive().safe(),
});
export const resetProjectUserSchema = z
  .object({
    id,
    revision: z.number().int().positive().safe(),
    password: newProjectPasswordSchema,
    confirmation: password,
  })
  .strict()
  .refine((value) => value.password === value.confirmation, {
    message: 'パスワードが一致しません。',
  });
export const projectLoginSchema = z.object({ project: z.uuid(), id, password }).strict();
export const userPasswordChangeSchema = z
  .object({
    currentPassword: password,
    password: newProjectPasswordSchema,
    confirmation: password,
  })
  .strict()
  .refine((value) => value.password === value.confirmation, {
    message: 'パスワードが一致しません。',
  });
export type ProjectUser = z.infer<typeof projectUserSchema> & { revision: number };
export type ProjectUserInput = z.infer<typeof projectUserSchema>;
