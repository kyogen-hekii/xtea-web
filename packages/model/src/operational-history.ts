export type OperationalPolicy = { logDays: number; segmentKiB: number; outputSeconds: number };
export type ActivityOutcome =
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'rejected'
  | 'unsupported'
  | 'interrupted';
export type ActivityRecord = {
  sessionEvent?: 'ACT' | 'END' | 'ERR' | 'START_FAILED';
  phase?: 'direct' | 'login-start' | 'login-end' | 'admission';
  timerTick?: true;
  actor: string;
  sessionId: string;
  executionId: string;
  documentId: string;
  revision: number;
  functionId: string;
  frameId?: string;
  parentFrameId?: string;
  startedAt: string;
  endedAt?: string;
  outcome: ActivityOutcome;
  returnCode?: string;
  commits?: number;
  error?: string;
  lines?: { kind: 'status' | 'process'; text: string }[];
  omitted?: number;
};
export type RetainedDownload = { run: string; output: string; name: string; expiresAt: number };
export type OperationalHistory = {
  downloads?: RetainedDownload[];
  policy: OperationalPolicy;
  entries: { segment: string; record: ActivityRecord & { part: number } }[];
  next?: string;
};
