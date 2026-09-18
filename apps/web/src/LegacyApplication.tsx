import { useEffect, useState } from 'react';
import type { RuntimeWorkspace } from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Notice } from './components';
import { LegacyWorkspace } from './LegacyWorkspace';
import { DepartmentApplication } from './DepartmentApplication';
import type { ProjectSection } from './ProjectWorkspace';

export function LegacyApplication({ id, section }: { id: string; section: ProjectSection }) {
  const [workspace, setWorkspace] = useState<RuntimeWorkspace>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    void api.api.projects[':id'].runtime
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) setWorkspace(data);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id, refresh]);
  if (error) return <Notice>{error}</Notice>;
  if (!workspace) return <Loading />;
  const inspect = section === 'definitions' || section === 'schema';
  const migration = section === 'migration';
  return (
    <div className="legacy-application">
      <nav className="workspace-modes" aria-label="作業の切り替え">
        <a href={`#/projects/${id}`} aria-current={!inspect && !migration ? 'page' : undefined}>
          <Icon name="table" />
          業務を使う
        </a>
        <a href={`#/projects/${id}/definitions`} aria-current={inspect ? 'page' : undefined}>
          <Icon name="code" />
          定義を調べる
        </a>
        <a href={`#/projects/${id}/migration`} aria-current={migration ? 'page' : undefined}>
          <Icon name="folder" />
          移行データ
        </a>
      </nav>
      {inspect || migration ? (
        <LegacyWorkspace key={section} id={id} initialSection={migration ? 'data' : 'tables'} />
      ) : workspace.definition ? (
        <DepartmentApplication
          id={id}
          workspace={workspace}
          onChanged={() => setRefresh((value) => value + 1)}
        />
      ) : (
        <div className="business-onboarding">
          <span className="feature-icon">
            <Icon name="table" size={28} />
          </span>
          <h2>業務を使う準備をしましょう</h2>
          <p>{workspace.reason}</p>
          <div className="heading-actions">
            <a className="button primary" href={`#/projects/${id}/migration`}>
              データを取り込む
              <Icon name="arrow" />
            </a>
            <a className="button secondary" href={`#/projects/${id}/definitions`}>
              取り込んだ定義を見る
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
