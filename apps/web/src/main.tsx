import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { releaseBoot } from './activity';
import { App } from './App';
import { initializeRuntimeTab } from './runtime-fetch';
import './styles.css';
import './legacy.css';
import './business.css';
import './designer.css';
import './studio.css';

/** Passive effects run children-first and in sibling order, so the App tree's
 * initial requests are already pending when this releases the boot hold. */
function BootSettled() {
  useEffect(releaseBoot, []);
  return null;
}

// Own the tab in every view, not only after its first runtime fetch. In
// particular an Editor reload must reserve an inherited runtime identity before
// a copied window can acquire it. Runtime delivery itself remains fail-closed.
async function boot() {
  await initializeRuntimeTab().catch(() => undefined);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
      <BootSettled />
    </StrictMode>,
  );
}
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void initializeRuntimeTab().catch(() => undefined);
});
void boot();
