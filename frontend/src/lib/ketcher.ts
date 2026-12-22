/**
 * The one place the app talks to Ketcher outside the editor component itself.
 * Storybook aliases this module to a stub (.storybook/main.ts) so no story starts
 * the Indigo worker and its 12 MB WASM in the browser test run.
 *
 * Previews do not go through Ketcher's `IndigoService` at all. They post their render request
 * straight to its Indigo worker and read the reply through `addEventListener`. That sidesteps two
 * defects in `ketcher-standalone@3.21.0`'s `IndigoService`, both rooted in
 * `_indigoWorker ??= new Worker(…)` — one worker, shared by every service ever constructed:
 *
 * 1. **A response resolves at most one pending call, but consumes them all.**
 *    `generateImageAsBase64` does `EE.once(GenerateImageAsBase64, action)` and `action`
 *    resolves only `if (msg.inputData === inputData)`, so of two overlapping renders one is
 *    dropped and its promise never settles.
 * 2. **The newest service steals the channel.** The constructor does
 *    `this.worker.onmessage = …` — an assignment, not `addEventListener` — so only the last
 *    service built hears anything. Mounting the sketcher builds one (`ketcher-editor.tsx`), and
 *    unmounting it restores nothing.
 *
 * A listener added with `addEventListener` hears every reply whoever holds `onmessage`, and it
 * never takes `onmessage` from the sketcher. What this still relies on:
 *
 * - **Ordering.** The worker is only reachable through a service's `worker` field, so one
 *   service is built here, once, and its constructor takes `onmessage`. That is harmless because
 *   it happens first: the `/_auth` layout prewarms on mount, long before anyone can open the
 *   sketcher, which waits on the same chunk. Built after a sketcher, it would cut that sketcher off.
 * - **Ketcher's internals:** the `worker` field, the message shape, and the command number below.
 *   Recheck all three on every Ketcher upgrade.
 *
 * One known side effect: a preview's reply also reaches the sketcher's `onmessage`. If the user
 * is exporting an image from the sketcher at that very moment, defect 1 can swallow that export.
 * It is the only sketcher operation that could be affected.
 */

// By path, since the package does not export it. The build emits the worker's own reference under
// the same content-hashed name. A Ketcher upgrade that renames the file fails the build here.
import indigoWasmUrl from '../../node_modules/ketcher-standalone/dist/binaryWasm/indigo-ketcher-1.49.0.wasm?url';

/** Enough of `IndigoService` to reach the worker it shares; not in the public typings. */
interface WorkerHolder {
  worker: Worker;
}

/** What the worker posts back (`handle` in ketcher-standalone's `indigoWorker` bundle). */
interface Reply {
  type: number;
  inputData?: string;
  payload?: string;
  hasError?: boolean;
  error?: string;
}

/** `Command.GenerateImageAsBase64`, which ketcher-standalone does not export. */
const GENERATE_IMAGE_COMMAND = 10;

let workerPromise: Promise<Worker> | undefined;

/**
 * Puts the WASM in the HTTP cache, where the worker then finds it. The worker fetches it once, as
 * it starts: if that fails it never answers anything again, and there is no way to replace it.
 * Downloading here first means a failure can be retried, and that the render timeout below does
 * not run while a slow connection is still downloading. (A private window's cache is too small for
 * the uncompressed 12 MB that nginx serves, so there the worker still downloads it again.)
 */
async function downloadIndigoWasm(): Promise<void> {
  const response = await fetch(indigoWasmUrl);
  if (!response.ok) throw new Error(`Could not load Indigo (HTTP ${response.status})`);
  // Only a body read to the end is complete, and cached.
  await response.arrayBuffer();
}

/**
 * Ketcher's Indigo worker, reached once and lazily: building the service starts the worker, which
 * compiles the 12 MB Indigo WASM, so none of it may land in the initial chunk. The service built
 * to reach it is dropped straight away; nothing here ever calls one.
 *
 * The `binaryWasm` build serves the WASM as its own file, streamed into the worker, instead of
 * as base64 inside 21 MB of JS. `ketcher-editor.tsx` must import the very same path: a second
 * path would be a second copy of the module, with a second worker and a second Indigo.
 */
function indigoWorker(): Promise<Worker> {
  workerPromise ??= Promise.all([import('ketcher-standalone/dist/binaryWasm'), downloadIndigoWasm()])
    .then(([module]) => {
      const service = new module.StandaloneStructServiceProvider().createStructService({});
      return (service as unknown as WorkerHolder).worker;
    })
    .catch((error: unknown) => {
      // A kept rejection would fail every later render until the page is reloaded.
      workerPromise = undefined;
      throw error;
    });
  return workerPromise;
}

/**
 * Long enough that a cold WASM compile (~1.3 s) is never cut short, short enough that a
 * response which is never coming stops holding a spinner up — a worker blocked by CSP, say.
 */
const RENDER_TIMEOUT_MS = 30_000;

async function generateSvg(structure: string): Promise<string> {
  const worker = await indigoWorker();

  return new Promise<string>((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      worker.removeEventListener('message', onReply);
    };
    // Matched by structure, not by request: two calls for the same structure both take the
    // first reply, which is the same picture.
    const onReply = (event: MessageEvent<Reply>) => {
      const { type, inputData, payload, hasError, error } = event.data;
      if (type !== GENERATE_IMAGE_COMMAND || inputData !== structure) return;
      settle();
      // Indigo answers with bare base64, not a data URL.
      if (hasError) reject(new Error(error ?? 'Rendering the structure failed'));
      else resolve(`data:image/svg+xml;base64,${payload}`);
    };
    const timer = setTimeout(() => {
      settle();
      reject(new Error('Rendering the structure timed out'));
    }, RENDER_TIMEOUT_MS);

    worker.addEventListener('message', onReply);
    // The shape `IndigoService.generateImageAsBase64` posts.
    worker.postMessage({
      type: GENERATE_IMAGE_COMMAND,
      data: {
        struct: structure,
        outputFormat: 'svg',
        options: {
          'render-coloring': true,
          'render-label-mode': 'terminal-hetero',
          'render-implicit-hydrogens-visible': true,
          'render-stereo-style': 'ext',
        },
      },
    });
  });
}

/**
 * Starts the whole cold path early — module fetch, worker spawn, WASM compile — so a
 * screen that is about to show a structure does not pay for it at the moment it draws.
 * The throwaway render matters: fetching the module is most of the cost, but Indigo
 * does not compile until something is actually rendered.
 *
 * Called once, when the authenticated shell mounts (`routes/_auth.tsx`): reaction schemes
 * are on most pages. Nothing else needs to call it — a cold `renderStructure` simply waits
 * for the same initialisation.
 *
 * Fire and forget. Failures are swallowed on purpose — this is an optimisation, and
 * the real call reports the problem if there turns out to be one.
 */
export function prewarmKetcher(): void {
  generateSvg('C').catch(() => {});
}

/**
 * Renders a molfile or rxnfile to an SVG `data:` URL.
 *
 * Deliberately not memoised. `ketcher-standalone` holds its Indigo worker as a module
 * singleton, which every struct service — this one and the editor's alike — shares, so
 * once anything has rendered on the page the WASM is compiled and a call costs 4–8 ms.
 * Caching that bought nothing but an unbounded Map keyed by whole molfiles, and an object
 * URL nothing could know when to revoke. The result is a plain string with no lifetime of
 * its own; whoever displays it owns it, and a structure that comes back into view is
 * simply rendered again.
 */
export function renderStructure(structure: string): Promise<string> {
  return generateSvg(structure);
}
