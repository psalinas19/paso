import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteCredits, usePrice } from "../account/credits";
import { reportReview } from "../account/api";
import { ACCOUNTS_URL } from "../account/server";
import { own, session } from "../account/space";
import type { Section } from "../settings/Settings";
import { db, loadPages, type Page, type Photo, type Review, type SavedPlot } from "../db";
import { fitView, type PlotView } from "../plot/evaluate";
import { START } from "../plot/surface";
import { useLiveQuery } from "dexie-react-hooks";
import { ApiError, getChat, isUnreachable, NotConnected, loadConfig, postCheck, postPlot, postCorrection, postExplain, postHint, postSolve, streamChat, type ChatMessage, type CheckResponse } from "../review/api";
import { enqueue, sendQueued, toReview } from "../review/queue";
import { recoverReviews } from "../backup/archive";
import { markPending } from "../backup/sync";
import { ImportError } from "../export/notebook";
import { insertFiles, loosenBackground, photosFrom } from "../import/document";
import { addCell, CellLayer, type CellLayerHandle } from "../python/CellLayer";
import { changeInBank, followReview, refreshBank, removeFromBank, saveToBank } from "../errors/bank";
import { exerciseOnPage, followExercise } from "../practice/rounds";
import type { OpenMark } from "../review/MarkCard";
import { mergeReview } from "../review/merge";
import type { ReviewState } from "../review/ReviewPanel";
import { Leaving } from "../ui/Leaving";
import { part } from "../ui/part";
import type { Cover } from "../ui/SidePanel";
import { SelectionBar, type SelectionBarHandle } from "./SelectionBar";
import { NotebookCanvas, type Tool } from "./NotebookCanvas";
import { cropped } from "./photos";
import { afterDoubleTap, onPencilDoubleTap } from "../native/pencil";
import { PagesPanel } from "./PagesPanel";
import type { Box } from "../strokes/geometry";
import { loadPrefs, PAPERS, savePrefs, useWritingPrefs } from "./prefs";
import { PEN_COLORS, PEN_SIZES, Toolbar, type MenuGroup, type MenuItem, type ToolKind } from "./Toolbar";

const ReviewPanel = part(() => import("../review/ReviewPanel").then((m) => m.ReviewPanel));
const MarkCard = part(() => import("../review/MarkCard").then((m) => m.MarkCard));
const PlotCard = part(() => import("../plot/PlotCard").then((m) => m.PlotCard));
const SurfaceCard = part(() => import("../plot/SurfaceCard").then((m) => m.SurfaceCard));
const PlotsPanel = part(() => import("../plot/PlotsPanel").then((m) => m.PlotsPanel));
const ExportDialog = part(() => import("../export/ExportDialog").then((m) => m.ExportDialog));
const ExerciseBar = part(() => import("../practice/ExerciseBar").then((m) => m.ExerciseBar));
const CropDialog = part(() => import("./CropDialog").then((m) => m.CropDialog));

/** The conversation once the backend has the answer to `message`, or null if it never gets there. */
async function finishedChat(reviewId: string, message: string, before: number): Promise<ChatMessage[] | null> {
  for (let tries = 0; tries < 5; tries++) {
    await new Promise((next) => setTimeout(next, 4000));
    const chat = await getChat(loadConfig(), reviewId).catch(() => null);
    if (chat && chat.length > before && chat.at(-2)?.content === message.trim()) return chat;
  }
  return null;
}

/** A notebook: the toolbar (React) on top of the drawing surface (NotebookCanvas). */
const TIP = own("tipped");
const canSignIn = !!ACCOUNTS_URL || !!session;

