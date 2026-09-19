import { useEffect, useState } from 'react';
import { Icon } from './components';
import { Projects } from './Projects';
import { ProjectWorkspace, type ProjectSection } from './ProjectWorkspace';

function useRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const match =
    /^#\/projects\/([a-f0-9-]+)(?:\/(modeler|editor|run|schema|definitions|migration|designer))?$/.exec(
      hash,
    );
  return {
    id: match?.[1],
    section: (match?.[2] ?? 'modeler') as ProjectSection,
  };
}
export function App() {
  const route = useRoute();
  return (
    <div className="app-shell">
      <a
        href="#main"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        本文へ移動
      </a>
      <aside className="sidebar">
        <a className="brand" href="#/">
          <span className="brand-mark">
            <Icon name="grid" size={21} />
          </span>
          <span>
            X-TEA <span className="brand-web">Web</span>
          </span>
        </a>
        <div className="sidebar-caption">WORKSPACE</div>
        <a className="nav-link active" href="#/" aria-current={!route.id ? 'page' : undefined}>
          <Icon name="folder" />
          プロジェクト
        </a>
        <div className="sidebar-note">
          <Icon name="leaf" size={23} />
          <strong>自分の業務を、自分の手で。</strong>
          <p>
            小さくつくって、試しながら。
            <br />
            あなたの仕事に合うしくみへ。
          </p>
        </div>
        <div className="local-status">
          <span className="status-dot" />
          <span>このPCに保存</span>
          <span className="version">0.1</span>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span>ワークスペース</span>
          <span className="topbar-separator">/</span>
          <span>{route.id ? 'プロジェクト' : 'ホーム'}</span>
          <span className="build-badge">開発プレビュー</span>
        </header>
        <main id="main" tabIndex={-1}>
          {route.id ? (
            <ProjectWorkspace key={route.id} id={route.id} section={route.section} />
          ) : (
            <Projects />
          )}
        </main>
      </div>
    </div>
  );
}
