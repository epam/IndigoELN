import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A miniature `ketcher-standalone`: one shared worker, and an `IndigoService` that reproduces
 * the two quirks `src/lib/ketcher.ts` steers around — see the comment at the top of that file.
 * The service stands in for the sketcher; previews only borrow it to reach the worker.
 *
 * Everything here is a claim about the vendored package, so if a Ketcher upgrade changes
 * this behaviour, this fake is what needs re-checking against `dist/main.js`.
 */
const fake = vi.hoisted(() => {
  /** Two of the worker's `Command` values; a reply carries the one it answers. */
  const CONVERT = 1;
  const GENERATE_IMAGE = 10;

  interface Response {
    type: number;
    inputData: string;
    hasError?: boolean;
    error?: string;
    payload?: string;
  }

  type Handler = (event: { data: Response }) => void;

  /** `var indigoWorker = new WorkerFactory()` — one worker, shared by every service. */
  const worker = {
    onmessage: null as Handler | null,
    listeners: new Set<Handler>(),
    /** Set to stop the worker answering at all, standing in for a CSP-blocked one. */
    silent: false,
    /** Runs as a request is posted, before any reply: lets a test act while a call is in flight. */
    onPost: null as (() => void) | null,
    addEventListener(_type: 'message', listener: Handler) {
      worker.listeners.add(listener);
    },
    removeEventListener(_type: 'message', listener: Handler) {
      worker.listeners.delete(listener);
    },
    postMessage(message: { type: number; data: { struct: string } }) {
      worker.onPost?.();
      if (worker.silent) return;
      const { type } = message;
      const { struct } = message.data;
      const data: Response =
        struct === 'broken'
          ? { type, inputData: struct, hasError: true, error: 'molfile loader: bad header' }
          : { type, inputData: struct, payload: type === CONVERT ? `ket(${struct})` : `svg(${struct})` };
      // Like a real Worker: the `onmessage` handler and every added listener hear each reply.
      setTimeout(() => {
        worker.onmessage?.({ data });
        for (const listener of [...worker.listeners]) listener({ data });
      }, 0);
    },
  };

  class FakeIndigoService {
    worker = worker;
    private listeners: { type: number; listener: (message: Response) => void }[] = [];

    constructor() {
      // Quirk 2: a plain assignment, so the newest service silences every earlier one.
      worker.onmessage = (event) => {
        // Quirk 1: `EE.once` drops *every* listener for that command on the first response,
        // matching or not.
        const fired = this.listeners.filter(({ type }) => type === event.data.type);
        this.listeners = this.listeners.filter(({ type }) => type !== event.data.type);
        for (const { listener } of fired) listener(event.data);
      };
    }

    generateImageAsBase64(inputData: string) {
      return this.call(GENERATE_IMAGE, inputData);
    }

    /** What the editor sends to load or save a reaction. */
    convert(inputData: string) {
      return this.call(CONVERT, inputData);
    }

    private call(type: number, inputData: string) {
      return new Promise<string>((resolve, reject) => {
        const listener = (message: Response) => {
          // Quirk 1 again: a response for someone else is silently ignored, and by then this
          // listener has already been removed — so that call can never settle.
          if (message.inputData !== inputData) return;
          if (message.hasError) reject(new Error(message.error));
          else resolve(message.payload!);
        };
        this.listeners.push({ type, listener });
        worker.postMessage({ type, data: { struct: inputData } });
      });
    }
  }

  return {
    worker,
    newService: () => new FakeIndigoService(),
    module: {
      StandaloneStructServiceProvider: class {
        createStructService() {
          return new FakeIndigoService();
        }
      },
    },
  };
});

vi.mock('ketcher-standalone/dist/binaryWasm', () => fake.module);

/** Fresh module state per test: the memoised worker is module-level. */
async function loadKetcher() {
  vi.resetModules();
  return import('@/lib/ketcher');
}

const fetchWasm = vi.fn<typeof fetch>();

