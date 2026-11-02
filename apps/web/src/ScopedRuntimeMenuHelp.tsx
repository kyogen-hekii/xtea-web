import { useRuntimeFetch } from './RuntimeRenderScope';
import type { RuntimeHelpMenu } from './RuntimeMenuHelp';
import { HelpControl } from './HelpViewer';

/** The granted menu ID is the only runtime selector; never send an owner path. */
export function ScopedRuntimeMenuHelp(props: { menu?: RuntimeHelpMenu; runtime?: boolean }) {
  const fetcher = useRuntimeFetch();
  return <HelpControl {...props} scoped fetcher={fetcher} />;
}
