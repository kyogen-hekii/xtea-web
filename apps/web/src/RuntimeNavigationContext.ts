import { createContext } from 'react';

/** Navigation/version checks suspend modal presentation, never the retained invocation or input draft. */
export const RuntimeNavigationContext = createContext<
  | {
      visible: boolean;
      suspended?: boolean;
      edit?: () => void;
    }
  | undefined
>(undefined);
