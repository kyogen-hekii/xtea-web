import { createContext } from 'react';
import type { ExecutionState } from '@xtea/model';

/** Output delivery is independent of return/navigation handling. Embedded
 * callers can suppress MENU without swallowing a completed child's files. */
export const ExecutionOutputContext = createContext<(state: ExecutionState) => void>(() => {});

/** The application shell handles MENU only after the entire invocation completes. */
export const ExecutionReturnContext = createContext<(state: ExecutionState) => boolean>(
  () => false,
);
