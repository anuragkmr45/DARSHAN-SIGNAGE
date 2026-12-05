import { afterEach, beforeEach, expect, test, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  refs: [] as Array<{ current: unknown }>, index: 0,
  cleanups: [] as Array<() => void>, statuses: [] as string[],
}));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useRef: () => hooks.refs[hooks.index++],
  useState: (initial: string) => [initial, (value: string) => hooks.statuses.push(value)],
  useEffect: (effect: () => (() => void)) => { hooks.cleanups.push(effect()); },
}));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let canvasWrites: Array<{ field: string; value: unknown }>;
let canvas: { width: number; height: number; style: Record<string, string>; getContext: ReturnType<typeof vi.fn> };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const runFrame = () => {
  const [id, callback] = frames.entries().next().value!;
  frames.delete(id); callback(0);
};
const page = () => ({
  getViewport: vi.fn(({ scale }: { scale: number }) => ({ width: 640 * scale, height: 360 * scale })),
  render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })), cleanup: vi.fn(),
});
const document = (getPage: ReturnType<typeof vi.fn>) => ({ numPages: 2, getPage, destroy: vi.fn(async () => {}) });

async function mount(source = "/first.pdf", pageNumber = 1) {
  const { MediaPreview } = await import("./MediaPreview");
  hooks.index = 0;
  // Invoke the actual private PDF component/effect returned by production JSX.
  // The harness controls only React lifetime, PDF promises and a shared canvas.
  const outer = MediaPreview({ url: source, type: "application/pdf", pdfPage: pageNumber }) as any;
  const child = outer.props.children;
  child.type(child.props);
  const cleanup = hooks.cleanups[hooks.cleanups.length - 1];
  let active = true;
  const dispose = () => { if (active) { active = false; cleanup(); } };
  hooks.cleanups[hooks.cleanups.length - 1] = dispose;
  return dispose;
}

beforeEach(() => {
  vi.resetModules(); hooks.index = 0; hooks.cleanups = []; hooks.statuses = [];
  frames.clear(); nextFrame = 0; canvasWrites = [];
  const style = new Proxy({} as Record<string, string>, { set: (target, field, value) => {
    canvasWrites.push({ field: String(field), value }); target[String(field)] = value; return true;
  } });
  let width = 0, height = 0;
  canvas = { get width() { return width; }, set width(value) { canvasWrites.push({ field: "width", value }); width = value; },
    get height() { return height; }, set height(value) { canvasWrites.push({ field: "height", value }); height = value; },
    style, getContext: vi.fn(() => ({ setTransform: vi.fn() })) };
  hooks.refs = [{ current: { getBoundingClientRect: () => ({ width: 640, height: 360 }) } }, { current: canvas }];
  vi.stubGlobal("window", { devicePixelRatio: 1,
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: (id: number) => frames.delete(id) });
  vi.stubGlobal("ResizeObserver", undefined);
});
afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup());
  vi.doUnmock("pdfjs-dist/build/pdf.mjs"); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

test("disposal during the pdf.js import cannot create a late document loader or network task", async () => {
  const importGate = deferred<void>(); let importing = false, imported = false;
  const getDocument = vi.fn();
  vi.doMock("pdfjs-dist/build/pdf.mjs", async () => {
    importing = true; await importGate.promise; imported = true;
    return { GlobalWorkerOptions: { workerSrc: "" }, getDocument };
  });
  const dispose = await mount(); runFrame();
  await vi.waitFor(() => expect(importing).toBe(true));
  dispose(); const statuses = [...hooks.statuses];
  importGate.resolve(); await vi.waitFor(() => expect(imported).toBe(true)); await settle();
  expect(getDocument).not.toHaveBeenCalled();
  expect(canvasWrites).toEqual([]);
  expect(hooks.statuses).toEqual(statuses);
});

