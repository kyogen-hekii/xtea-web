import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import type { ExecutionState } from '@xtea/model';
import { activityTimeout } from './activity';

/** Output delivery is independent of return/navigation handling. Embedded
 * callers can suppress MENU without swallowing a completed child's files. */
export const ExecutionOutputContext = createContext<(state: ExecutionState) => void>(() => {});

export type ExecutionStartPhase = 'idle' | 'pending' | 'uncertain';
type StartState = { phase: ExecutionStartPhase; owner?: object; detached?: boolean };
export type ExecutionStartGuard = StartState & {
  begin: (owner: object) => boolean;
  complete: (owner: object) => void;
  uncertain: (owner: object) => void;
  detach: (owner: object) => void;
  acknowledge: (owner: object) => void;
};

/** Synchronously reserve the shell before a start is sent. A detached owner
 * keeps its reservation, which the shell may acknowledge explicitly. */
export function useExecutionStartGuard(): ExecutionStartGuard {
  const current = useRef<StartState>({ phase: 'idle' });
  const [state, setState] = useState<StartState>(current.current);
  const begin = useCallback((owner: object) => {
    if (current.current.phase !== 'idle') return false;
    current.current = { phase: 'pending', owner };
    setState(current.current);
    return true;
  }, []);
  const complete = useCallback((owner: object) => {
    if (current.current.owner !== owner) return;
    current.current = { phase: 'idle' };
    setState(current.current);
  }, []);
  const uncertain = useCallback((owner: object) => {
    if (current.current.owner !== owner) return;
    current.current = { ...current.current, phase: 'uncertain' };
    setState(current.current);
  }, []);
  const detach = useCallback((owner: object) => {
    if (current.current.owner !== owner || current.current.phase === 'idle') return;
    current.current = { ...current.current, detached: true };
    setState(current.current);
  }, []);
  const acknowledge = useCallback((owner: object) => {
    if (current.current.owner !== owner || current.current.phase !== 'uncertain') return;
    current.current = { phase: 'idle' };
    setState(current.current);
  }, []);
  return { ...state, begin, complete, uncertain, detach, acknowledge };
}

/** Recovery owners have no live request to finish their reservation. A real
 * departure detaches it without clearing uncertainty; StrictMode's immediate
 * effect replay does not count as an unmount. */
export function useExecutionRecoveryOwner(guard: ExecutionStartGuard): object {
  const owner = useRef({}).current;
  const activeDetach = useRef<ExecutionStartGuard['detach'] | undefined>(undefined);
  const detach = guard.detach;
  useEffect(() => {
    activeDetach.current = detach;
    return () => {
      if (activeDetach.current === detach) activeDetach.current = undefined;
      activityTimeout(() => {
        if (activeDetach.current !== detach) detach(owner);
      }, 0);
    };
  }, [detach, owner]);
  return owner;
}

export const ExecutionStartGuardContext = createContext<ExecutionStartGuard | undefined>(undefined);

/** The application shell handles MENU only after the entire invocation completes. */
export const ExecutionReturnContext = createContext<(state: ExecutionState) => boolean>(
  () => false,
);
