import { useRef, useState } from 'react';
import { CheckpointConflictError, ListClosedError } from './api';
import { checkpointRetry, type CheckpointRetry } from './workspace-requests';

type Recovery = {
  resume: () => Promise<void>;
  current: () => boolean;
};

/** The retry is scoped to the original request and its live screen generation. */
export function useWorkspaceReadRecovery() {
  const [recovery, setRecovery] = useState<Recovery>();
  const [retrying, setRetrying] = useState(false);
  const dispatching = useRef(false);
  const operation = useRef(0);
  const available = recovery?.current() ? recovery : undefined;

  async function run<T>(
    send: (retry?: CheckpointRetry) => Promise<T>,
    accept: (result: T) => void,
    refuse: (error: unknown) => void,
    isCurrent: () => boolean,
  ) {
    const generation = ++operation.current;
    const current = () => generation === operation.current && isCurrent();
    let retry: CheckpointRetry | undefined;
    async function deliver() {
      try {
        const value = await send(retry);
        if (!current()) return;
        setRecovery(undefined);
        accept(value);
      } catch (error) {
        if (!current()) return;
        if (error instanceof CheckpointConflictError) {
          retry = undefined;
          setRecovery({
            current,
            resume: async () => {
              retry ??= checkpointRetry(error);
              await deliver();
            },
          });
        } else if (error instanceof ListClosedError) {
          setRecovery(undefined);
        }
        refuse(error);
      }
    }
    setRecovery(undefined);
    await deliver();
  }

  return {
    run,
    retrying,
    button: available && (
      <button
        type="button"
        className="button secondary"
        disabled={retrying}
        onClick={async () => {
          if (dispatching.current || !available.current()) return;
          dispatching.current = true;
          setRetrying(true);
          try {
            await available.resume();
          } finally {
            dispatching.current = false;
            setRetrying(false);
          }
        }}
      >
        読取の再試行を要求
      </button>
    ),
  };
}