test("an old getPage result cannot resize or render into the replacement source/page canvas", async () => {
  const oldPageGate = deferred<ReturnType<typeof page>>(), oldPage = page(), currentPage = page();
  const oldDocument = document(vi.fn(() => oldPageGate.promise));
  const currentDocument = document(vi.fn(async () => currentPage));
  const oldLoadingDestroy = vi.fn(async () => {}), currentLoadingDestroy = vi.fn(async () => {});
  const getDocument = vi.fn(({ url }: { url: string }) => url === "/first.pdf"
    ? { promise: Promise.resolve(oldDocument), destroy: oldLoadingDestroy }
    : { promise: Promise.resolve(currentDocument), destroy: currentLoadingDestroy });
  vi.doMock("pdfjs-dist/build/pdf.mjs", () => ({ GlobalWorkerOptions: { workerSrc: "worker" }, getDocument }));
  const disposeOld = await mount(); runFrame();
  await vi.waitFor(() => expect(oldDocument.getPage).toHaveBeenCalledWith(1));
  disposeOld();
  const disposeCurrent = await mount("/replacement.pdf", 2); runFrame();
  await vi.waitFor(() => expect(hooks.statuses.at(-1)).toBe("ready"));
  expect(currentDocument.getPage).toHaveBeenCalledWith(2);
  expect(currentPage.render).toHaveBeenCalledTimes(1);
  const writes = [...canvasWrites], statuses = [...hooks.statuses];
  oldPageGate.resolve(oldPage); await settle();
  expect(oldPage.render).not.toHaveBeenCalled();
  expect(canvasWrites).toEqual(writes);
  expect(hooks.statuses).toEqual(statuses);
  expect(oldPage.cleanup).toHaveBeenCalledTimes(1);
  expect(oldDocument.destroy).toHaveBeenCalledTimes(1);
  expect(oldLoadingDestroy).not.toHaveBeenCalled();
  disposeCurrent();
  expect(currentDocument.destroy).toHaveBeenCalledTimes(1);
  expect(currentLoadingDestroy).not.toHaveBeenCalled();
});

test("disposal before the document resolves destroys only the loading owner and suppresses its rejection", async () => {
  const loading = deferred<ReturnType<typeof document>>(), destroy = vi.fn(async () => {});
  const getDocument = vi.fn(() => ({ promise: loading.promise, destroy }));
  vi.doMock("pdfjs-dist/build/pdf.mjs", () => ({ GlobalWorkerOptions: { workerSrc: "worker" }, getDocument }));
  const dispose = await mount(); runFrame(); await vi.waitFor(() => expect(getDocument).toHaveBeenCalledTimes(1));
  dispose(); const statuses = [...hooks.statuses];
  loading.reject(new Error("Worker was terminated")); await settle();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(canvasWrites).toEqual([]);
  expect(hooks.statuses).toEqual(statuses);
});

test("an active render remains cancellable and destroys the document without double-destroying its loader", async () => {
  const rendering = deferred<void>(), cancel = vi.fn(), currentPage = page();
  currentPage.render.mockReturnValue({ promise: rendering.promise, cancel });
  const currentDocument = document(vi.fn(async () => currentPage)), loadingDestroy = vi.fn(async () => {});
  vi.doMock("pdfjs-dist/build/pdf.mjs", () => ({ GlobalWorkerOptions: { workerSrc: "worker" },
    getDocument: () => ({ promise: Promise.resolve(currentDocument), destroy: loadingDestroy }) }));
  const dispose = await mount(); runFrame(); await vi.waitFor(() => expect(currentPage.render).toHaveBeenCalledTimes(1));
  dispose(); const statuses = [...hooks.statuses];
  rendering.reject(Object.assign(new Error("Canceled"), { name: "RenderingCancelledException" })); await settle();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(currentDocument.destroy).toHaveBeenCalledTimes(1);
  expect(loadingDestroy).not.toHaveBeenCalled();
  expect(hooks.statuses).toEqual(statuses);
});
