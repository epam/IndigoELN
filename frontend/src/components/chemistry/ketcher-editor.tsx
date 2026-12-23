import { type ButtonsConfig, Editor } from 'ketcher-react';
// The same path as `@/lib/ketcher`, or the two would get separate Indigo workers.
import { StandaloneStructServiceProvider } from 'ketcher-standalone/dist/binaryWasm';

import 'ketcher-react/dist/index.css';

import { notifyError } from '@/lib/toast';

import type { Ketcher } from 'ketcher-core';

/**
 * The Ketcher sketcher itself. This module — and nothing else — imports ketcher-react,
 * so the ~8 MB of JS behind it stays in chunks that are only fetched when someone actually
 * draws something. Always reach it through `lazy(() => import(...))`.
 */

// One provider for the whole app: the Indigo WASM worker inside it is a singleton anyway.
const structServiceProvider = new StandaloneStructServiceProvider();

interface KetcherEditorProps {
  /** Called once the sketcher is live and its instance can be driven. */
  onReady: (ketcher: Ketcher) => void;
}

function KetcherEditor({ onReady }: KetcherEditorProps) {
  const buttons: ButtonsConfig = {
    sgroup: { hidden: true },
    rgroup: { hidden: true },
    'create-monomer': { hidden: true },
  };
  return (
    <Editor
      staticResourcesUrl=""
      structServiceProvider={structServiceProvider}
      errorHandler={(message: string) => notifyError(new Error(String(message)))}
      onInit={onReady}
      buttons={buttons}
    />
  );
}

export default KetcherEditor;
