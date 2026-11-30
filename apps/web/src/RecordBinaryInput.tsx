import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { validByteaExtension } from '@xtea/model';

export type BinaryReadTracker = {
  pending: boolean;
  isPending: () => boolean;
  begin: (onCancel: () => void) => { valid: () => boolean; finish: () => void };
  cancel: () => void;
};

/** Track every in-flight file separately. Cancellation invalidates callbacks
 * synchronously; unrelated fields remain editable while actions are gated. */
export function useBinaryReadTracker(): BinaryReadTracker {
  const active = useRef(new Map<object, () => void>());
  const mounted = useRef(true);
  const [count, setCount] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current.clear();
    };
  }, []);
  const begin = useCallback((onCancel: () => void) => {
    const token = {};
    active.current.set(token, onCancel);
    if (mounted.current) setCount(active.current.size);
    return {
      valid: () => active.current.has(token),
      finish: () => {
        if (active.current.delete(token) && mounted.current) setCount(active.current.size);
      },
    };
  }, []);
  const cancel = useCallback(() => {
    const callbacks = [...active.current.values()];
    active.current.clear();
    if (mounted.current) setCount(0);
    for (const callback of callbacks) callback();
  }, []);
  const isPending = useCallback(() => active.current.size > 0, []);
  return { pending: count > 0, isPending, begin, cancel };
}

const MAX_WIRE_LENGTH = 1_000_000;
const encode = (bytes: Uint8Array) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};
const decode = (text: string) => {
  const bytes = atob(text);
  if (btoa(bytes) !== text) throw new Error('バイナリの転送形式が不正です。');
  return Uint8Array.from(bytes, (byte) => byte.charCodeAt(0));
};

/** File bytes travel in a bounded JSON envelope, never as the guest field object.
 * BYTEA stores the Driver's Base64-encoded file bytes; BINARY/BLOB store raw bytes. */
export function RecordBinaryInput({
  type,
  value,
  typeValue,
  props,
  onChange,
  binaryReads,
  storedBytes = false,
}: {
  type: string;
  /** Editor maintenance transfers exact stored bytes, even for a BYTEA field. */
  storedBytes?: boolean;
  value: string | null;
  typeValue?: string | null;
  props: Pick<
    InputHTMLAttributes<HTMLInputElement>,
    'aria-label' | 'disabled' | 'aria-invalid' | 'aria-describedby'
  >;
  onChange: (value: string | null, extension: string) => void;
  binaryReads?: BinaryReadTracker;
}) {
  const wrapped = type === 'BYTEA' && !storedBytes;
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const sequence = useRef(0);
  const disabled = useRef(props.disabled);
  const latestChange = useRef(onChange);
  const currentRead = useRef<ReturnType<BinaryReadTracker['begin']> | undefined>(undefined);
  disabled.current = props.disabled;
  latestChange.current = onChange;
  useEffect(
    () => () => {
      sequence.current++;
      currentRead.current?.finish();
      currentRead.current = undefined;
    },
    [],
  );
  const caption = String(props['aria-label'] ?? 'バイナリ');
  const choose = async (file: File | undefined) => {
    const token = ++sequence.current;
    if (!file || disabled.current) return;
    const point = file.name.lastIndexOf('.');
    if (wrapped && point < 0) {
      setError('BYTEAファイルには拡張子が必要です。');
      return;
    }
    const extension = point < 0 ? '' : file.name.slice(point + 1);
    if (!validByteaExtension(extension)) {
      setError('ファイルの拡張子を確認してください。');
      return;
    }
    const innerLength = Math.ceil(file.size / 3) * 4;
    const wireLength = wrapped ? Math.ceil(innerLength / 3) * 4 : innerLength;
    if (wireLength > MAX_WIRE_LENGTH) {
      setError('この項目で扱えるファイルサイズを超えています。');
      return;
    }
    const ticket = binaryReads?.begin(() => {
      sequence.current++;
      currentRead.current = undefined;
      setReading(false);
    });
    currentRead.current = ticket;
    setReading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (token !== sequence.current || disabled.current || (ticket && !ticket.valid())) return;
      const encoded = encode(bytes);
      setError('');
      latestChange.current(wrapped ? btoa(encoded) : encoded, extension);
    } catch {
      if (token === sequence.current && !disabled.current && (!ticket || ticket.valid()))
        setError('ファイルを読み取れませんでした。');
    } finally {
      ticket?.finish();
      if (currentRead.current === ticket) currentRead.current = undefined;
      if (token === sequence.current) setReading(false);
    }
  };
  const download = () => {
    if (value === null) return;
    try {
      const stored = decode(value);
      const bytes = wrapped
        ? decode(new TextDecoder('utf-8', { fatal: true }).decode(stored))
        : stored;
      const suffix = typeValue && /^[A-Za-z0-9_-]{1,32}$/.test(typeValue) ? typeValue : 'bin';
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'attachment.' + suffix;
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setError('');
    } catch {
      setError('保存されたバイナリを開けません。元データは変更していません。');
    }
  };
  return (
    <div className="record-binary-input" aria-busy={reading}>
      <span aria-label={caption + 'の状態'}>{value === null ? '未設定' : '設定済み'}</span>
      <input
        type="file"
        aria-label={caption + 'を選択'}
        aria-invalid={props['aria-invalid']}
        aria-describedby={props['aria-describedby']}
        disabled={props.disabled || reading}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void choose(file);
        }}
      />
      <button
        type="button"
        className="button secondary small"
        aria-label={caption + 'をダウンロード'}
        disabled={value === null}
        onClick={download}
      >
        ダウンロード
      </button>
      <button
        type="button"
        className="button secondary small"
        aria-label={caption + 'を消去'}
        disabled={props.disabled || reading || value === null}
        onClick={() => {
          sequence.current++;
          setError('');
          onChange(null, '');
        }}
      >
        消去
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
