import { useCallback, useEffect, useRef, useState } from "react";
import { registerSW } from "virtual:pwa-register";
import { CanvasView } from "./canvas/CanvasView";
import { Tabs } from "./canvas/Tabs";
import * as workspace from "./canvas/workspace";
import { downloadNotebook, recoverNotebook } from "./backup/archive";
import { startSync } from "./backup/engine";
import { db, ensureFirstPage } from "./db";
import { ErrorsView } from "./errors/ErrorsView";
import { sweepPictures } from "./library/actions";
import { Library } from "./library/Library";
import { MapView } from "./map/MapView";
import { SearchView } from "./search/SearchView";
import { isNative } from "./native/pencil";
import { loadConfig } from "./review/api";
import { Settings } from "./settings/Settings";

const LAST_NOTEBOOK = "paso:last-notebook"; // what was kept before there were tabs

type Screen = "starting" | "notebooks" | "library" | "errors" | "search" | "map";

export function App() {
  const [screen, setScreen] = useState<Screen>("starting");
  const [open, setOpen] = useState(workspace.EMPTY);
  const [busy, setBusy] = useState("");
  // The page the map opens on, when it is reached from one.
  const [mapped, setMapped] = useState<string | undefined>(undefined);
  const [settings, setSettings] = useState(false);
  const [error, setError] = useState("");
  const [offlineReady, setOfflineReady] = useState(false);

  const openAt = useCallback(async (id: string, pageId?: string, reviewId?: string) => {
    const notebook = await db.notebooks.get(id);
    if (!notebook) return setError("Ese cuaderno ya no está en este equipo.");
    if (notebook.evicted) {
      // Its pages are on the server. An archived one was already here, reviews included; one from another device was not.
      setBusy("Descargando el cuaderno…");
      try {
        const subject = await db.subjects.get(notebook.subject_id);
        const archived = subject && (await db.semesters.get(subject.semester_id))?.archived;
        if (archived) await downloadNotebook(loadConfig(), id);
        else await recoverNotebook(loadConfig(), { id });
      } catch (failure) {
        return setError((failure as Error).message);
      } finally {
        setBusy("");
      }
    }
    setOpen((now) => workspace.open(now, id, pageId, reviewId));
    setScreen("notebooks");
  }, []);

  useEffect(() => {
    // Open straight onto what was open: writing should be one tap away.
    ensureFirstPage()
      .then(async (first) => {
        await sweepPictures().catch(() => {}); // tidying: it must not keep the app from opening
        const here = new Set((await db.notebooks.toArray()).filter((n) => !n.evicted).map((n) => n.id));
        let saved = workspace.only(workspace.restore(), here);
        const last = localStorage.getItem(LAST_NOTEBOOK) ?? first?.notebook_id;
        if (!saved.panes.length && !saved.tabs.length && last && here.has(last)) saved = workspace.open(saved, last);
        setOpen(saved);
        setScreen(saved.panes.length ? "notebooks" : "library");
      })
      .catch(() => setError("No se pudo abrir el almacenamiento de este navegador. ¿Estás en navegación privada?"));
    // Ask Safari not to evict the notes when the iPad runs low on space.
    void navigator.storage?.persist?.();
    // The native app carries its files inside: no service worker, and nothing to announce.
    if (!isNative) registerSW({ immediate: true, onOfflineReady: () => setOfflineReady(true) });
    // The server and the other devices follow in the background. Free and silent.
    return startSync();
  }, []);

  useEffect(() => {
    if (screen === "starting") return;
    workspace.save(open);
  }, [open, screen]);
  // A notebook deleted, or archived, while it was open has nothing left to show.
  const forgetMissing = async () => {
    const here = new Set((await db.notebooks.toArray()).filter((n) => !n.evicted).map((n) => n.id));
    setOpen((now) => workspace.only(now, here));
  };
  const back = () => setScreen("library");
  const wasLibrary = useRef(false);
  useEffect(() => {
    if (wasLibrary.current && screen === "notebooks") void forgetMissing();
    wasLibrary.current = screen !== "notebooks";
  }, [screen]);
  useEffect(() => {
    if (screen === "notebooks" && !open.panes.length) setScreen("library");
  }, [screen, open.panes.length]);

  useEffect(() => {
    if (!offlineReady) return;
    const timer = setTimeout(() => setOfflineReady(false), 6000);
    return () => clearTimeout(timer);
  }, [offlineReady]);

  const two = open.panes.length === 2;
  const tabbed = open.tabs.length > 1 || two;

  return (
    <>
      {screen === "notebooks" && tabbed && (
        <Tabs
          workspace={open}
          onOpen={(id) => void openAt(id)}
          onClose={(id) => setOpen((now) => workspace.close(now, id))}
          onAdd={back}
          onSplit={() => setOpen((now) => (now.panes.length === 2 ? workspace.unsplit(now) : workspace.split(now)))}
        />
      )}
      {screen === "notebooks" && (
        <div className={`panes${tabbed ? " tabbed" : ""}${two ? " two" : ""}`}>
          {open.panes.map((pane, index) => (
            <section
              key={pane.key}
              className={`pane${two && index === open.focus ? " focused" : ""}`}
              onPointerDownCapture={() => open.focus !== index && setOpen((now) => ({ ...now, focus: index }))}
            >
              <CanvasView
                notebookId={pane.notebookId}
                startPageId={pane.pageId}
                openReviewId={pane.reviewId}
                onError={setError}
                onPlace={(pageId) => setOpen((now) => workspace.remember(now, pane.key, pageId))}
                onLibrary={back}
                onSettings={() => setSettings(true)}
                onMap={(pageId: string) => {
                  setMapped(pageId);
                  setScreen("map");
                }}
                split={two}
                onSplit={() => setOpen((now) => (now.panes.length === 2 ? workspace.unsplit(now) : workspace.split(now)))}
              />
            </section>
          ))}
        </div>
      )}
      {screen === "library" && (
        <Library
          onOpen={(id, pageId) => void openAt(id, pageId)}
          onErrors={() => setScreen("errors")}
          onSearch={() => setScreen("search")}
          onMap={() => {
            setMapped(undefined);
            setScreen("map");
          }}
          onSettings={() => setSettings(true)}
          onError={setError}
        />
      )}
      {screen === "search" && <SearchView onBack={back} onOpen={(...to) => void openAt(...to)} />}
      {screen === "errors" && <ErrorsView onBack={back} onOpen={(...to) => void openAt(...to)} />}
      {screen === "map" && <MapView focus={mapped} onBack={back} onOpen={(...to) => void openAt(...to)} />}
      {settings && <Settings onClose={() => setSettings(false)} />}
      {busy && <div className="banner" role="status">{busy}</div>}
      {error && (
        <div className="banner banner-error" role="alert" onClick={() => setError("")}>
          {error} <span aria-hidden="true">✕</span>
        </div>
      )}
      {offlineReady && !error && (
        <div className="banner" role="status">
          Lista para usarse sin conexión.
        </div>
      )}
    </>
  );
}
