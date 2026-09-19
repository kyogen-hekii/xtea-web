import type { ModelDocument, ModelFunction, RecordValues } from '@xtea/model';
import { ScriptLauncher } from './ScriptLauncher';

export function RecordForm({
  id,
  document,
  fn,
  definitionRevision,
  recordKey,
  copy,
  inspect,
  initialValues,
  onClose,
  onSaved,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  recordKey?: RecordValues;
  copy?: boolean;
  inspect?: boolean;
  initialValues?: RecordValues;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <ScriptLauncher
      id={id}
      document={document}
      fn={fn}
      definitionRevision={definitionRevision}
      parameters={
        recordKey
          ? { ...recordKey, ...(!copy && !inspect ? { INSTANCE_MODE: 'EDIT' } : {}) }
          : { ...initialValues, INSTANCE_MODE: 'ADD' }
      }
      embedded
      autoStart
      initialAction={copy ? 'copy' : undefined}
      onClose={onClose}
      onFinished={(state) => {
        if (state.commits) onSaved();
        else onClose();
      }}
    />
  );
}