export function CanvasView({ notebookId, startPageId, openReviewId, split, tips, onError, onLibrary, onSettings, onStartOwn, onPlace, onMap, onSplit }: {
  notebookId: string;
  /** Open on this page (a practice exercise, a search hit) instead of the first one. */
  startPageId?: string;
  /** Open with this saved review in the panel (a search hit). */
  openReviewId?: string;
  /** Tell someone who has not reviewed anything yet how it is done. */
  tips: boolean;
  /** From the example notebook to one of their own. */
  onStartOwn(): void;
  /** Whether there are two pages side by side. */
  split: boolean;
  onError: (message: string) => void;
  onLibrary: () => void;
  /** Open Settings, on a given section or where it always opens. */
  onSettings: (section?: Section) => void;
  /** The page in view changed. */
  onPlace: (pageId: string) => void;
  /** Open the map on this page. */
  onMap: (pageId: string) => void;
  /** Turn the second page on or off. */
  onSplit: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<NotebookCanvas | null>(null);

  // The toolbar reopens the way it was left: same pen, same thickness.
  const [prefs] = useState(() => loadPrefs(PEN_COLORS.length, PEN_SIZES.length));
  const [active, setActive] = useState<ToolKind>(prefs.active);
  const [pen, setPen] = useState(prefs.pen);
  const [size, setSize] = useState(prefs.size);
  const { gestures, scribble } = useWritingPrefs();
  const [pagesOpen, setPagesOpen] = useState(false);
  const [where, setWhere] = useState({ current: 1, total: 1 });
  const [state, setState] = useState<{ canUndo: boolean; canRedo: boolean; hasSelection: boolean; photo: Photo | null }>({ canUndo: false, canRedo: false, hasSelection: false, photo: null });
  const [cropping, setCropping] = useState<Photo | null>(null);
  const layer = useRef<CellLayerHandle>(null);
  const bar = useRef<SelectionBarHandle>(null);
  const selected = useRef<[Box | null, boolean]>([null, false]);
  /** What a panel takes of the page: the rest is where everything else goes. */
  const [cover, setCover] = useState<Cover>({ right: 0, bottom: 0 });
  const coverRef = useRef(cover);
  coverRef.current = cover;
  /** The part of the page that no panel is over. */
  const room = () => ({ width: (hostRef.current?.clientWidth ?? 0) - coverRef.current.right, height: (hostRef.current?.clientHeight ?? 0) - coverRef.current.bottom });
  /** What was sent to be reviewed, until the answer comes. */
  const [asked, setAsked] = useState<{ pageId: string; box: Box } | null>(null);
  /** The review whose marks are to appear one by one. */
  const [fresh, setFresh] = useState("");
  const filePicker = useRef<HTMLInputElement>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState("");
  const placeRef = useRef(onPlace);
  placeRef.current = onPlace;
  const [exporting, setExporting] = useState(false);
  const [panel, setPanel] = useState<ReviewState | null>(null);
  // The card open beside a mark on the page, and whether it stays when writing resumes.
  const [card, setCard] = useState<OpenMark | null>(null);
  const [pinned, setPinned] = useState(false);
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  const cardRef = useRef(card);
  cardRef.current = card;
  // Every review of this notebook: the canvas draws their marks beside the ink.
  const reviews = useLiveQuery(() => db.reviews.where("notebook_id").equals(notebookId).toArray(), [notebookId]);
  // Reviews asked for offline and still waiting to be sent.
  const waiting = useLiveQuery(() => db.queue.where("notebook_id").equals(notebookId).count(), [notebookId]) ?? 0;
  // A notebook of an archived semester is read, not written on (SPEC 5).
  const readOnly = useLiveQuery(async () => {
    const notebook = await db.notebooks.get(notebookId);
    const subject = notebook && (await db.subjects.get(notebook.subject_id));
    return !!(subject && (await db.semesters.get(subject.semester_id))?.archived);
  }, [notebookId]) ?? false;
  // Python cells of this notebook, over the paper. The photos go under the ink: the canvas draws those.
  const cells = useLiveQuery(() => db.cells.where("notebook_id").equals(notebookId).filter((c) => !c.picture).toArray(), [notebookId]) ?? [];
  const pages = useLiveQuery(() => loadPages(notebookId), [notebookId]);
  /** The page in view. */
  const here = pages?.[where.current - 1];
  useEffect(() => {
    // Reviews made on another device since: they are on the server, not in the notebook. Best effort.
    const config = loadConfig();
    if (config.url && config.token && navigator.onLine) void recoverReviews(config, notebookId).catch(() => {});
  }, [notebookId]);
  // Practice: the exercise that lives on the page in view, if this notebook holds a round.
  const rounds = useLiveQuery(() => db.practice.where("notebook_id").equals(notebookId).toArray(), [notebookId]);
  const pageIds = useMemo(() => pages?.map((p) => p.id), [pages]);
  const practising = rounds?.length ? exerciseOnPage(rounds, pageIds?.[where.current - 1]) : undefined;
  // The graph open over the page, the list of saved ones, and a reading in progress.
  const [graph, setGraph] = useState<SavedPlot | null>(null);
  const [graphPinned, setGraphPinned] = useState(false);
  const graphPinnedRef = useRef(false);
  graphPinnedRef.current = graphPinned;
  const [graphsOpen, setGraphsOpen] = useState(false);
  const [plotting, setPlotting] = useState(false);
  const graphs = useLiveQuery(() => db.plots.where("notebook_id").equals(notebookId).count(), [notebookId]) ?? 0;
  const [backOnline, setBackOnline] = useState(false);
  const checkPrice = usePrice("check"), plotPrice = usePrice("plot");
  // Until the first review of their own: what to do next, one line at a time.
  const [tipped, setTipped] = useState(() => !tips || localStorage.getItem(TIP) === "1");
  const tip = useLiveQuery(async () => !tipped && !(await db.notebooks.get(notebookId))?.example && !(await db.reviews.filter((r) => !r.example).count()), [tipped, notebookId]);
  const hideTip = () => {
    localStorage.setItem(TIP, "1");
    setTipped(true);
  };
  useEffect(() => {
    // Arriving from a search hit: show the review that matched.
    if (!openReviewId) return;
    let alive = true;
    void db.reviews.get(openReviewId).then((found) => {
      if (alive && found) setPanel({ kind: "result", review: found });
    });
    return () => {
      alive = false;
    };
  }, [openReviewId]);
  useEffect(() => {
    // The connection is back: say so, but send nothing. Each review costs money (SPEC 6.9).
    const online = () => setBackOnline(true);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);
  // What the one-shot eraser returns to.
  const writingTool = useRef<"pen" | "highlighter">(prefs.active);

  const tool = useMemo<Tool>(() => {
    if (active === "pen") return { kind: "pen", color: PEN_COLORS[pen].value, size: PEN_SIZES[size].value };
    if (active === "highlighter") return { kind: "highlighter", color: "#ffd400", size: 12 };
    return { kind: active };
  }, [active, pen, size]);

  useEffect(() => {
    const c = new NotebookCanvas(hostRef.current!, inkRef.current!, overlayRef.current!, notebookId, {
      onError,
      onState: (next) => {
        setState(next);
        // Something was written, erased or moved: the server's copy is now behind.
        if (next.canUndo || next.canRedo) markPending(notebookId);
      },
      onEraseEnd: () => setActive(writingTool.current),
      onPage: (current, total) => {
        setWhere({ current, total });
        const pageId = c.currentPageId();
        if (pageId) placeRef.current(pageId);
      },
      onMark: (mark, x, y) => {
        setPinned(false);
        setCard({ mark, x, y });
      },
      onSelection: (box, photo) => {
        selected.current = [box, photo];
        bar.current?.place(box, photo);
      },
      // The card stays beside its mark while the page moves (SPEC 6.4). Nothing to do, and no render, without one.
      onView: (view) => {
        layer.current?.place(view);
        const at = cardRef.current && c.markPosition(cardRef.current.mark);
        if (at) setCard((now) => now && { ...now, ...at });
      },
      // Writing again puts an unpinned card away: it would be in the way of the pen.
      onInk: () => {
        if (!pinnedRef.current) setCard(null);
        if (!graphPinnedRef.current) setGraph(null);
      },
    }, startPageId);
    canvas.current = c;
    return () => c.destroy();
    // startPageId is left out on purpose: it only matters when the notebook opens.
  }, [notebookId, onError]);

  useEffect(() => canvas.current?.setTool(tool), [tool, notebookId]);
  useEffect(() => canvas.current?.setGestures(gestures), [gestures, notebookId]);
  useEffect(() => canvas.current?.setReadOnly(readOnly), [readOnly, notebookId]);
  useEffect(() => canvas.current?.setReviews(reviews ?? [], fresh), [reviews, notebookId, fresh]);
  // The panel gone, the page has all the room again.
  const covering = !!panel || graphsOpen;
  useEffect(() => {
    if (!covering) setCover({ right: 0, bottom: 0 });
  }, [covering]);
  // What the panel talks about stays in sight beside it.
  const wrong = panel?.kind === "result" && panel.review.verification.steps.find((s) => s.status === "error");
  const about = panel?.kind === "result" ? { pageId: panel.review.page_id, box: panel.review.box, strokeIds: wrong ? panel.review.step_strokes?.[wrong.step_id] : undefined } : panel?.kind === "loading" ? asked : null;
  const spot = about && `${about.pageId}/${about.box}/${"strokeIds" in about ? about.strokeIds?.[0] : ""}`;
  useEffect(() => {
    const pane = hostRef.current?.parentElement;
    pane?.style.setProperty("--cover-right", `${cover.right}px`);
    pane?.style.setProperty("--cover-bottom", `${cover.bottom}px`);
    const covered = cover.right || cover.bottom;
    canvas.current?.setCovered(cover.right, cover.bottom, covered && about ? about : undefined);
    // The review itself is replaced with every help asked for: only another place of the page moves the page.
  }, [cover.right, cover.bottom, spot, notebookId]);
  useEffect(() => canvas.current?.setScribbleErase(scribble), [scribble, notebookId]);
  useEffect(() => savePrefs({ active, pen, size }, writingTool.current), [active, pen, size]);

  // Native app only: the Apple Pencil double tap arms the one-shot eraser, and undoes that if repeated.
  useEffect(() => onPencilDoubleTap(() => setActive((now) => afterDoubleTap(now, writingTool.current))), []);

  const choose = (kind: ToolKind) => {
    if (kind === "pen" || kind === "highlighter") writingTool.current = kind;
    setActive(kind);
  };

  const closeExport = useCallback(() => setExporting(false), []);

  /** Send the lasso selection, or the whole page in view, to the backend and show how it was read and verified. */
  const review = async (wholePage = false) => {
    const snapshot = wholePage ? canvas.current?.pageSnapshot() : canvas.current?.selectionSnapshot();
    if (!snapshot) {
      if (wholePage) onError("Esta página está en blanco: no hay nada que revisar.");
      return;
    }
    setAsked({ pageId: snapshot.pageId, box: snapshot.box });
    setPanel({ kind: "loading", since: Date.now() });
    hideTip();
    const selection = { notebookId, pageId: snapshot.pageId, box: snapshot.box, strokes: snapshot.strokes };
    const slug = await subjectSlug();
    const image = await snapshot.image;
    // A review of a practice page is an attempt at its exercise: the backend keeps score.
    const exerciseId = rounds?.length ? exerciseOnPage(rounds, snapshot.pageId)?.exercise.id : undefined;
    const requestId = crypto.randomUUID();
    const park = async (reason: string) => {
      await enqueue(selection, slug, image, exerciseId, requestId);
      setPanel({ kind: "queued", reason, pending: await db.queue.where("notebook_id").equals(notebookId).count() });
    };
    try {
      // No connection: keep it for later instead of failing (SPEC 6.9).
      if (!navigator.onLine) return await park("No hay conexión.");
      const started = performance.now();
      const result = await postCheck(loadConfig(), image, slug, snapshot.strokes, exerciseId, requestId);
      const saved = toReview(result, selection, (performance.now() - started) / 1000);
      setFresh(saved.id);
      await db.reviews.put(saved); // kept on the iPad: readable later without connection
      await scored(result);
      setPanel({ kind: "result", review: saved });
      // Done with it: what is left on the page is the marks. After a failure it stays, to try again.
      if (!wholePage) canvas.current?.deselect();
    } catch (error) {
      const message = (error as Error).message;
      // The backend could not be reached at all: nothing was spent, so the request is worth keeping.
      // Or it took too long and is probably done by now: sent again with its id, it is not paid twice.
      if (isUnreachable(message)) await park(message.startsWith("El backend tardó") ? "El backend tardó demasiado en responder." : "No se pudo conectar con el backend.");
      else setPanel({ kind: "error", message, connect: canSignIn && (error instanceof NotConnected || (error instanceof ApiError && error.status === 401)) });
    }
  };
  /** The slug the backend reads this notebook's subject as: it decides notation and checks. */
  const subjectSlug = async () => {
    const notebook = await db.notebooks.get(notebookId);
    const subject = notebook && (await db.subjects.get(notebook.subject_id));
    return !subject || subject.template === "generic" ? "general" : subject.template;
  };
  /** Read the selected equation and open its graph (SPEC 6.10). The graph is kept with the page. */
  const plot = async () => {
    const snapshot = canvas.current?.selectionSnapshot();
    if (!snapshot || plotting) return;
    setPlotting(true);
    try {
      const found = await postPlot(loadConfig(), await snapshot.image, await subjectSlug());
      if (!found.plottable || !found.tree) {
        // Said plainly, with what it cost: nothing is drawn rather than something made up.
        onError(`No puedo graficarla: ${found.reason}. (Leerla costó ${plotPrice ?? `${found.cost_usd.toFixed(3)} USD`}.)`);
        return;
      }
      const saved: SavedPlot = {
        id: crypto.randomUUID(), notebook_id: notebookId, page_id: snapshot.pageId, created_at: Date.now(),
        latex: found.latex, label: found.label, variable: found.variable, tree: found.tree, view: fitView(found.tree),
        ...(found.variable2 ? { variable2: found.variable2, surface: START } : {}),
      };
      await db.plots.put(saved);
      setGraphPinned(false);
      setGraph(saved);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setPlotting(false);
    }
  };
  /** An answer that scored a practice attempt: update the round, and the bank if a mistake was overcome. */
  const scored = async (response: CheckResponse) => {
    await followExercise(response.exercise);
    // Best effort: the bank screen fetches it again anyway.
    if (response.progress?.overcome) await refreshBank(loadConfig()).catch(() => {});
  };
  /** Apply the backend's answer to the review on screen and to its copy on the iPad. */
  const applyTo = async (review: Review, request: (review: Review) => Promise<CheckResponse>) => {
    const started = performance.now();
    const response = await request(review);
    // Read again: a chat answer or another help may have been saved while this one was on its way.
    const next = mergeReview((await db.reviews.get(review.id)) ?? review, response, (performance.now() - started) / 1000);
    await db.reviews.put(next);
    // A correction can take a saved "mistake" back out of the error bank.
    await followReview(next.id, response.errors);
    await scored(response);
    // The panel follows only if it is showing this same review.
    setPanel((now) => (now?.kind === "result" && now.review.id === next.id ? { kind: "result", review: next } : now));
  };
  const update = async (request: (review: Review) => Promise<CheckResponse>) => {
    if (panel?.kind === "result") await applyTo(panel.review, request);
  };
  const carded = card && reviews?.find((r) => r.id === card.mark.reviewId);
  const actions = {
    onCorrect: (stepId: string, latex: string) => update((r) => postCorrection(loadConfig(), r.id, stepId, latex)),
    onHint: () => update((r) => postHint(loadConfig(), r.id)),
    onExplain: () => update((r) => postExplain(loadConfig(), r.id)),
    onSolve: () => update((r) => postSolve(loadConfig(), r.id)),
    onChat: async (message: string, onText: (soFar: string) => void, attach: boolean) => {
      if (panel?.kind !== "result") return;
      const asked = panel.review;
      const image = attach ? await canvas.current?.selectionSnapshot()?.image : undefined;
      let reply;
      try {
        reply = await streamChat(loadConfig(), asked.id, message, onText, image);
      } catch (error) {
        // Cut off on the way, but the backend finishes and keeps it: look there before asking (and paying) again.
        const kept = await finishedChat(asked.id, message, (asked.chat ?? []).length);
        if (!kept) throw error;
        const next: Review = { ...((await db.reviews.get(asked.id)) ?? asked), chat: kept };
        await db.reviews.put(next);
        setPanel((now) => (now?.kind === "result" && now.review.id === next.id ? { kind: "result", review: next } : now));
        return;
      }
      // Read again: the review may have gained a hint or a correction meanwhile.
      const current = (await db.reviews.get(asked.id)) ?? asked;
      const next: Review = {
        ...current,
        chat: [...(current.chat ?? []), { role: "user", content: message, ...(image ? { attached: true } : {}) }, { role: "assistant", content: reply.answer }],
        cost_usd: current.cost_usd + reply.cost_usd,
        month_spend_usd: reply.usage.month_spend_usd,
        budget_usd: reply.usage.budget_usd,
      };
      await db.reviews.put(next);
      setPanel((now) => (now?.kind === "result" && now.review.id === next.id ? { kind: "result", review: next } : now));
    },
  };
  const bankActions = {
    onSaveError: async (stepId: string) => {
      if (panel?.kind === "result") await saveToBank(loadConfig(), panel.review, stepId);
    },
    onChangeError: async (id: number, change: Parameters<typeof changeInBank>[2]) => void (await changeInBank(loadConfig(), id, change)),
    onRemoveError: (id: number) => removeFromBank(loadConfig(), id),
    onReport: async (note: string, share: boolean) => {
      if (panel?.kind !== "result") return 0;
      const { refunded, credits } = await reportReview(loadConfig(), panel.review.id, note, share);
      noteCredits(credits);
      await db.reviews.update(panel.review.id, { reported: true });
      return refunded;
    },
  };
  const failed = (what: string) => () => onError(`No se pudo ${what}.`);
  /** Run a command on the page at the centre of the screen, then rebuild if it changed the pages. */
  const onPage = (action: (pageId: string) => Promise<unknown>, what: string) => () => {
    const pageId = canvas.current?.currentPageId();
    if (!pageId) return;
    // Every surface that shows this notebook, this one included, hears of it from the action itself.
    void action(pageId).catch(failed(what));
  };
  /** Pages of a PDF, or pictures, after the page in view. */
  const insert = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])], after = canvas.current?.currentPageId();
    input.value = "";
    if (!files.length || !after) return;
    setImporting("Importando…");
    insertFiles(files, notebookId, after, (done, total) => setImporting(`Importando: ${done} de ${total}`))
      .then((first) => loadPages(notebookId).then((pages) => canvas.current?.goToPage(pages.findIndex((p) => p.id === first))))
      .catch((error) => onError(error instanceof ImportError ? error.message : "No se pudo importar el archivo."))
      .finally(() => setImporting(""));
  };
  /** Photos on the page in view, where it is being looked at. */
  const addPhotos = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])], at = canvas.current?.centre();
    input.value = "";
    if (!files.length || !at) return;
    setImporting("Agregando la foto…");
    photosFrom(files, notebookId, at)
      .then((photos) => photos.forEach((photo) => canvas.current?.addPhoto(photo)))
      .catch((error) => onError(error instanceof ImportError ? error.message : "No se pudo agregar la foto. Revisa el espacio libre del iPad."))
      .finally(() => setImporting(""));
  };
  const add: MenuGroup[] = [
    {
      title: "Agregar a esta hoja",
      items: [
        { label: "Foto…", run: () => photoPicker.current?.click() },
        {
          label: "Celda de Python",
          run: () => {
            const at = canvas.current?.centre();
            if (at) void addCell(notebookId, at).catch(failed("agregar la celda"));
          },
        },
      ],
    },
    { title: "Agregar al cuaderno", items: [{ label: "PDF o imágenes como hojas…", run: () => filePicker.current?.click() }] },
  ];
  /** Kept out of the menu until there is something behind them. */
  const saved: MenuItem[] = [
    ...(reviews?.length ? [{ label: `Revisiones guardadas (${reviews.length})`, run: () => setPanel({ kind: "history" }) }] : []),
    ...(waiting ? [{ label: `Revisiones en espera (${waiting})`, run: () => setPanel({ kind: "queue" }) }] : []),
    ...(graphs ? [{ label: `Gráficas guardadas (${graphs})`, run: () => setGraphsOpen(true) }] : []),
  ];
  const menu: MenuGroup[] = [
    { title: "Revisar", items: [{ label: `Revisar la página completa${checkPrice ? ` · ${checkPrice}` : ""}`, run: () => void review(true) }, ...saved] },
    {
      title: `Hojas · ${where.current} de ${where.total}`,
      items: [
        // An archived notebook is read, not changed; a printed page hides its paper.
        ...(readOnly || !here || here.asset_id ? [] : [{
          label: "Papel de esta hoja", choices: PAPERS, value: here.background,
          choose: (id: string) => {
            canvas.current?.setBackground(id as Page["background"]);
            markPending(notebookId);
          },
        }]),
        ...(here?.asset_id && !readOnly ? [{ label: "Soltar la imagen de esta hoja para moverla o recortarla", run: onPage(loosenBackground, "soltar la imagen") }] : []),
        { label: "Ver y ordenar las páginas…", run: () => setPagesOpen(true) },
        { label: "Hojas relacionadas", run: () => here && onMap(here.id) },
      ],
    },
    {
      title: "Cuaderno",
      items: [
        { label: split ? "Volver a una sola hoja" : "Ver dos hojas a la vez", run: onSplit },
        { label: "Exportar…", run: () => setExporting(true) },
      ],
    },
  ];

  return (
    <>
      <div ref={hostRef} className="canvas-host">
        <div ref={inkRef} className="ink" />
        <canvas ref={overlayRef} className="overlay" />
      </div>
      {cells.length > 0 && pageIds && <CellLayer ref={layer} cells={cells} pageIds={pageIds} view={() => canvas.current?.at} readOnly={readOnly} />}
      <input ref={filePicker} type="file" hidden multiple accept="application/pdf,.pdf,image/*" onChange={(e) => insert(e.currentTarget)} />
      <input ref={photoPicker} type="file" hidden multiple accept="image/*" onChange={(e) => addPhotos(e.currentTarget)} />
      <Leaving>{state.hasSelection && !readOnly && panel?.kind !== "loading" && (
        <SelectionBar
          ref={(handle) => {
            bar.current = handle;
            handle?.place(...selected.current);
          }}
          photo={!!state.photo}
          room={room}
          onReview={() => void review()}
          onPlot={() => void plot()}
          onCrop={() => setCropping(state.photo)}
          onTurn={() => canvas.current?.turnPhoto()}
          onStack={(direction) => canvas.current?.stackPhoto(direction)}
          onDuplicate={() => canvas.current?.duplicateSelection()}
          onDelete={() => canvas.current?.deleteSelection()}
          onDone={() => canvas.current?.deselect()}
        />
      )}</Leaving>
      {cropping && (
        <CropDialog photo={cropping} onDone={(crop) => canvas.current?.changePhoto((p) => (p.id === cropping.id ? cropped(p, crop) : p))} onClose={() => setCropping(null)} />
      )}
      {/* Seen when the page changes, and then out of the way. */}
      <div key={`${where.current}/${where.total}`} className="page-indicator" aria-live="off">
        Página {where.current} de {where.total}
      </div>
      <Toolbar
        active={active}
        pen={pen}
        size={size}
        canUndo={state.canUndo}
        canRedo={state.canRedo}
        readOnly={readOnly}
        onTool={choose}
        onPen={(i) => {
          setPen(i);
          choose("pen");
        }}
        onSize={setSize}
        onUndo={() => canvas.current?.undo()}
        onRedo={() => canvas.current?.redo()}
        onSettings={() => onSettings()}
        onLibrary={onLibrary}
        add={add}
        menu={menu}
      />
      {readOnly && <div className="banner readonly" role="status">Semestre archivado: este cuaderno es de solo lectura.</div>}
      <Leaving>{importing && <div className="banner" role="status">{importing}</div>}</Leaving>
      <Leaving>{plotting && <div className="banner" role="status">Leyendo la ecuación para graficarla…</div>}</Leaving>
      {graph?.variable2 && (
        <SurfaceCard
          key={graph.id}
          plot={graph}
          pinned={graphPinned}
          onPin={() => setGraphPinned((p) => !p)}
          onView={(surface) => void db.plots.update(graph.id, { surface })}
          onClose={() => setGraph(null)}
        />
      )}
      {graph && !graph.variable2 && (
        <PlotCard
          key={graph.id}
          plot={graph}
          pinned={graphPinned}
          onPin={() => setGraphPinned((p) => !p)}
          onView={(view: PlotView) => void db.plots.update(graph.id, { view })}
          onClose={() => setGraph(null)}
        />
      )}
      <Leaving>{graphsOpen && (
        <PlotsPanel
          notebookId={notebookId}
          onCover={setCover}
          onOpen={(saved) => {
            setGraph(saved);
            setGraphsOpen(false);
          }}
          onClose={() => setGraphsOpen(false)}
        />
      )}</Leaving>
      {practising && <ExerciseBar key={practising.exercise.id} {...practising} />}
      <Leaving>{pagesOpen && (
        <PagesPanel
          notebookId={notebookId}
          current={where.current - 1}
          onGo={(index) => {
            canvas.current?.goToPage(index);
            setPagesOpen(false);
          }}
          readOnly={readOnly}
          onError={onError}
          onClose={() => setPagesOpen(false)}
        />
      )}</Leaving>
      {card && carded && (
        <MarkCard
          key={`${card.mark.reviewId}-${card.mark.stepId}`}
          open={card}
          review={carded}
          pinned={pinned}
          bounds={room()}
          onPin={() => setPinned((p) => !p)}
          onHint={() => applyTo(carded, (r) => postHint(loadConfig(), r.id))}
          onOpenReview={() => {
            setPanel({ kind: "result", review: carded });
            setCard(null);
          }}
          onClose={() => setCard(null)}
        />
      )}
      {backOnline && waiting > 0 && (
        <div className="banner" role="status">
          Volvió la conexión y hay {waiting === 1 ? "una revisión" : `${waiting} revisiones`} en espera.{" "}
          <button type="button" onClick={() => { setPanel({ kind: "queue" }); setBackOnline(false); }}>Ver</button>{" "}
          <button type="button" aria-label="Cerrar aviso" onClick={() => setBackOnline(false)}>✕</button>
        </div>
      )}
      <Leaving>{exporting && <ExportDialog notebookId={notebookId} onClose={closeExport} onError={onError} />}</Leaving>
      <Leaving>{panel && (
        <ReviewPanel
          state={panel}
          hasSelection={state.hasSelection}
          notebookId={notebookId}
          actions={{ ...actions, ...bankActions }}
          onSendQueued={(item) => sendQueued(loadConfig(), item)}
          onOpen={(opened) => setPanel({ kind: "result", review: opened })}
          onConnect={() => onSettings("account")}
          onStartOwn={onStartOwn}
          onCover={setCover}
          onClose={() => setPanel(null)}
        />
      )}</Leaving>
      {tip && !panel && !readOnly && (
        <div className="tip" role="status">
          <span>{state.hasSelection ? <>Ahora toca <b>Revisar</b>, junto a lo que encerraste.</>
            : active === "lasso" ? "Rodea tu desarrollo con el lápiz, sin tocar otra cosa."
              : <>Escribe un ejercicio con sus pasos. Para revisarlo, toca el <b>lazo</b> y enciérralo.</>}</span>
          <button type="button" aria-label="Quitar la ayuda" onClick={hideTip}>✕</button>
        </div>
      )}
    </>
  );
}
