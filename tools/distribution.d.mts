import type { Plugin } from 'vite';
export function distributionResourcePlugin(root?: string): Plugin;
export function digest(bytes: Uint8Array | string): string;
export function json(value: unknown): string;
export interface StagedFileRecord {
  path: string;
  bytes: number;
  sha256: string;
  classification: string;
  contributors: string[];
}
export function verifyFiles(
  files: Map<string, Buffer>,
  expected: { files: StagedFileRecord[] },
): boolean;
