import { useState } from 'react';
import { businessFlow, businessFlows, type BusinessFlow, type ModelDocument } from '@xtea/model';
import { Modal } from './components';
import { errorMessage } from './api';
import { ModelerPrintPreview, type ModelerPrintScene } from './ModelerPrintPreview';
import { erPrintScene } from './ModelerPrintScenes';
import { flowCanvasBounds } from './ModelerFlowCanvas';
import { FlowPrint } from './ModelerFlowPresentation';

export function flowForPrint(document: ModelDocument, id: string): BusinessFlow {
  const flow = businessFlow(document, id);
  if (flow.diagnostics.size)
    throw new Error('業務フローに未解決の定義があります。業務フロー画面で修正してください。');
  return flow;
}

export function ModelerDiagramOutput({
  document,
  group,
}: {
  document: ModelDocument;
  group: string;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('er');
  const [error, setError] = useState('');
  const [scene, setScene] = useState<ModelerPrintScene>();
  const [flow, setFlow] = useState<BusinessFlow>();
  const flows = open && !flow ? businessFlows(document) : [];
  return (
    <>
      <button
        className="button secondary"
        onClick={() => {
          setKind('er');
          setError('');
          setOpen(true);
        }}
      >
        図の印刷
      </button>
      {open && !scene && !flow && (
        <Modal title="図の印刷" onClose={() => setOpen(false)}>
          <div className="system-editor">
            <label>
              印刷する図{' '}
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  setError('');
                }}
              >
                <option value="er">現在の関連図（検索で絞り込まない）</option>
                {flows.map((e) => (
                  <option value={e.id} key={e.id}>
                    業務フロー — {e.attributes.Name || e.attributes.ID}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button secondary"
              onClick={() => {
                try {
                  if (kind === 'er') setScene(erPrintScene(document, group));
                  else setFlow(flowForPrint(document, kind));
                } catch (cause) {
                  setError(errorMessage(cause));
                }
              }}
            >
              印刷プレビューを開く
            </button>
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
      {flow && (
        <Modal
          title="印刷プレビュー"
          width={1180}
          onClose={() => {
            setFlow(undefined);
            setOpen(false);
          }}
        >
          <FlowPrint document={document} flow={flow} bounds={flowCanvasBounds(flow)} />
        </Modal>
      )}
      {scene && (
        <ModelerPrintPreview
          scene={scene}
          onClose={() => {
            setScene(undefined);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
