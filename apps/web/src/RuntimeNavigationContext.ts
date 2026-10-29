import { createContext } from 'react';

/** Navigation/version checks suspend modal presentation, never the retained invocation or input draft. */
export const RuntimeNavigationContext = createContext<
  | {
      visible: boolean;
      suspended?: boolean;
      edit?: () => void;
      /** Runtime-user shell can explicitly retire the live invocation before switching. */
      exitRuntime?: () => void;
    }
  | undefined
>(undefined);