beforeEach(() => {
  // A fresh body per call: a `Response` can be read only once.
  fetchWasm.mockReset().mockImplementation(async () => new Response('wasm'));
  vi.stubGlobal('fetch', fetchWasm);
  fake.worker.silent = false;
  fake.worker.onmessage = null;
  fake.worker.listeners.clear();
  fake.worker.onPost = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('renderStructure', () => {
  it('returns a data URL around Indigo’s bare base64', async () => {
    const { renderStructure } = await loadKetcher();
    await expect(renderStructure('CCO')).resolves.toBe('data:image/svg+xml;base64,svg(CCO)');
  });

  it('rejects with Indigo’s message when the render fails', async () => {
    const { renderStructure } = await loadKetcher();
    await expect(renderStructure('broken')).rejects.toThrow('molfile loader: bad header');
  });

  /**
   * Revisiting an experiment runs the route loader's prewarm again while the cached query lets
   * `SchemeEditor` mount in the same tick. Through Ketcher's own service the throwaway render
   * would consume the real one's listener and the scheme would show its skeleton forever.
   */
  it('survives a prewarm fired in the same tick', async () => {
    const { prewarmKetcher, renderStructure } = await loadKetcher();

    prewarmKetcher();
    await expect(renderStructure('RXN')).resolves.toBe('data:image/svg+xml;base64,svg(RXN)');
  });

  it('renders overlapping calls without losing one', async () => {
    const { renderStructure } = await loadKetcher();

    await expect(Promise.all([renderStructure('A'), renderStructure('B'), renderStructure('A')])).resolves.toEqual([
      'data:image/svg+xml;base64,svg(A)',
      'data:image/svg+xml;base64,svg(B)',
      'data:image/svg+xml;base64,svg(A)',
    ]);
    expect(fake.worker.listeners.size).toBe(0);
  });

  /** Opening the sketcher builds a second service, which takes the worker's only handler. */
  it('never touches the editor’s message channel', async () => {
    const { renderStructure } = await loadKetcher();
    await renderStructure('first');

    const editorService = fake.newService();
    const editorHandler = fake.worker.onmessage;

    await expect(renderStructure('second')).resolves.toBe('data:image/svg+xml;base64,svg(second)');
    expect(fake.worker.onmessage).toBe(editorHandler);
    await expect(editorService.convert('RXN')).resolves.toBe('ket(RXN)');
  });

  /**
   * Saving a reaction waits on the worker too. The same structure on both sides, because that
   * is the likely collision: the scheme on the page is the one the sketcher was opened with.
   */
  it('leaves the editor its reply when one arrives during a render', async () => {
    const { renderStructure } = await loadKetcher();
    await renderStructure('first');
    const editorService = fake.newService();

    const converted = editorService.convert('RXN');
    const rendered = renderStructure('RXN');

    await expect(converted).resolves.toBe('ket(RXN)');
    await expect(rendered).resolves.toBe('data:image/svg+xml;base64,svg(RXN)');
  });

  it('finishes a render during which the editor mounted', async () => {
    const { renderStructure } = await loadKetcher();
    await renderStructure('first');

    let editorService: ReturnType<typeof fake.newService> | undefined;
    fake.worker.onPost = () => {
      fake.worker.onPost = null;
      editorService = fake.newService();
    };

    await expect(renderStructure('preview')).resolves.toBe('data:image/svg+xml;base64,svg(preview)');
    await expect(editorService!.convert('RXN')).resolves.toBe('ket(RXN)');
  });

  /** A response that never comes must reject, not hold the frame's skeleton up forever. */
  it('rejects instead of hanging when nothing answers', async () => {
    vi.useFakeTimers();
    const { renderStructure } = await loadKetcher();
    fake.worker.silent = true;

    const pending = renderStructure('never');
    const assertion = expect(pending).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(fake.worker.listeners.size).toBe(0);
  });

  it('recovers on the next call after a timeout', async () => {
    vi.useFakeTimers();
    const { renderStructure } = await loadKetcher();

    fake.worker.silent = true;
    const timedOut = expect(renderStructure('never')).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(30_000);
    await timedOut;

    // Back to real timers: the fake worker answers through a `setTimeout`, so the recovery
    // render would never get its reply on the fake clock.
    vi.useRealTimers();
    fake.worker.silent = false;
    await expect(renderStructure('after')).resolves.toBe('data:image/svg+xml;base64,svg(after)');
  });

  /** The prewarm swallows its failure, so a kept rejection would break every later render unseen. */
  it('loads Ketcher again after a failed load', async () => {
    const { prewarmKetcher, renderStructure } = await loadKetcher();

    vi.doMock('ketcher-standalone/dist/binaryWasm', () => {
      throw new Error('offline');
    });
    prewarmKetcher();
    await expect(renderStructure('offline')).rejects.toThrow();

    vi.doMock('ketcher-standalone/dist/binaryWasm', () => fake.module);
    await expect(renderStructure('online')).resolves.toBe('data:image/svg+xml;base64,svg(online)');
  });

  /** The worker loads its WASM once and never retries, so it must not start before a download worked. */
  it.each([
    ['the network drops', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server answers with an error', () => Promise.resolve(new Response('', { status: 404 }))],
  ])('starts no worker when %s, and downloads the WASM again on the next render', async (_case, failure) => {
    const { renderStructure } = await loadKetcher();
    fetchWasm.mockImplementationOnce(failure);

    await expect(renderStructure('offline')).rejects.toThrow();
    expect(fake.worker.onmessage).toBeNull();

    await expect(renderStructure('online')).resolves.toBe('data:image/svg+xml;base64,svg(online)');
    expect(fetchWasm).toHaveBeenCalledTimes(2);
  });

  it('does not count the WASM download against the render timeout', async () => {
    vi.useFakeTimers();
    const { renderStructure } = await loadKetcher();
    fetchWasm.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(new Response('wasm')), 60_000)),
    );

    const settled = vi.fn();
    void renderStructure('slow').then(settled, settled);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fake.worker.onmessage).toBeNull();
    expect(settled).not.toHaveBeenCalled();

    // `waitFor` moves the fake clock on by itself.
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('data:image/svg+xml;base64,svg(slow)'), 5_000);
  });
});
