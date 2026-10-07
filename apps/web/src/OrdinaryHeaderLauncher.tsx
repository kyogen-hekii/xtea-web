import { useState } from 'react';
import { primaryKey, type ModelDocument, type ModelFunction, type RecordValues } from '@xtea/model';
import { Notice } from './components';
import { HeaderPicker } from './HeaderDetailRunner';
import { ScriptLauncher } from './ScriptLauncher';

/** Ordinary XF300 launch selects keys only. All reads, actions, children and transactions
 * after selection belong to the exact same retained execution used by nested calls. */
export function OrdinaryHeaderLauncher({
  id,
  document,
  fn,
  definitionRevision,
  initialKey,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  initialKey?: RecordValues;
}) {
  const table = document.tables.find((item) => item.id === fn.table);
  const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
  const initial = Object.fromEntries(
    keys.map((key) => [key, initialKey?.[key] ?? initialKey?.[fn.table + '.' + key] ?? '']),
  );
  const [inputs, setInputs] = useState<RecordValues>(initial);
  const [selected, setSelected] = useState<RecordValues | undefined>(
    keys.length && keys.every((key) => initial[key] !== '') ? initial : undefined,
  );
  if (!table) return <Notice>見出しテーブルが見つかりません。</Notice>;
  return (
    <div className="function-runtime">
      <h2>{fn.name}</h2>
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
          <button className="button secondary" onClick={() => setSelected(undefined)}>
            見出しを選び直す
          </button>
          <ScriptLauncher
            key={JSON.stringify(selected)}
            id={id}
            fn={fn}
            document={document}
            definitionRevision={definitionRevision}
            parameters={selected}
            autoStart
            onFinished={() => setSelected(undefined)}
          />
        </>
      )}
    </div>
  );
}
