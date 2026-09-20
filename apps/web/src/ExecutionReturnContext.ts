import { createContext } from 'react';
import type { ExecutionState } from '@xtea/model';

/** The application shell handles MENU only after the entire invocation completes. */
export const ExecutionReturnContext = createContext<(state: ExecutionState) => boolean>(
  () => false,
);
