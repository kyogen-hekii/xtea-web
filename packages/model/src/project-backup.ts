import { z } from 'zod';

/** A whole-project archive. Paths are a closed platform vocabulary, never native filenames. */
export const projectBackupSchema = z
  .object({
    format: z.literal('xtea-project-backup'),
    version: z.literal(1),
    createdAt: z.iso.datetime(),
    files: z
      .array(
        z
          .object({
            path: z.string().max(160),
            size: z.number().int().nonnegative().safe(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            base64: z.string(),
          })
          .strict(),
      )
      .min(4),
    assets: z.array(
      z
        .object({
          path: z.string(),
          size: z.number().int().nonnegative(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    ),
  })
  .strict();
export type ProjectBackup = z.infer<typeof projectBackupSchema>;
export type BackupPreview = {
  id: string;
  project: { name: string; template: string };
  files: number;
  assets: number;
  revisions: number;
  numbering: boolean;
  migrations: string[];
};
export const BACKUP_CHUNK_BYTES = 1024 * 1024;
