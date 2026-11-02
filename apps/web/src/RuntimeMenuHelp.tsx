import { useContext } from 'react';
import { trackedFetch } from './activity';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ScopedRuntimeMenuHelp } from './ScopedRuntimeMenuHelp';
import { HelpControl } from './HelpViewer';

export type RuntimeHelpMenu = {
  name: string;
  url?: string;
  projectId?: string;
  menuId?: string;
  help?: { kind: 'external'; url: string } | { kind: 'project' } | { kind: 'blocked' };
};
/** Session.browseHelp always uses the selected menu. S26 authorizes host files
 * and destinations; HTML/PDF display never receives application-origin access. */
export function RuntimeMenuHelp(props: { menu?: RuntimeHelpMenu; runtime?: boolean }) {
  const scope = useContext(RuntimeRenderScopeContext);
  return scope.role === 'runtime' ? (
    <ScopedRuntimeMenuHelp {...props} />
  ) : (
    <HelpControl {...props} fetcher={trackedFetch} />
  );
}
