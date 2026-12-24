/// <reference lib="webworker" />
// Python for the cells of a notebook, off the main thread: a cell that never
// ends must not freeze the pen, and stopping it is ending this worker.
//
// The interpreter is served with the app (/pyodide/); numpy, matplotlib and the
// rest come from Pyodide's own CDN the first time a cell imports them.
import type { PyodideInterface } from "pyodide";
import type { CellRequest, CellResponse } from "./run";

declare const __PYODIDE_VERSION__: string;
const PACKAGES = `https://cdn.jsdelivr.net/pyodide/v${__PYODIDE_VERSION__}/full/`;

// Runs in Python, once. Cells of the same notebook share their variables.
const SETUP = `
import sys, io, base64, traceback, warnings
from pyodide.code import eval_code_async
_books = {}
warnings.filterwarnings("ignore", message=".*non-interactive.*")

def _figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    found = []
    for number in plt.get_fignums()[:4]:
        data = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # about the library's own insides, not the cell
            plt.figure(number).savefig(data, format="png", dpi=130, bbox_inches="tight")
        found.append("data:image/png;base64," + base64.b64encode(data.getvalue()).decode())
    plt.close("all")
    return found

async def _run(book, code):
    space = _books.setdefault(book, {"__name__": "__main__"})
    try:
        value = await eval_code_async(code, space, filename="celda")
        if value is not None:
            print(repr(value))
        return True, _figures()
    except BaseException as error:
        # Only the lines of the cell: the interpreter's own say nothing to who wrote it.
        trace = error.__traceback__
        while trace is not None and trace.tb_frame.f_code.co_filename != "celda":
            trace = trace.tb_next
        sys.stderr.write("".join(traceback.format_exception(type(error), error, trace, limit=6)))
        return False, _figures()
`;

let starting: Promise<PyodideInterface> | null = null;
const say = (message: CellResponse) => self.postMessage(message);

async function start(): Promise<PyodideInterface> {
  const base = new URL(`/pyodide/${__PYODIDE_VERSION__}/`, self.location.origin).href;
  const { loadPyodide } = (await import(/* @vite-ignore */ `${base}pyodide.mjs`)) as typeof import("pyodide");
  const python = await loadPyodide({ indexURL: base, packageBaseUrl: PACKAGES, env: { MPLBACKEND: "AGG", HOME: "/home/pyodide" } });
  await python.runPythonAsync(SETUP);
  return python;
}

self.onmessage = async ({ data }: MessageEvent<CellRequest>) => {
  const { id, book, code } = data;
  let text = "";
  try {
    if (!starting) say({ id, kind: "status", text: "Preparando Python…" });
    const python = await (starting ??= start());
    const print = { batched: (line: string) => void (text.length < 20_000 && (text += `${line}\n`)) };
    python.setStdout(print);
    python.setStderr(print);
    let missing = "";
    await python.loadPackagesFromImports(code, {
      messageCallback: (m) => m.startsWith("Loading") && say({ id, kind: "status", text: "Descargando bibliotecas…" }),
      errorCallback: (m) => (missing = m),
    }).catch((e: Error) => (missing = e.message));
    say({ id, kind: "status", text: "Ejecutando…" });
    const run = python.globals.get("_run");
    const result = await run(book, code);
    const [ok, images] = result.toJs() as [boolean, string[]];
    result.destroy();
    run.destroy();
    if (!ok && missing) text += "\nNo pude descargar una biblioteca. La primera vez hace falta conexión.\n";
    say({ id, kind: "done", ok, text: text.length >= 20_000 ? `${text.slice(0, 20_000)}\n… (salida cortada)` : text.trimEnd(), images });
  } catch (error) {
    starting = null; // so the next try starts over
    say({ id, kind: "done", ok: false, text: `No pude arrancar Python: ${(error as Error).message}`, images: [] });
  }
};
