/**
 * Root: the dev gallery (#/dev/components) renders on its own with fixture data; everything else boots
 * DuckDB and the data, showing progress, then the shell. The boot run is shared, so leaving and returning
 * to the app does not load anything twice.
 */
import { lazy, Suspense, useState, useSyncExternalStore } from 'react';
import { getBootRun, retryBoot } from './lib/boot';
import { ErrorScreen, LoadingScreen } from './shell/BootScreens';
import { Shell } from './shell/Shell';
import { isGalleryHash } from './state/route';

const Gallery = lazy(() => import('./dev/Gallery'));

function subscribeHash(cb: () => void) {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

export function App() {
  const gallery = useSyncExternalStore(subscribeHash, () => isGalleryHash(window.location.hash));
  if (gallery) {
    return (
      <Suspense fallback={<p className="gallery">Loading the component gallery</p>}>
        <Gallery />
      </Suspense>
    );
  }
  return <Booted />;
}

function Booted() {
  const [run, setRun] = useState(getBootRun);
  const state = useSyncExternalStore(run.subscribe, run.getState);
  if (state.status === 'error') return <ErrorScreen state={state} onRetry={() => setRun(retryBoot())} />;
  if (state.status !== 'ready' || !state.result) return <LoadingScreen state={state} />;
  return <Shell result={state.result} />;
}
