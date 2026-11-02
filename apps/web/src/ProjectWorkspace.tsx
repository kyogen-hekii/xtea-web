import { useEffect, useState } from 'react';
import type { Project } from '@xtea/model';
import { api, readResponse, errorMessage } from './api';
import { Icon, Notice, Loading } from './components';
import { ApplicationStudio } from './ApplicationStudio';
import { ProjectAssets } from './ProjectAssets';
import { ProjectWorkspaceFiles } from './ProjectWorkspaceFiles';
import { ProjectBackup } from './ProjectBackup';
import { ProjectUsers } from './ProjectUsers';
import { SubDbStatus } from './SubDbStatus';
import { HostAccess } from './HostAccess';

export type ProjectSection =
  | 'modeler'
  | 'editor'
  | 'run'
  | 'data'
  | 'schema'
  | 'definitions'
  | 'migration'
  | 'designer';
export function ProjectWorkspace({ id, section }: { id: string; section: ProjectSection }) {
  const [project, setProject] = useState<Project>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.api.projects[':id']
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) setProject(data.project);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id]);
  return (
    <div className="page workspace-page studio-page">
      <a href="#/" className="back-link">
        <Icon name="back" size={16} />
        プロジェクト一覧
      </a>
      {error ? (
        <Notice>{error}</Notice>
      ) : !project ? (
        <Loading />
      ) : (
        <>
          <div className="page-heading">
            <div>
              <p className="eyebrow">PROJECT</p>
              <h1>{project.name}</h1>
              <p className="subtitle">
                {project.description || 'モデルを設計して、業務アプリをつくる。'}
              </p>
            </div>
            <span className="pill neutral">
              {project.template === 'legacy' ? '取り込んだプロジェクト' : 'Webプロジェクト'}
            </span>
          </div>
          <ApplicationStudio project={project} section={section} />
          <SubDbStatus key={project.id} id={project.id} />
          <ProjectAssets id={project.id} />
          <ProjectWorkspaceFiles key={project.id} id={project.id} />
          <ProjectBackup id={project.id} />
          <ProjectUsers key={project.id} id={project.id} />
          <HostAccess key={'host-' + project.id} id={project.id} />
        </>
      )}
    </div>
  );
}
