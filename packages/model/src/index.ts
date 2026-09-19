import { z } from 'zod';
export * from './legacy';
export * from './legacy-data';
export * from './runtime';
export * from './application';

export const projectIdSchema = z.uuid();
export const projectInputSchema = z.object({
  name: z.string().trim().min(1, 'プロジェクト名を入力してください。').max(80),
  description: z.string().trim().max(240).default(''),
  template: z.enum(['blank', 'department']).default('blank'),
});
export const projectSchema = projectInputSchema.extend({
  template: z.enum(['blank', 'department', 'legacy']),
  formatVersion: z.literal(1),
  id: projectIdSchema,
  createdAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;
export type ProjectInput = z.input<typeof projectInputSchema>;

export const departmentCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Z0-9_-]{1,5}$/, 'コードは半角英大文字・数字・_・- の5文字以内で入力してください。');
export const departmentInputSchema = z.object({
  code: departmentCodeSchema,
  name: z
    .string()
    .trim()
    .min(1, '部門名を入力してください。')
    .max(30, '部門名は30文字以内で入力してください。'),
  parentCode: departmentCodeSchema.nullable().default(null),
  notes: z.string().trim().max(300, 'メモは300文字以内で入力してください。').default(''),
});
export const departmentUpdateSchema = departmentInputSchema.omit({ code: true }).extend({
  revision: z.number().int().positive(),
});
export const departmentDeleteSchema = z.object({ revision: z.number().int().positive() });
export const departmentSchema = departmentInputSchema.extend({
  revision: z.number().int().positive(),
});
export type Department = z.infer<typeof departmentSchema>;
export type DepartmentInput = z.input<typeof departmentInputSchema>;
export type DepartmentUpdate = z.infer<typeof departmentUpdateSchema>;

const fieldSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.literal('text'),
  maxLength: z.number().int().positive(),
  required: z.boolean(),
  role: z.enum(['key', 'reference', 'value']),
});
export const definitionSchema = z.object({
  formatVersion: z.literal(1),
  tables: z.array(z.object({ id: z.string(), name: z.string(), fields: z.array(fieldSchema) })),
});
export type Definition = z.infer<typeof definitionSchema>;

export function initialDefinition(template: Project['template']): Definition {
  return {
    formatVersion: 1,
    tables:
      template !== 'department'
        ? []
        : [
            {
              id: 'departments',
              name: '部門',
              fields: [
                {
                  id: 'code',
                  name: '部門コード',
                  type: 'text',
                  maxLength: 5,
                  required: true,
                  role: 'key',
                },
                {
                  id: 'name',
                  name: '部門名',
                  type: 'text',
                  maxLength: 30,
                  required: true,
                  role: 'value',
                },
                {
                  id: 'parentCode',
                  name: '上位部門',
                  type: 'text',
                  maxLength: 5,
                  required: false,
                  role: 'reference',
                },
                {
                  id: 'notes',
                  name: 'メモ',
                  type: 'text',
                  maxLength: 300,
                  required: false,
                  role: 'value',
                },
              ],
            },
          ],
  };
}
