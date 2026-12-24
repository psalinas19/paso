// Runs Python cells, one at a time, in a worker that starts with the first one.
import type { Cell } from "../db";

export interface CellRequest { id: string; book: string; code: string }
export type CellResponse =
  | { id: string; kind: "status"; text: string }
  | ({ id: string; kind: "done" } & NonNullable<Cell["output"]>);

type Output = NonNullable<Cell["output"]>;
let worker: Worker | null = null;
let running: { id: string; status(text: string): void; done(output: Output): void } | null = null;
let last: Promise<unknown> = Promise.resolve();
const cancelled = new Set<string>();

function open(): Worker {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data }: MessageEvent<CellResponse>) => {
    if (data.id !== running?.id) return;
    if (data.kind === "status") running.status(data.text);
    else running.done({ ok: data.ok, text: data.text, images: data.images });
  };
  w.onerror = () => {
    worker = null;
    running?.done({ ok: false, text: "No pude arrancar Python en este navegador.", images: [] });
  };
  return w;
}

/** Run a cell. `book` is its notebook: its cells share variables. Never rejects: what goes wrong is the output. */
export function runCell(id: string, book: string, code: string, status: (text: string) => void): Promise<Output> {
  cancelled.delete(id);
  status("En espera…");
  const mine = last.then(() => new Promise<Output>((resolve) => {
    if (cancelled.delete(id)) return resolve({ ok: false, text: "Detenida.", images: [] });
    const done = (output: Output) => {
      running = null;
      resolve(output);
    };
    running = { id, status, done };
    worker ??= open();
    worker.postMessage({ id, book, code } satisfies CellRequest);
  }));
  last = mine;
  return mine;
}

/** Stop a cell. One already running takes the interpreter with it, and with that the variables of every cell. */
export function stopCell(id: string) {
  if (running?.id !== id) return void cancelled.add(id);
  worker?.terminate();
  worker = null;
  running.done({ ok: false, text: "Detenida. Las variables de las demás celdas se perdieron: vuelve a ejecutarlas.", images: [] });
}
