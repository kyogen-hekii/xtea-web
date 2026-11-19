import { useState } from 'react';
import {
  primaryKey,
  type ModelDocument,
  type ModelFunction,
  type RecordValues,
  type ExecutionState,
} from '@xtea/model';
import { HeaderPicker } from './HeaderDetailRunner';
import { ScriptLauncher } from './ScriptLauncher';
import { Notice } from './components';

/** Key selection is a preview. Ordinary and nested XF310 reads/edits use ScriptExecution. */
export function OrdinaryAggregateLauncher({
  id,
  document,
  fn,
  definitionRevision,
  initialKey,
  initialState,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  initialKey?: RecordValues;
  initialState?: ExecutionState;
}) {
  const table = document.tables.find((item) => item.id === fn.table);
  const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
  initialKey = initialState?.aggregateKey ?? initialKey;
  const initial = Object.fromEntries(
    keys.map((key) => [key, initialKey?.[key] ?? initialKey?.[fn.table + '.' + key] ?? '']),
  );
  const [inputs, setInputs] = useState<RecordValues>(initial);
  const [selected, setSelected] = useState<RecordValues | undefined>(
    keys.length && keys.every((key) => initial[key] !== '')
      ? initial
      : initialState && ['waiting', 'running'].includes(initialState.status)
        ? {} // Initial read/key-input may suspend before aggregateKey is published. Recover the run, not a picker.
        : undefined,
  );
  const [generation, setGeneration] = useState(0);
  const [message, setMessage] = useState('');
  if (!table) return <Notice>見出しテーブルが見つかりません。</Notice>;
  return (
    <div className="function-runtime">
      <h2>{fn.name}</h2>
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      {!selected ? (
        <>
          <form
            className="header-key-form"
            onSubmit={(event) => {
              event.preventDefault();
              setSelected({ ...inputs });
            }}
          >
            {keys.map((key) => (
              <label key={key}>
                {table.fields.find((field) => field.id === key)?.name ?? key}
                <input
                  aria-label={'見出しキー ' + key}
                  value={inputs[key] ?? ''}
                  required
                  onChange={(event) => setInputs({ ...inputs, [key]: event.target.value })}
                />
              </label>
            ))}
            <button className="button primary">見出しを開く</button>
          </form>
          <HeaderPicker id={id} fn={fn} keys={keys} onSelect={setSelected} />
        </>
      ) : (
        <>
          <button
            className="button secondary"
            onClick={() => {
              // Unmount cancellation does not call onFinished. Retire the initial
              // recovery snapshot before the picker can mount another launcher.
              setGeneration((value) => value + 1);
              setSelected(undefined);
              setMessage('');
            }}
          >
            見出しを選び直す
          </button>
          <ScriptLauncher
            key={JSON.stringify(selected) + ':' + generation}
            id={id}
            fn={fn}
            document={document}
            definitionRevision={definitionRevision}
            parameters={selected}
            initialState={generation === 0 ? initialState : undefined}
            autoStart
            aggregateInline
            onFinished={(state) => {
              // Initial recovery is single-use, including cancellation and stop.
              // Reselecting a header must start a new run rather than GET the terminal snapshot.
              setGeneration((value) => value + 1);
              if (state.status === 'completed' && state.aggregateSaved) {
                setMessage('見出しと明細をまとめて保存しました。');
                // A recovered initial read may not have supplied a key at mount.
                // Only the completed retained owner knows the key for the next invocation.
                setSelected(state.aggregateKey ?? selected);
              } else {
                setSelected(undefined);
                setMessage('');
              }
            }}
          />
        </>
      )}
    </div>
  );
}
