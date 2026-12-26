// The notebook surface: pages stacked vertically, pen input, tools, pan/zoom.
//
// Plain imperative code on purpose. Ink, pan and zoom change on every pointer
// event; routing them through React state would re-render per event and add
// latency. React only owns the toolbar and talks to this class through methods.
import { liveQuery } from "dexie";
import { markPending } from "../backup/sync";
import { announce, follow, type LiveChange } from "../backup/live";
import { db, isPhoto, loadPages, loadStrokes, type Page, type Photo, type Review } from "../db";
import { MARK_RADIUS, markAnchor, markAt, marksFor, type Mark, type MarkTone } from "../review/marks";
import { selectionFrame } from "../review/frame";
import { STROKE_FORMAT_VERSION, type Point, type Stroke } from "../strokes/format";
import { boxOf, fractionInside, hitsStroke, inBox, unionBox, type Box, type XY } from "../strokes/geometry";
import { inkPath, trusted } from "../strokes/outline";
import { adjustShape, recognizeShape, shapePoints, type Shape } from "../strokes/shapes";
import { handlesOf, isScribble, scaleFactors, scribbleTargets, tapCommand, type Axes } from "./gestures";
import { draggedAngle, drawPhoto, inLasso, inOrder, layered, overCopies, photoAt, photoBox, stacked, transformed, withAngle } from "./photos";
import { landing, shifted, strayInk } from "./landing";
import { loadPicture, pictureOf } from "./pictures";
import { BACKGROUND_COLOR, BACKGROUND_LINE_WIDTH, backgroundLines, clampView, fitWidth, PAGE_H, PAGE_W, toPage, viewAtPage, zoomAt, type View, TOP } from "./view";
import { SPARE_TILES, tileKey, tilesAround, tileSize, type TileAt } from "./tiles";

export type Tool =
  | { kind: "pen" | "highlighter"; color: string; size: number }
  | { kind: "eraser" }
  | { kind: "lasso" };

export interface CanvasEvents {
  onError(message: string): void;
  /** `photo` is the one selected, when a single photo is all there is in the selection. */
  onState(state: { canUndo: boolean; canRedo: boolean; hasSelection: boolean; photo: Photo | null }): void;
  /** The one-shot eraser removed something and the pen lifted: go back to the pen. */
  onEraseEnd(): void;
  /** The page at the centre of the screen changed, or pages were added. Both 1-based counts. */
  onPage(current: number, total: number): void;
  /** A review mark was tapped; `x`, `y` are where it is on screen. */
  onMark(mark: Mark, x: number, y: number): void;
  /** The page scrolled or zoomed under whatever is anchored to it. */
  onView?(view: View): void;
  /** Where the selection is on screen, for the bar beside it; null without one, or while it is being dragged. */
  onSelection?(box: Box | null, photo: boolean): void;
  /** The pen started doing something on the paper (so a floating card can get out of the way). */
  onInk(): void;
}

const GAP = 16; // between pages, in page units
/** From the top of one page to the top of the next. */
export const PITCH = PAGE_H + GAP;
/** A touch this soon after the pen is a resting palm, not a gesture. */
const PALM_MS = 400;
/** Holding the pen still this long snaps the stroke to a shape. */
const HOLD_MS = 500;
/** A finger gesture this young when the pen lands was the hand arriving, not a deliberate pan. */
const PALM_UNDO_MS = 700;
/** Pointer events silent this long while the Pencil still moves: they are not coming. */
const POINTER_STALL_MS = 60;
/** Pointer ids at or below this are strokes driven from touch events (see `stylusTouch`). */
const TOUCH_ID = -1000;
// Screen px the pen may wander and still count as "still". A hand at rest trembles
// a millimetre or so, and each time it left a tighter circle the wait started over.
const HOLD_RADIUS = 12;
const ERASER_RADIUS = 10; // screen px
const HANDLE_RADIUS = 18; // screen px, touch target of a selection corner
const KNOB = 34; // screen px from a photo to the knob that turns it
/** A tap of a finger picks a photo up only if the pen has been away this long: a hand arriving to write is no tap. */
const PEN_AWAY_MS = 1500;
/** Dragging the selection this close to the top (the toolbar is there) or the bottom of the screen scrolls to what follows. */
const EDGE_TOP = 90, EDGE_BOTTOM = 70;
/** A lasso this small, in screen px, is a tap. */
const TAP_LASSO = 10;
const SELECT_COLOR = "#1d4ed8";
const DUPLICATE_OFFSET = 14; // page units: one grid square down and right
/** How much of the finger the page follows past its edge, and how long it takes to come back, in ms. */
const RUBBER = 0.32, SETTLE_MS = 260;
/** The marks of a review that just arrived appear one after another: each takes POP ms, STAGGER after the one before. */
const POP_MS = 320, STAGGER_MS = 110;

/** The version of a tile that must be drawn again. */
const STALE = -1;
/** How far the view can be from the scale the ink is drawn at, in the middle of a pinch, before it is drawn again; and how often, in ms. */
const STRETCH = 2.2, REDRAW_MS = 220;

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** Past its size, and back: something that lands. */
const easeBack = (t: number) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;

interface Drawn {
  stroke: Stroke;
  path: Path2D;
  box: Box;
}

/** A piece of the notebook, drawn once at the scale in use. Moving the page moves the pieces; it draws none again. */
interface Tile extends TileAt {
  el: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** What `version` was when it was drawn: another number means it is out of date. */
  version: number;
}

/** What there is to draw on a page, from the bottom up. */
interface Layers {
  under: Photo[];
  over: ({ photo: Photo } | { stroke: Drawn })[];
  marks: PlacedMark[];
}

interface PageState {
  page: Page;
  drawn: Drawn[];
  loaded: boolean;
  /** Strokes erased elsewhere while this page was being read: they must not come back with it. */
  gone?: Set<string>;
}



/** Undo unit: these strokes were replaced by those. Add = [] -> [s]; erase = [s] -> []. */
interface Op {
  before: Stroke[];
  after: Stroke[];
  /** The same for photos. */
  photos?: { before: Photo[]; after: Photo[] };
}

interface Selection {
  page: number;
  items: Drawn[];
  photos: Photo[];
  box: Box;
  /** Picked up without the lasso, by touching a photo: the pen writes as always anywhere else. */
  loose?: boolean;
}

type Current =
  | { mode: "ink"; id: number; page: number; points: Point[]; /** It landed without saying how hard. */ weightless: boolean; shape: Shape | null; base: Shape | null; snapFrom: XY; holdAnchor: XY; time: number }
  | { mode: "erase"; id: number; last: XY; at: XY; removed: Stroke[] }
  | { mode: "lasso"; id: number; page: number; points: XY[] }
  | { mode: "move" | "scale"; id: number; start: XY; now: XY; anchor: XY; axes: Axes; /** On screen: where it began, and where it is. */ from: XY; at: XY }
  /** Turning a photo by its knob. */
  | { mode: "turn"; id: number; start: XY; now: XY }
  /** The pen came down on a review mark: a tap opens it, and no ink is laid. */
  | { mode: "mark"; id: number; start: XY; mark: PlacedMark };

interface PlacedMark {
  mark: Mark;
  page: number;
  /** Centre of the mark, in the coordinates of its page. */
  anchor: [number, number];
  /** What it marks: the box of its strokes. */
  box: Box;
}

const MARK_COLORS: Record<MarkTone, string> = { correct: "#16803c", error: "#b42318", unverifiable: "#b54708", stale: "#98a2b3" };

/** A review mark: a white disc with a coloured ring and its sign, drawn as vectors like the ink. `t` is how much of it has appeared. */
function drawMark(ctx: CanvasRenderingContext2D, placed: PlacedMark, t = 1) {
  if (t <= 0) return;
  const { mark, anchor: [x, y], box } = placed;
  const color = MARK_COLORS[mark.tone], r = MARK_RADIUS;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (mark.stepId && mark.tone === "error") {
    // The line with the mistake is underlined (SPEC 6.4).
    ctx.beginPath();
    ctx.moveTo(box[0], box[3] + 2.5);
    ctx.lineTo(box[0] + (box[2] - box[0]) * easeOut(t), box[3] + 2.5);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  if (t < 1) {
    const k = easeBack(t);
    ctx.transform(k, 0, 0, k, x * (1 - k), y * (1 - k));
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = mark.stepId ? 1.3 : 2.2; // the single badge of a review is heavier
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (mark.tone === "correct") {
    ctx.moveTo(x - 3.2, y + 0.2);
    ctx.lineTo(x - 0.9, y + 2.6);
    ctx.lineTo(x + 3.4, y - 2.6);
  } else if (mark.tone === "error") {
    ctx.moveTo(x - 2.8, y - 2.8);
    ctx.lineTo(x + 2.8, y + 2.8);
    ctx.moveTo(x + 2.8, y - 2.8);
    ctx.lineTo(x - 2.8, y + 2.8);
  } else {
    // "!" for could-not-check; the same sign, greyed, for a review that is out of date.
    ctx.moveTo(x, y - 3.4);
    ctx.lineTo(x, y + 0.8);
    ctx.moveTo(x, y + 3.2);
    ctx.lineTo(x, y + 3.3);
  }
  ctx.stroke();
  ctx.restore();
}

const keyOf = (mark: Mark) => `${mark.reviewId}/${mark.stepId}`;

const writtenAt = (d: Drawn) => d.stroke.created_at;

/** The outline is worked out the first time it is drawn: a full page that comes into sight must not stop the finger. */
function makeDrawn(stroke: Stroke): Drawn {
  let path: Path2D | undefined;
  return {
    stroke,
    get path() {
      return (path ??= inkPath(stroke));
    },
    box: boxOf(stroke.points, stroke.size),
  };
}

function paint(ctx: CanvasRenderingContext2D, path: Path2D, color: string, tool: string) {
  ctx.globalAlpha = tool === "highlighter" ? 0.35 : 1;
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.globalAlpha = 1;
}

function drawBackground(ctx: CanvasRenderingContext2D, background: Page["background"], zoom: number) {
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of backgroundLines(background)) {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.strokeStyle = BACKGROUND_COLOR;
  ctx.lineWidth = Math.min(BACKGROUND_LINE_WIDTH, 1 / zoom); // up close the paper stays fine: only the ink grows
  ctx.stroke();
}

export class NotebookCanvas {
  private view: View = { s: 1, tx: 0, ty: 0 };
  private pages: PageState[] = [];
  private tool: Tool = { kind: "pen", color: "#111111", size: 1.8 };
  private current: Current | null = null;
  private selection: Selection | null = null;
  private hidden = new Set<string>(); // strokes and photos shown on the overlay while being moved
  /** The photos of the notebook, on whatever page, from the lowest to the highest. */
  private photos: Photo[] = [];
  /** Changes to photos on their way to the database: what it says meanwhile is old. */
  private saving = 0;
  private stale = false;
  private unwatch: { unsubscribe(): void };
  private edgeFrame = 0;
  private undoStack: Op[] = [];
  private redoStack: Op[] = [];
  private touches = new Map<number, XY>(); // fingers taking part in pan/zoom
  private lastPen = -Infinity;
  private gesture: { view: View; t: number } | null = null; // where the view was when fingers arrived
  /** The finger contact in progress, while it could still turn out to be a tap. */
  private tap: { t0: number; lastDown: number; fingers: number; travel: number; origins: Map<number, XY> } | null = null;
  private reviews: Review[] = [];
  private gestures = true;
  private scribbleErase = false;
  private readOnly = false;
  private shownPage = "";
  private velocity: XY = [0, 0]; // px per ms, for the glide after a flick
  private lastMove = 0;
  private glideFrame = 0;
  private holdTimer = 0;
  /** Identifier of the Pencil's touch while it is on the glass, as touch events report it. */
  private stylusId: number | null = null;
  private disposed = false;
  private octx: CanvasRenderingContext2D;
  private tiles = new Map<string, Tile>();
  /** Tiles nobody needs now, kept to be used again: making a canvas is slow. */
  private spare: Tile[] = [];
  /** The scale and the screen density the tiles are drawn for. */
  private drawnFor = { s: 0, dpr: 0 };
  private version = 0;
  /** What each page has on it, worked out once for all its tiles. */
  private layers = new Map<number, Layers>();
  private lastRender = 0;
  private renderFrame = 0;
  private renderTimer = 0;
  private renderFallback = 0;
  private aheadFrame = 0;
  /** Something besides the view changed since the ink was drawn: every tile is out of date. */
  private dirty = true;
  /** There is something on the overlay. Clearing an empty one costs as much as clearing a full one. */
  private overlaid = false;
  /** Where the surface is in the window, measured when something lands on it. */
  private frame: { left: number; top: number } | null = null;
  /** What rounding the view to whole points of the screen left out, so that a slow drag loses nothing. */
  private rest: XY = [0, 0];
  /** What a panel covers of the surface, at the right and at the bottom: the page can be brought out from under it. */
  private covered = { right: 0, bottom: 0 };
  /** Where the page was before it made room, and where it went: closing the panel takes it back, if nobody moved it since. */
  private aside: { from: View; to: View } | null = null;
  private flying = false;
  /** Marks that are appearing, and when each starts. */
  private born = new Map<string, number>();
  private bornFrame = 0;
  private shownSelection = "";
  private overlayFrame = 0;
  private predicted: Point[] = [];
  /** Changes made elsewhere that arrived while the pen was down. */
  private waiting: LiveChange[] = [];
  private unfollow: () => void;
  private watcher: ResizeObserver;
  private width = 0;

  constructor(
    private host: HTMLDivElement,
    private ink: HTMLDivElement,
    private overlay: HTMLCanvasElement,
    private notebookId: string,
    private events: CanvasEvents,
    /** Open on this page instead of the first one. */
    startPageId?: string,
  ) {
    this.octx = overlay.getContext("2d")!;
    host.addEventListener("pointerdown", this.down);
    host.addEventListener("pointermove", this.move);
    host.addEventListener("pointerup", this.up);
    host.addEventListener("pointercancel", this.up);
    host.addEventListener("wheel", this.wheel, { passive: false });
    host.addEventListener("contextmenu", this.prevent);
    host.addEventListener("gesturestart", this.prevent); // Safari's own pinch
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
      host.addEventListener(type, this.stylusTouch, { passive: false });
    }
    this.sizeOverlay();
    this.width = host.clientWidth;
    // The surface can change size with the window as it is: two pages side by side.
    this.watcher = new ResizeObserver(this.resize);
    this.watcher.observe(host);
    this.unfollow = follow(notebookId, (change, source) => source !== this && this.receive(change));
    // Photos arrive the same way whoever changed them: this surface, the other half of the screen or another device.
    this.unwatch = liveQuery(() => this.readPhotos()).subscribe({
      next: (photos) => this.takePhotos(photos),
      error: () => events.onError("No se pudieron cargar las fotos de este cuaderno."),
    });
    loadPages(notebookId).then(
      (pages) => {
        if (this.disposed) return;
        for (const page of pages) this.pages.push({ page, drawn: [], loaded: false });
        this.applyView(fitWidth(host.clientWidth, host.clientHeight));
        const start = startPageId ? pages.findIndex((page) => page.id === startPageId) : -1;
        if (start > 0) this.applyView(viewAtPage(this.view, start, PITCH));
      },
      () => events.onError("No se pudieron cargar las páginas de este cuaderno."),
    );
  }

  destroy() {
    this.disposed = true;
    clearTimeout(this.renderTimer);
    cancelAnimationFrame(this.renderFrame);
    clearTimeout(this.renderFallback);
    cancelAnimationFrame(this.aheadFrame);
    clearTimeout(this.holdTimer);
    cancelAnimationFrame(this.glideFrame);
    cancelAnimationFrame(this.overlayFrame);
    cancelAnimationFrame(this.bornFrame);
    const h = this.host;
    h.removeEventListener("pointerdown", this.down);
    h.removeEventListener("pointermove", this.move);
    h.removeEventListener("pointerup", this.up);
    h.removeEventListener("pointercancel", this.up);
    h.removeEventListener("wheel", this.wheel);
    h.removeEventListener("contextmenu", this.prevent);
    h.removeEventListener("gesturestart", this.prevent);
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
      h.removeEventListener(type, this.stylusTouch);
    }
    this.watcher.disconnect();
    this.unfollow();
    this.unwatch.unsubscribe();
    cancelAnimationFrame(this.edgeFrame);
    // Safari keeps the memory of a canvas for a while unless it is emptied.
    for (const tile of [...this.tiles.values(), ...this.spare]) this.discard(tile);
    this.tiles.clear();
  }

  // --- commands from the toolbar -------------------------------------------

  setTool(tool: Tool) {
    this.tool = tool;
    if (tool.kind !== "lasso") this.select(null);
  }

  /** Turn the two- and three-finger taps on or off. */
  setGestures(on: boolean) {
    this.gestures = on;
  }

  /** The reviews of this notebook, whose marks are drawn beside the ink they judged. */
  setReviews(reviews: Review[], fresh?: string) {
    this.reviews = reviews;
    const review = fresh && !calm() && reviews.find((r) => r.id === fresh);
    if (review) {
      // Just answered: its marks arrive in the order they are read.
      const from = performance.now() + 120;
      [null, ...review.recognition.steps.filter((s) => s.relation !== "given").map((s) => s.id)].forEach((stepId, i) =>
        this.born.set(`${fresh}/${stepId}`, from + Math.max(0, i - 1) * STAGGER_MS));
      cancelAnimationFrame(this.bornFrame);
      this.bornFrame = requestAnimationFrame(this.popMarks);
    }
    this.invalidate();
  }

  /** One frame of the marks that are appearing: only the paper around them is drawn again. */
  private popMarks = () => {
    const now = performance.now(), { s, dpr } = this.drawnFor, still = !this.dirty && s === this.view.s;
    for (const m of still ? this.inSight().flatMap((page) => this.layersOf(page).marks) : []) {
      const at = this.born.get(keyOf(m.mark));
      if (at === undefined || now < at) continue;
      const above = m.page * PITCH, k = s * dpr;
      const x0 = Math.min(m.box[0], m.anchor[0] - 2 * MARK_RADIUS), y0 = Math.min(m.box[1], m.anchor[1] - 2 * MARK_RADIUS) + above;
      const x1 = Math.max(m.box[2], m.anchor[0] + 2 * MARK_RADIUS), y1 = Math.max(m.box[3] + 5, m.anchor[1] + 2 * MARK_RADIUS) + above;
      this.paintArea([Math.floor(x0 * k), Math.floor(y0 * k), Math.ceil(x1 * k), Math.ceil(y1 * k)]);
    }
    for (const [key, at] of this.born) if (still && now > at + POP_MS) this.born.delete(key);
    if (this.born.size) this.bornFrame = requestAnimationFrame(this.popMarks);
  };

  /** How much of a mark there is to see by now. */
  private grown(mark: Mark): number {
    const at = this.born.get(keyOf(mark));
    return at === undefined ? 1 : Math.max(0, Math.min(1, (performance.now() - at) / POP_MS));
  }

  /** An archived notebook: it scrolls, zooms and shows its marks, and takes no ink. */
  setReadOnly(on: boolean) {
    this.readOnly = on;
  }

  /** Scribbling over ink with the pen erases it. Off unless the user turns it on. */
  setScribbleErase(on: boolean) {
    this.scribbleErase = on;
  }

  /** A panel covers this much of the surface. The page makes room, and what the panel talks about stays in sight. */
  setCovered(right: number, bottom: number, about?: { pageId: string; box: Box; /** What matters most of it. */ strokeIds?: string[] }) {
    if (!about && right === this.covered.right && bottom === this.covered.bottom) return;
    this.covered = { right, bottom };
    if (!this.pages.length) return;
    const same = (a: View, b: View) => a.s === b.s && Math.hypot(a.tx - b.tx, a.ty - b.ty) < 1;
    // Asked again half way there: it is on its way to where it was told, not where someone took it.
    const now = this.aside && (this.flying || same(this.view, this.aside.to)) ? this.aside.to : this.view;
    const from = this.aside && now === this.aside.to ? this.aside.from : now;
    if (!right && !bottom) {
      this.aside = null;
      return this.flyTo(from);
    }
    let view = now;
    const page = about ? this.pages.findIndex((p) => p.page.id === about.pageId) : -1;
    if (about && page >= 0) {
      const w = this.host.clientWidth - right, h = this.host.clientHeight - bottom, top = TOP, margin = 28;
      // All of it if it fits; if not, the line with the mistake, with what is around it.
      const main = this.pages[page].drawn.filter((d) => about.strokeIds?.includes(d.stroke.id)).map((d) => d.box);
      const whole = about.box, room = (h - top - margin) / now.s;
      const spot: Box = whole[3] - whole[1] <= room || !main.length ? whole : unionBox(main);
      const spare = spot === whole ? 0 : Math.max(0, (room - (spot[3] - spot[1])) / 3);
      const box: Box = [whole[0], Math.max(whole[1], spot[1] - 2 * spare), whole[2], Math.min(whole[3], spot[3] + spare)];
      const x = (at: number) => at * now.s + now.tx, y = (at: number) => (at + page * PITCH) * now.s + now.ty;
      const [x0, y0, x1, y1] = [x(box[0] - 2.5 * MARK_RADIUS), y(box[1]), x(box[2]), y(box[3])];
      // The start of each line matters more than its end, and the first line more than the last.
      const dx = x1 > w - margin ? Math.max(w - margin - x1, margin - x0) : x0 < margin ? margin - x0 : 0;
      const dy = y1 > h - margin ? Math.max(h - margin - y1, top - y0) : y0 < top ? top - y0 : 0;
      view = { ...now, tx: now.tx + Math.round(dx), ty: now.ty + Math.round(dy) };
    }
    this.aside = { from, to: this.clamped(view) };
    this.flyTo(view);
  }

  /** Scroll so that page `index` (0-based) starts at the top of the screen. */
  goToPage(index: number) {
    const to = viewAtPage(this.view, Math.max(0, Math.min(this.pages.length - 1, index)), PITCH);
    // From far away only the last stretch is travelled: enough to see which way it went.
    const far = this.host.clientHeight * 0.8, gone = to.ty - this.view.ty;
    if (Math.abs(gone) > far) this.applyView({ ...to, ty: to.ty - Math.sign(gone) * far });
    this.flyTo(to);
  }

  /** A copy of the selection, slightly offset and selected, ready to be dragged into place. */
  duplicateSelection() {
    const sel = this.selection;
    if (!sel) return;
    const now = Date.now(), top = Math.max(0, ...this.photos.map((p) => p.picture.z));
    const photos = inOrder(sel.photos).map((p, i): Photo => ({
      ...p, id: crypto.randomUUID(), x: p.x + DUPLICATE_OFFSET, y: p.y + DUPLICATE_OFFSET, picture: { ...p.picture, z: top + 1 + i, ...overCopies(p, sel.items.map((d) => d.stroke), now) },
    }));
    const copies = sel.items.map((d, i): Stroke => ({
      ...d.stroke,
      id: crypto.randomUUID(),
      points: d.stroke.points.map(([x, y, pr]): Point => [x + DUPLICATE_OFFSET, y + DUPLICATE_OFFSET, pr]),
      created_at: now + i, // on top, in the same order as the originals
    }));
    const page = this.land(sel.page, copies, photos); // the copy of something at the edge would be past it
    this.commit({ before: [], after: copies, photos: { before: [], after: photos } });
    this.reselect({ ...sel, page }, copies, photos);
    this.growIfLastHasInk();
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return;
    this.select(null);
    this.apply({ before: op.after, after: op.before, photos: op.photos && { before: op.photos.after, after: op.photos.before } });
    this.redoStack.push(op);
    this.emit();
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return;
    this.select(null);
    this.apply(op);
    this.undoStack.push(op);
    this.emit();
  }

  deleteSelection() {
    if (!this.selection) return;
    const before = this.selection.items.map((d) => d.stroke), photos = this.selection.photos;
    this.select(null);
    this.commit({ before, after: [], photos: { before: photos, after: [] } });
  }

  // --- photos --------------------------------------------------------------

  private async readPhotos(): Promise<Photo[]> {
    return (await db.cells.where("notebook_id").equals(this.notebookId).toArray()).filter(isPhoto);
  }

  /** What the database says the photos are. Not under the pen, and not while it is about to be told otherwise. */
  private takePhotos(photos: Photo[]) {
    if (this.disposed) return;
    this.stale = !!this.current || this.saving > 0;
    if (this.stale) return;
    const now = new Map(photos.map((p) => [p.id, p]));
    this.photos = inOrder(photos);
    // Changed or deleted elsewhere while it was selected here.
    if (this.selection?.photos.some((p) => now.get(p.id)?.updated_at !== p.updated_at)) this.select(null);
    this.invalidate();
    this.growIfLastHasInk();
  }

  private refreshPhotos() {
    if (this.stale && !this.current && !this.saving) this.readPhotos().then((photos) => this.takePhotos(photos), () => {});
  }

  private photosOn(page: number): Photo[] {
    const id = this.pages[page]?.page.id;
    return this.photos.filter((p) => p.page_id === id);
  }

  /** Put a new photo on its page, on top of everything and selected, ready to be moved. */
  addPhoto(photo: Photo) {
    const page = this.pages.findIndex((p) => p.page.id === photo.page_id);
    if (page < 0) return;
    const added = stacked(photo, 1, this.photosOn(page), Date.now());
    this.commit({ before: [], after: [], photos: { before: [], after: [added] } });
    this.reselect({ page, loose: true }, [], [added]);
    this.growIfLastHasInk();
  }

  /** Change the selected photo: crop it, turn it, show it all. */
  changePhoto(change: (photo: Photo) => Photo) {
    const sel = this.selection;
    if (!sel || sel.items.length || sel.photos.length !== 1) return;
    const after = change(sel.photos[0]);
    this.commit({ before: [], after: [], photos: { before: sel.photos, after: [after] } });
    this.reselect(sel, [], [after]);
  }

  turnPhoto() {
    this.changePhoto((p) => withAngle(p, p.picture.angle + 90));
  }

  /** Over (1) or under (-1) everything else on its page, ink included. */
  stackPhoto(to: 1 | -1) {
    this.changePhoto((p) => stacked(p, to, this.photos.filter((o) => o.page_id === p.page_id && o.id !== p.id), Date.now()));
  }

  deselect() {
    this.select(null);
  }

  /** Select these strokes and photos of a page as they are now. */
  private reselect(from: Pick<Selection, "page" | "loose">, strokes: Stroke[], photos: Photo[]) {
    const ids = new Set(strokes.map((s) => s.id)), pictures = new Set(photos.map((p) => p.id));
    const items = this.pages[from.page].drawn.filter((d) => ids.has(d.stroke.id));
    const now = this.photos.filter((p) => pictures.has(p.id));
    this.select(items.length || now.length ? { ...from, items, photos: now, box: unionBox([...items.map((d) => d.box), ...now.map(photoBox)]) } : null);
  }

  /** Settle what was dragged on the page it was dropped on; both lists are changed in place. Returns that page. */
  private land(from: number, strokes: Stroke[], photos: Photo[]): number {
    const boxes = [...strokes.map((s) => makeDrawn(s).box), ...photos.map(photoBox)];
    const { page, dx, dy } = landing(unionBox(boxes), from, this.pages.length, PITCH, strokes.length > 0);
    const page_id = this.pages[page].page.id;
    strokes.forEach((s, i) => (strokes[i] = shifted(s, dx, dy, page_id)));
    photos.forEach((p, i) => (photos[i] = { ...p, x: p.x + dx, y: p.y + dy, page_id }));
    return page;
  }

  /** A tap on a photo selects it; anywhere else it lets go of the one selected. */
  private tapPhoto(at: XY): boolean {
    if (this.readOnly) return false;
    const [x, docY] = toPage(this.view, ...at), page = this.pageAt(docY);
    const photo = photoAt(this.photosOn(page), x, docY - page * PITCH);
    if (photo) this.reselect({ page, loose: this.tool.kind !== "lasso" }, [], [photo]);
    else if (this.selection?.photos.length) this.select(null);
    return !!photo;
  }

  private drawPhotos(ctx: CanvasRenderingContext2D, photos: Photo[]) {
    for (const photo of photos) {
      const bitmap = pictureOf(photo.picture.asset_id, () => !this.disposed && this.invalidate());
      if (bitmap) drawPhoto(ctx, photo, bitmap);
      else {
        // Not on this device yet: its place is kept.
        const [x0, y0, x1, y1] = photoBox(photo);
        ctx.fillStyle = "#eef1f6";
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  }

  /** Where the knob that turns the selected photo is on screen, or null when it is not one photo alone. */
  private knob(): XY | null {
    const sel = this.selection;
    if (!sel || sel.items.length || sel.photos.length !== 1) return null;
    const middle = (sel.box[0] + sel.box[2]) / 2;
    const [x, top] = this.toScreen(sel.page, [middle, sel.box[1]]), [, bottom] = this.toScreen(sel.page, [middle, sel.box[3]]);
    // Above it, unless the toolbar is there.
    return top - KNOB > 90 ? [x, top - KNOB] : [x, bottom + KNOB];
  }

  /** The paper of the page at the centre of the screen. */
  setBackground(background: Page["background"]) {
    const p = this.pages[this.pageAt(toPage(this.view, 0, this.host.clientHeight / 2)[1])];
    if (!p) return;
    p.page = { ...p.page, background };
    db.pages.update(p.page.id, { background }).catch(() => this.events.onError("No se pudo guardar el fondo."));
    this.invalidate();
    this.tellPages();
  }

  /** Where the page at the centre of the screen is, for something new to be put on it. */
  centre(): { pageId: string; x: number; y: number } | null {
    const [x, docY] = toPage(this.view, this.host.clientWidth / 2, this.host.clientHeight / 2);
    const index = this.pageAt(docY), p = this.pages[index];
    return p ? { pageId: p.page.id, x, y: Math.max(0, Math.min(PAGE_H, docY - index * PITCH)) } : null;
  }

  get at(): View {
    return this.view;
  }

  // --- the same notebook, elsewhere ------------------------------------------

  /** Tell whoever else shows this notebook what was just done here. */
  private tell(change: LiveChange) {
    announce(this.notebookId, change, this);
  }

  private tellPages() {
    this.tell({ pages: this.pages.map((p) => p.page) });
  }

  /** Something changed the notebook: another device, or this same one in the other half of the screen. */
  private receive(change: LiveChange) {
    // Never under the pen: a page that shifts would bend the stroke being written.
    if (this.current) return void this.waiting.push(change);
    const gone = new Set(change.goneStrokes ?? []), incoming = change.strokes ?? [];
    if (change.pages) {
      const index = this.pageAt(toPage(this.view, 0, 0)[1]);
      const here = this.pages[index]?.page.id;
      const old = new Map(this.pages.map((p) => [p.page.id, p]));
      this.pages = change.pages.map((page) => ({ ...(old.get(page.id) ?? { drawn: [], loaded: false }), page }));
      // Undoing must not write on a page that is no longer there.
      const there = new Set(this.pages.map((p) => p.page.id));
      const possible = (op: Op) => [...op.before, ...op.after, ...(op.photos?.before ?? []), ...(op.photos?.after ?? [])].every((s) => there.has(s.page_id));
      this.undoStack = this.undoStack.filter(possible);
      this.redoStack = this.redoStack.filter(possible);
      // The page being looked at stays where it is, whatever came or went above it.
      const now = this.pages.findIndex((p) => p.page.id === here);
      if (now >= 0 && now !== index) this.view = { ...this.view, ty: this.view.ty + (index - now) * PITCH * this.view.s };
    }
    if (change.pages || this.selection?.items.some((d) => gone.has(d.stroke.id) || incoming.some((s) => s.id === d.stroke.id))) this.select(null);
    this.put(gone, incoming);
    if (change.pages) this.dirty = true;
    this.applyView(this.view);
  }

  /** Take these strokes off the pages and put those on, in memory. */
  private put(gone: Set<string>, incoming: Stroke[]) {
    const replaced = new Set([...gone, ...incoming.map((s) => s.id)]);
    for (const p of this.pages) {
      if (p.gone) for (const id of gone) p.gone.add(id);
      const mine = incoming.filter((s) => s.page_id === p.page.id);
      if (!mine.length && !p.drawn.some((d) => replaced.has(d.stroke.id))) continue;
      const added = mine.map(makeDrawn), taken = p.drawn.filter((d) => replaced.has(d.stroke.id));
      p.drawn = p.drawn.filter((d) => !replaced.has(d.stroke.id)).concat(added);
      p.drawn.sort((a, b) => a.stroke.created_at - b.stroke.created_at); // keep drawing order
      this.touch(p, unionBox([...added, ...taken].map((d) => d.box)));
    }
  }

  /** Where the view would rest if it were let go: inside its limits. */
  private clamped(view: View): View {
    return clampView(view, this.host.clientWidth - this.covered.right, this.host.clientHeight - this.covered.bottom, this.docHeight);
  }

  /** Take the view somewhere smoothly. A finger or the pen on the glass stops it where it is. */
  private flyTo(target: View, ms = SETTLE_MS) {
    this.stopGlide();
    this.flying = true;
    const from = this.view, to = this.clamped(target), t0 = performance.now();
    if (calm() || Math.hypot(to.tx - from.tx, to.ty - from.ty) < 1) {
      this.flying = false;
      return this.applyView(to);
    }
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - t0) / ms), k = easeOut(t);
      this.applyView(t < 1 ? { s: to.s, tx: from.tx + (to.tx - from.tx) * k, ty: from.ty + (to.ty - from.ty) * k } : to, true);
      if (t < 1) this.glideFrame = requestAnimationFrame(step);
      else this.flying = false;
    };
    this.glideFrame = requestAnimationFrame(step);
  }

  /** Pan by this much. Fractions of a point are kept for the next time. Returns whether there was anywhere to go. */
  private panBy(dx: number, dy: number, loose = false): boolean {
    const { s, tx, ty } = this.view, [rx, ry] = this.rest, next = { s, tx: tx + rx + dx, ty: ty + ry + dy };
    const end = this.clamped(next), stuck = (end.tx !== next.tx || !dx) && (end.ty !== next.ty || !dy);
    this.applyView(next, loose);
    return !stuck;
  }

  /**
   * The lasso selection drawn as a PNG on white, for review, plus what is needed
   * to file the result: the strokes themselves, their page and where they sit on it.
   */
  selectionSnapshot(): { image: Promise<Blob>; strokes: Stroke[]; pageId: string; box: Box } | null {
    const sel = this.selection;
    return sel && this.snapshot(sel.items, sel.page, sel.box);
  }

  /** The same, for everything written on the page in view (SPEC 6.1). Null when it is blank. */
  pageSnapshot(): ReturnType<NotebookCanvas["selectionSnapshot"]> {
    const index = this.pageAt(toPage(this.view, 0, this.host.clientHeight / 2)[1]);
    const items = this.pages[index]?.drawn ?? [], photos = this.photosOn(index);
    return items.length || photos.length ? this.snapshot(items, index, unionBox([...items.map((d) => d.box), ...photos.map(photoBox)])) : null;
  }

  /** Where on screen a mark is now, or null if it is not drawn any more. */
  markPosition(mark: Mark): { x: number; y: number } | null {
    const placed = this.inSight().flatMap((page) => this.layersOf(page).marks).find((p) => p.mark.reviewId === mark.reviewId && p.mark.stepId === mark.stepId);
    if (!placed) return null;
    const [x, y] = this.toScreen(placed.page, placed.anchor);
    return { x, y };
  }

  private snapshot(items: Drawn[], page: number, box: Box) {
    const frame = selectionFrame(box);
    const canvas = document.createElement("canvas");
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, frame.width, frame.height);
    ctx.setTransform(frame.scale, 0, 0, frame.scale, -frame.x * frame.scale, -frame.y * frame.scale);
    const { id: pageId, asset_id } = this.pages[page].page;
    const photos = this.photosOn(page);
    const image = Promise.all([asset_id ? loadPicture(asset_id) : null, ...photos.map((p) => loadPicture(p.picture.asset_id))]).then(([picture, ...bitmaps]) => {
      // The printed page too: what was written on it answers what it says.
      if (picture) ctx.drawImage(picture, 0, 0, PAGE_W, PAGE_H);
      const put = (photo: Photo) => {
        const bitmap = bitmaps[photos.indexOf(photo)];
        if (bitmap) drawPhoto(ctx, photo, bitmap);
      };
      const { under, over } = layered(photos, items, writtenAt);
      under.forEach(put);
      for (const item of over) {
        if ("photo" in item) put(item.photo);
        else paint(ctx, item.stroke.path, item.stroke.stroke.color, item.stroke.stroke.tool);
      }
      return new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo crear la imagen."))), "image/png"),
      );
    });
    return { image, strokes: items.map((d) => d.stroke), pageId, box };
  }

  /** Id of the page at the centre of the screen: the one page commands act on. */
  currentPageId(): string | undefined {
    return this.pages[this.pageAt(toPage(this.view, 0, this.host.clientHeight / 2)[1])]?.page.id;
  }

  // --- pages and drawing ---------------------------------------------------

  /**
   * Pages grow downward on their own: whenever the last page gets ink, a blank
   * one is added after it, so there is always room to keep writing.
   */
  private growIfLastHasInk() {
    const last = this.pages[this.pages.length - 1];
    if (this.readOnly || !last || !last.loaded || !(last.drawn.length || this.photosOn(this.pages.length - 1).length)) return;
    const page: Page = {
      id: crypto.randomUUID(),
      notebook_id: this.notebookId,
      position: last.page.position + 1,
      // After a printed page comes paper to write on.
      background: last.page.asset_id ? "grid" : last.page.background,
    };
    db.pages.add(page).catch(() => this.events.onError("No se pudo guardar la página nueva."));
    this.pages.push({ page, drawn: [], loaded: true });
    this.touch(this.pages[this.pages.length - 1]);
    this.reportPage();
    this.tellPages();
  }

  private reportPage() {
    if (!this.pages.length) return;
    const current = this.pageAt(toPage(this.view, 0, this.host.clientHeight / 2)[1]) + 1;
    const key = `${current}/${this.pages.length}`;
    if (key === this.shownPage) return;
    this.shownPage = key;
    this.events.onPage(current, this.pages.length);
  }

  private get docHeight() {
    return Math.max(1, this.pages.length) * PITCH - GAP;
  }

  private pageAt(docY: number) {
    return Math.min(this.pages.length - 1, Math.max(0, Math.floor(docY / PITCH)));
  }

  /** `loose`: past its limits too, for as long as a finger holds it there. */
  private applyView(next: View, loose = false) {
    const dpr = window.devicePixelRatio || 1, { s, tx, ty } = loose ? next : this.clamped(next);
    const before = this.view.s;
    // On whole points of the screen: what is drawn can then be moved, point by point, without losing sharpness.
    this.view = { s, tx: Math.round(tx * dpr) / dpr, ty: Math.round(ty * dpr) / dpr };
    this.rest = [tx - this.view.tx, ty - this.view.ty];
    this.loadVisible();
    this.reportPage();
    this.moveTiles();
    // A tile that comes into sight is drawn on the next frame; the rest only move.
    if (s === this.drawnFor.s || !this.drawnFor.s) this.invalidate(true);
    else {
      // In a pinch what is drawn is stretched, and drawn again when the fingers pause:
      // sooner only if there is paper in sight that was never drawn, or it is too blurred.
      const k = s / this.drawnFor.s;
      if ((k > STRETCH || !this.coversView()) && performance.now() - this.lastRender > REDRAW_MS) this.invalidate(true);
      if (s !== before) clearTimeout(this.renderTimer);
      if (s !== before || !this.renderTimer) this.renderTimer = window.setTimeout(() => this.invalidate(true), 90);
    }
    this.scheduleOverlay();
    this.events.onView?.(this.view);
  }

  /** Strokes are read from IndexedDB the first time a page comes on screen. */
  private loadVisible() {
    const first = this.pageAt(toPage(this.view, 0, 0)[1]);
    const last = this.pageAt(toPage(this.view, 0, this.host.clientHeight)[1]);
    // The ones around them too: their ink is there before they are.
    for (let i = first - 2; i <= last + 2; i++) {
      const p = this.pages[i];
      if (!p || p.loaded) continue;
      p.loaded = true;
      p.gone = new Set();
      // shortcut: strokes of a visited page stay in memory; evict far pages if notebooks get huge.
      loadStrokes(p.page.id).then(
        (strokes) => {
          if (this.disposed) return;
          // Written or erased while they were being read: that is newer.
          const here = new Set(p.drawn.map((d) => d.stroke.id));
          p.drawn.unshift(...strokes.filter((s) => !here.has(s.id) && !p.gone?.has(s.id)).map(makeDrawn));
          p.gone = undefined;
          this.touch(p);
          this.rescueInk(p);
          this.growIfLastHasInk();
        },
        () => this.events.onError("No se pudieron cargar los trazos de una página."),
      );
    }
  }

  /** Bring back ink an earlier version hid when it was moved to another page. Not a step to undo: that would hide it again. */
  private rescueInk(p: PageState) {
    const from = this.pages.indexOf(p);
    if (this.readOnly || from < 0) return;
    const { before, after } = strayInk(p.drawn.map((d) => d.stroke), from, this.pages.map((q) => q.page.id), PITCH);
    if (!before.length) return;
    this.apply({ before, after });
    markPending(this.notebookId);
  }

  /** Ask for a redraw of the ink; many requests in one frame cost one redraw. `moved`: only the view changed. */
  private invalidate(moved = false) {
    if (!moved) this.dirty = true;
    if (this.renderFrame || this.disposed) return;
    const run = () => {
      cancelAnimationFrame(this.renderFrame);
      clearTimeout(this.renderFallback);
      this.renderFrame = 0;
      this.render();
    };
    this.renderFrame = requestAnimationFrame(run);
    // Browsers pause animation frames for a page that is not being painted; the
    // timer makes sure the ink is still redrawn, so it is never left stretched.
    this.renderFallback = window.setTimeout(run, 100);
  }

  /** The ink of a page changed, all of it or what is in `box`: only the tiles that show it are drawn again. */
  private touch(p: PageState, box?: Box) {
    const page = this.pages.indexOf(p);
    if (page < 0) return;
    this.layers.delete(page);
    const { s, dpr } = this.drawnFor, k = s * dpr, [w, h] = tileSize(dpr || 1), above = page * PITCH;
    // A review mark can sit away from the ink it is about.
    const [x0, y0, x1, y1] = box && !this.reviews.length ? box : [0, 0, PAGE_W, PAGE_H];
    for (const tile of this.tiles.values()) {
      const x = tile.col * w, y = tile.row * h;
      if (x1 * k > x - dpr && x0 * k < x + w + dpr && (y1 + above) * k > y - dpr && (y0 + above) * k < y + h + dpr) tile.version = STALE;
    }
    this.invalidate(true);
  }

  /** Put the tiles where the view says. The only thing done for each movement of a finger, and the graphics chip does it. */
  private moveTiles() {
    const { s, tx, ty } = this.view, k = this.drawnFor.s ? s / this.drawnFor.s : 1;
    this.ink.style.transform = `translate3d(${tx}px, ${ty}px, 0)${k === 1 ? "" : ` scale(${k})`}`;
  }

  /** The tiles that cover what is in sight, and `margin` more on each side. */
  private around(margin: number): TileAt[] {
    const { s, dpr } = this.drawnFor;
    return tilesAround(this.view, s, dpr, this.host.clientWidth, this.host.clientHeight, this.docHeight, margin);
  }

  private isFresh = (at: TileAt) => this.tiles.get(tileKey(at))?.version === this.version;

  private coversView() {
    return this.around(0).every(this.isFresh);
  }

  /**
   * Draw what is missing of the visible part of the notebook, straight at screen
   * resolution: strokes are vectors, so nothing is ever a stretched picture for
   * longer than a gesture. What is about to come into sight is drawn too, one
   * tile per frame, so that it is already there when the page gets to it.
   */
  private render() {
    if (this.disposed) return;
    const dpr = window.devicePixelRatio || 1, { s } = this.view;
    const rescaled = s !== this.drawnFor.s || dpr !== this.drawnFor.dpr;
    if (this.dirty || rescaled) {
      this.version += 1;
      this.dirty = false;
      this.layers.clear();
    }
    if (rescaled) {
      clearTimeout(this.renderTimer);
      this.renderTimer = 0;
      if (dpr !== this.drawnFor.dpr) for (const tile of this.spare.splice(0)) this.discard(tile);
      for (const tile of this.tiles.values()) dpr === this.drawnFor.dpr ? this.spare.push(tile) : this.discard(tile);
      this.tiles.clear();
      this.drawnFor = { s, dpr };
      this.moveTiles();
    }
    if (this.pages.length) {
      const keep = new Set(this.around(2).map(tileKey));
      for (const [key, tile] of this.tiles) {
        if (keep.has(key)) continue;
        this.tiles.delete(key);
        this.spare.push(tile);
      }
      for (const at of this.around(0)) if (!this.isFresh(at)) this.drawTile(at);
      if (!this.aheadFrame) this.aheadFrame = requestAnimationFrame(this.drawAhead);
    }
    for (const tile of this.spare) tile.el.style.display = "none";
    for (const tile of this.spare.splice(SPARE_TILES)) this.discard(tile);
    this.lastRender = performance.now();
  }

  private drawAhead = () => {
    this.aheadFrame = 0;
    // Not while the pen writes: that frame is for the ink. In a pinch, what is around changes size before it is seen.
    if (this.current || this.dirty || this.view.s !== this.drawnFor.s) return;
    const next = this.around(1).filter((at) => !this.isFresh(at));
    if (next.length) this.drawTile(next[0]);
    if (next.length > 1) this.aheadFrame = requestAnimationFrame(this.drawAhead);
  };

  private discard(tile: Tile) {
    tile.el.width = tile.el.height = 0;
    tile.el.remove();
  }

  /** Draw one tile, on the canvas it had, on one that is not in use or on a new one. */
  private drawTile(at: TileAt) {
    const key = tileKey(at), { dpr } = this.drawnFor, [w, h] = tileSize(dpr);
    let tile = this.tiles.get(key) ?? this.spare.pop();
    if (!tile) {
      const el = document.createElement("canvas");
      // One point more than its place: stretched in a pinch, two tiles side by side would show a line between them.
      el.width = w + 1;
      el.height = h + 1;
      el.style.width = `${el.width / dpr}px`;
      el.style.height = `${el.height / dpr}px`;
      this.ink.append(el);
      tile = { ...at, el, ctx: el.getContext("2d")!, version: 0 };
    }
    Object.assign(tile, at, { version: this.version });
    tile.el.style.left = `${(at.col * w) / dpr}px`;
    tile.el.style.top = `${(at.row * h) / dpr}px`;
    tile.el.style.display = "";
    this.tiles.set(key, tile);
    this.paintTile(tile, [0, 0, w + 1, h + 1]);
  }

  /** Clip to the page and set page coordinates on a tile. */
  private enterPage({ ctx, col, row }: Tile, index: number) {
    const { s, dpr } = this.drawnFor, [w, h] = tileSize(dpr);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, -col * w, dpr * index * PITCH * s - row * h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, PAGE_W, PAGE_H);
    ctx.clip();
  }

  /** Draw again one rectangle of the notebook, given in points of the screen from its start, on the tiles that have it. */
  private paintArea([x0, y0, x1, y1]: Box) {
    const [w, h] = tileSize(this.drawnFor.dpr);
    for (const tile of this.tiles.values()) {
      const left = Math.max(0, x0 - tile.col * w), top = Math.max(0, y0 - tile.row * h);
      const right = Math.min(w + 1, x1 - tile.col * w), bottom = Math.min(h + 1, y1 - tile.row * h);
      if (tile.version === this.version && right > left && bottom > top) this.paintTile(tile, [left, top, right, bottom]);
    }
  }

  /** Draw one rectangle of a tile, given in its own points, over whatever was there. */
  private paintTile(tile: Tile, [left, top, right, bottom]: Box) {
    const { ctx, col, row } = tile, { s, dpr } = this.drawnFor, k = s * dpr, [w, h] = tileSize(dpr);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
    ctx.clearRect(left, top, right - left, bottom - top);
    // A point more on each side, for what only touches the edge.
    const x0 = (col * w + left - dpr) / k, y0 = (row * h + top - dpr) / k;
    const x1 = (col * w + right + dpr) / k, y1 = (row * h + bottom + dpr) / k;
    // Asked to draw before the pages have been read from the database (the
    // reviews can arrive first): there is nothing to draw yet.
    for (let i = this.pageAt(y0); this.pages.length && i <= this.pageAt(y1); i++) {
      const { page } = this.pages[i], above = i * PITCH;
      this.enterPage(tile, i);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, PAGE_W, PAGE_H);
      drawBackground(ctx, page.background, s);
      const picture = page.asset_id && pictureOf(page.asset_id, () => !this.disposed && this.invalidate());
      if (picture) ctx.drawImage(picture, 0, 0, PAGE_W, PAGE_H);
      const { under, over, marks } = this.layersOf(i);
      this.drawPhotos(ctx, under);
      for (const item of over) {
        if ("photo" in item) {
          this.drawPhotos(ctx, [item.photo]);
          continue;
        }
        const d = item.stroke;
        // Skip strokes outside: most of the page is not on this tile.
        if (d.box[2] < x0 || d.box[0] > x1 || d.box[3] < y0 - above || d.box[1] > y1 - above) continue;
        if (!this.hidden.has(d.stroke.id)) paint(ctx, d.path, d.stroke.color, d.stroke.tool);
      }
      for (const m of marks) drawMark(ctx, m, this.grown(m.mark));
      ctx.restore();
    }
    ctx.restore();
  }

  /** Add one stroke to the tiles it crosses, without drawing anything else again. */
  private addInk(page: number, d: Drawn) {
    const { s, dpr } = this.drawnFor, k = s * dpr, [w, h] = tileSize(dpr), above = page * PITCH;
    this.layers.delete(page);
    for (const tile of this.tiles.values()) {
      const x = tile.col * w, y = tile.row * h;
      if (tile.version !== this.version || d.box[2] * k < x - dpr || d.box[0] * k > x + w + dpr) continue;
      if ((d.box[3] + above) * k < y - dpr || (d.box[1] + above) * k > y + h + dpr) continue;
      this.enterPage(tile, page);
      paint(tile.ctx, d.path, d.stroke.color, d.stroke.tool);
      tile.ctx.restore();
    }
  }

  /** The pages of which something is on screen. */
  private inSight(): number[] {
    if (!this.pages.length) return [];
    const first = this.pageAt(toPage(this.view, 0, 0)[1]), last = this.pageAt(toPage(this.view, 0, this.host.clientHeight)[1]);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }

  /**
   * What a page has on it. Its review marks are placed from the strokes they
   * belong to as they are now, so they follow them when they are moved, to
   * another page too, and disappear with them when they are erased.
   */
  private layersOf(index: number): Layers {
    const known = this.layers.get(index);
    if (known) return known;
    const p = this.pages[index], marks: PlacedMark[] = [];
    if (this.reviews.length && p.loaded) {
      const ink = new Map(p.drawn.map((d) => [d.stroke.id, d]));
      for (const mark of marksFor(this.reviews, (id) => ink.has(id))) {
        const box = unionBox(mark.strokeIds.map((id) => ink.get(id)!.box));
        marks.push({ mark, page: index, anchor: markAnchor(box, !mark.stepId, PAGE_W), box });
      }
    }
    const made = { ...layered(this.photosOn(index).filter((photo) => !this.hidden.has(photo.id)), p.drawn, writtenAt), marks };
    this.layers.set(index, made);
    return made;
  }

  /** The mark under a point of the screen, with a finger-sized target. */
  private markUnder(at: XY): PlacedMark | undefined {
    const [x, docY] = toPage(this.view, ...at);
    if (!this.pages.length) return undefined;
    const page = this.pageAt(docY);
    const reach = Math.max(MARK_RADIUS, 18 / this.view.s);
    return markAt(this.layersOf(page).marks, x, docY - page * PITCH, reach);
  }

  private openMark(placed: PlacedMark) {
    const [x, y] = this.toScreen(placed.page, placed.anchor);
    this.events.onMark(placed.mark, x, y);
  }

  private sizeOverlay() {
    const dpr = window.devicePixelRatio || 1, c = this.overlay;
    c.width = Math.round(this.host.clientWidth * dpr);
    c.height = Math.round(this.host.clientHeight * dpr);
    // Exactly one point drawn for each point of the screen. Filling a box half a
    // point larger, the browser would stretch the picture and soften all of it.
    c.style.width = `${c.width / dpr}px`;
    c.style.height = `${c.height / dpr}px`;
  }

  /**
   * Redraw the overlay on the next frame. The Pencil reports about twice per
   * frame; drawing on each report did the work twice for a picture the screen
   * shows once, and the second drawing could push the first frame late. One
   * drawing per frame, with every point that has arrived by then, is never
   * later on screen and leaves the frame time for the ink itself.
   */
  private scheduleOverlay(predicted: Point[] = []) {
    this.predicted = predicted;
    if (this.overlayFrame) return;
    this.overlayFrame = requestAnimationFrame(() => {
      this.overlayFrame = 0;
      this.drawOverlay(this.predicted);
    });
  }

  /** Everything transient: the stroke being written, the lasso, the selection. */
  private drawOverlay(predicted: Point[] = []) {
    this.paintOverlay(predicted);
    const sel = this.current ? null : this.selection, photo = !!sel?.photos.length && !sel.items.length;
    const box = sel && ([...this.toScreen(sel.page, [sel.box[0], sel.box[1]]), ...this.toScreen(sel.page, [sel.box[2], sel.box[3]])] as Box);
    const key = `${box} ${photo}`;
    if (key === this.shownSelection) return;
    this.shownSelection = key;
    this.events.onSelection?.(box, photo);
  }

  private paintOverlay(predicted: Point[]) {
    // Drawing now makes any frame that was waiting redundant.
    cancelAnimationFrame(this.overlayFrame);
    this.overlayFrame = 0;
    // Moving the page with nothing selected: there is nothing here to draw or to clear.
    const needed = !!this.current || !!this.selection;
    if (!needed && !this.overlaid) return;
    this.overlaid = needed;
    const ctx = this.octx;
    const dpr = window.devicePixelRatio || 1;
    const { s, tx, ty } = this.view;
    const onPage = (page: number) => ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * tx, dpr * (ty + page * PITCH * s));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    const c = this.current;

    if (c?.mode === "ink" && (this.tool.kind === "pen" || this.tool.kind === "highlighter")) {
      onPage(c.page);
      const points = c.shape ? shapePoints(c.shape) : c.points.concat(trusted(c.points, predicted, 1 / s));
      // Drawn as a finished stroke even while writing: the line then reaches the
      // very last sample instead of trailing a little behind the pen, and it does
      // not change shape at the moment the pen lifts.
      paint(ctx, inkPath({ points, size: this.tool.size, tool: this.tool.kind, scale: s }), this.tool.color, this.tool.kind);
    }
    if (c?.mode === "lasso") {
      onPage(c.page);
      ctx.beginPath();
      c.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.setLineDash([5 / s, 4 / s]);
      ctx.lineWidth = 1.5 / s;
      ctx.strokeStyle = SELECT_COLOR;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (c?.mode === "erase") {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      ctx.arc(c.at[0], c.at[1], ERASER_RADIUS, 0, 2 * Math.PI);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#667085";
      ctx.stroke();
    }

    const sel = this.selection;
    if (!sel) return;
    onPage(sel.page);
    let box = sel.box;
    if (c?.mode === "move" || c?.mode === "scale") {
      const f = this.transformOf(c);
      const o = f(0, 0);
      ctx.save();
      // Preview by transforming the drawing, exact strokes are rebuilt on lift.
      const moved = sel.photos.map((p) => transformed(p, f));
      this.drawPhotos(ctx, moved);
      ctx.transform(f(1, 0)[0] - o[0], 0, 0, f(0, 1)[1] - o[1], o[0], o[1]);
      for (const d of sel.items) paint(ctx, d.path, d.stroke.color, d.stroke.tool);
      ctx.restore();
      box = sel.items.length ? boxOf([f(box[0], box[1]), f(box[2], box[3])]) : unionBox(moved.map(photoBox));
    }
    if (c?.mode === "turn") {
      const turning = withAngle(sel.photos[0], draggedAngle(sel.photos[0], c.start, c.now));
      this.drawPhotos(ctx, [turning]);
      box = photoBox(turning);
    }
    ctx.setLineDash([5 / s, 4 / s]);
    ctx.lineWidth = 1.2 / s;
    ctx.strokeStyle = SELECT_COLOR;
    ctx.strokeRect(box[0], box[1], box[2] - box[0], box[3] - box[1]);
    ctx.setLineDash([]);
    ctx.fillStyle = "#fff";
    for (const { at: [x, y], axes } of handlesOf(box)) {
      const r = (axes === "both" ? 5 : 3.5) / s; // corners keep proportions; the smaller edge ones stretch
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
      ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
    }
    const knob = !c && this.knob();
    if (knob) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const [x, y] = knob;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      // An arrow going round.
      ctx.beginPath();
      ctx.arc(x, y, 5, -0.4 * Math.PI, 1.2 * Math.PI);
      ctx.moveTo(x - 1.5, y - 7.5);
      ctx.lineTo(x + 1.6, y - 4.8);
      ctx.lineTo(x - 1.2, y - 2);
      ctx.stroke();
    }
  }

  // --- history -------------------------------------------------------------

  private emit() {
    this.events.onState({
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      hasSelection: !!this.selection,
      photo: this.selection && !this.selection.items.length && this.selection.photos.length === 1 ? this.selection.photos[0] : null,
    });
  }

  private select(selection: Selection | null) {
    this.selection = selection;
    this.drawOverlay();
    this.emit();
  }

  /** Replace `before` with `after` in memory, on screen and in IndexedDB. */
  private apply(op: Op) {
    const gone = new Set(op.before.map((s) => s.id));
    if (op.photos) this.applyPhotos(op.photos);
    if (!op.before.length && !op.after.length) return;
    this.put(gone, op.after);
    const kept = new Set(op.after.map((s) => s.id));
    db.transaction("rw", db.strokes, async () => {
      await db.strokes.bulkDelete([...gone].filter((id) => !kept.has(id)));
      await db.strokes.bulkPut(op.after);
    }).catch(() => this.events.onError("No se pudo guardar el último cambio. Revisa el espacio libre del iPad."));
    this.tell({ strokes: op.after, goneStrokes: [...gone].filter((id) => !kept.has(id)) });
  }

  private applyPhotos({ before, after }: NonNullable<Op["photos"]>) {
    if (!before.length && !after.length) return;
    const kept = new Set(after.map((p) => p.id)), gone = before.filter((p) => !kept.has(p.id)).map((p) => p.id);
    // Undone or done again, it is the latest thing that happened to them: other devices go by the date.
    const now = Date.now(), put = after.map((p) => ({ ...p, updated_at: now }));
    this.photos = inOrder([...this.photos.filter((p) => !kept.has(p.id) && !gone.includes(p.id)), ...put]);
    this.saving += 1;
    this.stale = true;
    db.transaction("rw", db.cells, async () => {
      await db.cells.bulkDelete(gone);
      await db.cells.bulkPut(put);
    })
      .catch(() => this.events.onError("No se pudo guardar el cambio de la foto. Revisa el espacio libre del iPad."))
      .finally(() => {
        this.saving -= 1;
        this.refreshPhotos();
      });
    this.invalidate();
  }

  private commit(op: Op) {
    this.apply(op);
    this.record(op);
  }

  private record(op: Op) {
    this.undoStack.push(op);
    this.redoStack = [];
    this.emit();
  }

  // --- input ---------------------------------------------------------------

  private pos(e: { clientX: number; clientY: number }): XY {
    // Measured once per gesture: asking on every event makes the browser lay the page out again each time.
    const { left, top } = (this.frame ??= this.host.getBoundingClientRect());
    return [e.clientX - left, e.clientY - top];
  }

  /** Pointer position in the coordinates of page `page`. */
  private local(e: PointerEvent, page: number): XY {
    const [x, y] = toPage(this.view, ...this.pos(e));
    return [x, y - page * PITCH];
  }

  private toScreen(page: number, [x, y]: XY): XY {
    return [x * this.view.s + this.view.tx, (y + page * PITCH) * this.view.s + this.view.ty];
  }

  private transformOf(c: { mode: "move" | "scale"; start: XY; now: XY; anchor: XY; axes: Axes }): (x: number, y: number) => XY {
    if (c.mode === "move") {
      const dx = c.now[0] - c.start[0], dy = c.now[1] - c.start[1];
      return (x, y) => [x + dx, y + dy];
    }
    const [sx, sy] = scaleFactors(c.start, c.now, c.anchor, c.axes);
    return (x, y) => [c.anchor[0] + (x - c.anchor[0]) * sx, c.anchor[1] + (y - c.anchor[1]) * sy];
  }

  private stopGlide() {
    cancelAnimationFrame(this.glideFrame);
    this.flying = false;
    this.velocity = [0, 0];
  }

  private glide() {
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      const free = this.panBy(this.velocity[0] * dt, this.velocity[1] * dt);
      const decay = 0.995 ** dt;
      this.velocity = [this.velocity[0] * decay, this.velocity[1] * decay];
      if (free && Math.hypot(...this.velocity) > 0.02) this.glideFrame = requestAnimationFrame(step);
    };
    this.glideFrame = requestAnimationFrame(step);
  }

  private down = (e: PointerEvent) => {
    this.frame = null;
    if (e.pointerType === "touch" && !this.fingerGrabs(e)) {
      // Palm rejection: a touch landing while the pen works, or right after, is ignored
      // (it never enters `touches`, so its moves do nothing).
      if (this.current || performance.now() - this.lastPen < PALM_MS) return;
      const t = performance.now();
      if (!this.touches.size) {
        this.gesture = { view: this.view, t };
        this.tap = { t0: t, lastDown: t, fingers: 0, travel: 0, origins: new Map() };
      }
      this.touches.set(e.pointerId, this.pos(e));
      if (this.tap) {
        this.tap.lastDown = t;
        this.tap.fingers = Math.max(this.tap.fingers, this.touches.size);
        this.tap.origins.set(e.pointerId, this.pos(e));
      }
      this.stopGlide();
      return;
    }
    if (e.button !== 0 || !this.pages.length) return;
    // This contact is already being drawn from touch events: ignore its late pointer events.
    if (this.current && this.current.id <= TOUCH_ID && e.pointerId > TOUCH_ID) return;
    // A pen cannot land twice without lifting. If the previous lift never reached us
    // (iOS can swallow it), finish that stroke now instead of ignoring this new one.
    if (this.current) this.finish(this.current, null);
    // The palm often lands before the tip: drop whatever gesture it started, and put
    // the page back where it was so the hand arriving does not shift it under the pen.
    if (this.touches.size && this.gesture && performance.now() - this.gesture.t < PALM_UNDO_MS) {
      this.applyView(this.gesture.view);
    }
    this.touches.clear();
    this.tap = null; // fingers that share the glass with the pen are a hand, not a tap
    this.stopGlide();
    const rest = this.clamped(this.view);
    // A finger had it stretched past its limits: back inside them before anything is written.
    if (Math.hypot(rest.tx - this.view.tx, rest.ty - this.view.ty) > 1) this.applyView(rest);
    if (e.pointerType !== "touch") this.lastPen = performance.now();
    const id = e.pointerId;
    const page = this.pageAt(toPage(this.view, ...this.pos(e))[1]);

    const mark = this.markUnder(this.pos(e));
    if (mark) {
      this.current = { mode: "mark", id, start: this.pos(e), mark };
      return;
    }
    if (this.readOnly) return; // looked at, not written on
    this.events.onInk();

    const grab = this.tool.kind === "lasso" || this.selection?.loose ? this.grabSelection(e, id) : null;
    if (!grab && this.selection?.loose) this.select(null);
    if (grab) {
      this.current = grab;
      this.hidden = new Set([...this.selection!.items.map((d) => d.stroke.id), ...this.selection!.photos.map((p) => p.id)]);
      this.invalidate();
    } else if (this.tool.kind === "eraser") {
      this.current = { mode: "erase", id, last: toPage(this.view, ...this.pos(e)), at: this.pos(e), removed: [] };
      this.eraseTo(e);
    } else if (this.tool.kind === "lasso") {
      this.current = { mode: "lasso", id, page, points: [this.local(e, page)] };
      this.selection = null;
    } else {
      const p = this.local(e, page);
      this.current = { mode: "ink", id, page, points: [[p[0], p[1], e.pressure || 0.5]], weightless: !e.pressure, shape: null, base: null, snapFrom: p, holdAnchor: this.pos(e), time: e.timeStamp || 0 };
      this.armHold();
    }
    try {
      this.host.setPointerCapture(id);
    } catch {
      // Capture is a nicety (the host is full-screen); failing to get it must not drop the stroke.
    }
    this.drawOverlay();
  };

  /** One finger on a selected photo moves it, as the pen does. A hand resting while the pen works never does. */
  private fingerGrabs(e: PointerEvent): boolean {
    if (this.readOnly || this.current || this.touches.size || !this.selection?.photos.length || performance.now() - this.lastPen < PALM_MS) return false;
    return !!this.grabSelection(e, e.pointerId);
  }

  /** If the pen lands on the selection, start moving it (inside), stretching it (a corner) or turning it (the knob). */
  private grabSelection(e: PointerEvent, id: number): Current | null {
    const sel = this.selection;
    if (!sel) return null;
    const at = this.pos(e), knob = this.knob();
    if (knob && Math.hypot(knob[0] - at[0], knob[1] - at[1]) <= HANDLE_RADIUS + 4) {
      const start = this.local(e, sel.page);
      return { mode: "turn", id, start, now: start };
    }
    // Corners come first in the list, so on a small selection they win over the edges.
    const handle = handlesOf(sel.box).find((h) => {
      const sc = this.toScreen(sel.page, h.at);
      return Math.hypot(sc[0] - at[0], sc[1] - at[1]) <= HANDLE_RADIUS;
    });
    const p = this.local(e, sel.page);
    if (handle) return { mode: "scale", id, start: handle.at, now: handle.at, anchor: handle.anchor, axes: handle.axes, from: at, at };
    if (inBox(sel.box, p[0], p[1])) return { mode: "move", id, start: p, now: p, anchor: p, axes: "both", from: at, at };
    return null;
  }

  private armHold() {
    clearTimeout(this.holdTimer);
    this.holdTimer = window.setTimeout(this.snap, HOLD_MS);
  }

  /** The pen has been still: if the stroke looks like a shape, replace it with the clean one. */
  private snap = () => {
    const c = this.current;
    if (c?.mode !== "ink" || c.shape) return;
    // The pause allowed the pen to wander HOLD_RADIUS on screen; say so in page units.
    const shape = recognizeShape(c.points, HOLD_RADIUS / this.view.s);
    if (!shape) return;
    const last = c.points[c.points.length - 1];
    c.shape = c.base = shape;
    c.snapFrom = [last[0], last[1]];
    this.drawOverlay();
  };

  private move = (e: PointerEvent) => {
    const c = this.current;
    if (e.pointerType === "touch" && c?.id !== e.pointerId) return this.moveTouch(e);
    if (!c || c.id !== e.pointerId) return;
    if (e.pointerType !== "touch") this.lastPen = performance.now();

    if (c.mode === "ink") {
      if (c.shape) {
        c.shape = adjustShape(c.base!, c.snapFrom, this.local(e, c.page));
        return this.scheduleOverlay();
      }
      // The Pencil reports faster than the screen refreshes; coalesced events are the
      // samples in between, predicted ones cut perceived latency and are never stored.
      const events = e.getCoalescedEvents?.() ?? [];
      const point = (ev: PointerEvent): Point => [...this.local(ev, c.page), ev.pressure || c.points[c.points.length - 1][2]];
      if (c.weightless && e.pressure) {
        // A guess for the landing would start every stroke with a blot: it landed as softly as it goes on.
        const [first] = events;
        c.points[0][2] = first?.pressure || e.pressure;
        c.weightless = false;
      }
      for (const ev of events.length ? events : [e]) {
        // Batches of pen samples can overlap: one that is older than a sample
        // already taken would make the line step back on itself and look broken.
        if (ev.timeStamp && ev.timeStamp < c.time) continue;
        if (ev.timeStamp) c.time = ev.timeStamp;
        c.points.push(point(ev));
      }
      const at = this.pos(e);
      if (Math.hypot(at[0] - c.holdAnchor[0], at[1] - c.holdAnchor[1]) > HOLD_RADIUS) {
        c.holdAnchor = at;
        this.armHold();
      }
      return this.scheduleOverlay((e.getPredictedEvents?.() ?? []).map(point));
    }
    if (c.mode === "mark") return; // waiting to see whether this is a tap
    if (c.mode === "erase") this.eraseTo(e);
    else if (c.mode === "lasso") c.points.push(this.local(e, c.page));
    else {
      c.now = this.local(e, this.selection!.page);
      if (c.mode === "move") {
        c.at = this.pos(e);
        if (!this.edgeFrame) this.scrollAtEdge();
      }
    }
    this.scheduleOverlay();
  };

  /** While the selection is held at the top or the bottom of the screen, bring the page before or after. */
  private scrollAtEdge() {
    let last = performance.now();
    const step = () => {
      this.edgeFrame = 0;
      const c = this.current;
      if (c?.mode !== "move" || !this.selection) return;
      const y = c.at[1], h = this.host.clientHeight, gone = y - c.from[1];
      // Only towards where it was dragged: one picked up near the edge does not run away.
      const depth = gone > 12 && y > h - EDGE_BOTTOM ? -(y - h + EDGE_BOTTOM) / EDGE_BOTTOM : gone < -12 && y < EDGE_TOP ? (EDGE_TOP - y) / EDGE_TOP : 0;
      if (!depth) return;
      const now = performance.now(), dt = Math.min(50, now - last), ty = this.view.ty;
      last = now;
      this.applyView({ ...this.view, ty: ty + Math.max(-1, Math.min(1, depth)) * 0.9 * dt });
      const [x, docY] = toPage(this.view, ...c.at);
      c.now = [x, docY - this.selection.page * PITCH]; // the pen is still, the page is not
      this.scheduleOverlay();
      this.edgeFrame = requestAnimationFrame(step);
    };
    step();
  }

  private moveTouch(e: PointerEvent) {
    const { touches } = this;
    const prev = touches.get(e.pointerId);
    if (!prev) return;
    const now = this.pos(e);
    touches.set(e.pointerId, now);
    const origin = this.tap?.origins.get(e.pointerId);
    if (this.tap && origin) this.tap.travel = Math.max(this.tap.travel, Math.hypot(now[0] - origin[0], now[1] - origin[1]));
    if (touches.size === 1) {
      const t = performance.now();
      const dt = Math.max(1, t - this.lastMove);
      this.lastMove = t;
      const dx = now[0] - prev[0], dy = now[1] - prev[1];
      this.velocity = [0.7 * (dx / dt) + 0.3 * this.velocity[0], 0.7 * (dy / dt) + 0.3 * this.velocity[1]];
      // Past its edge the page still gives, less and less willingly, and comes back when let go.
      const end = this.clamped(this.view), past: XY = [this.view.tx - end.tx, this.view.ty - end.ty];
      const give = (d: number, over: number) => (Math.sign(d) === Math.sign(over) && Math.abs(over) > 0.5 ? d * RUBBER * Math.max(0.1, 1 - Math.abs(over) / 220) : d);
      // A page no wider than the screen stays centred.
      const wide = this.clamped({ ...this.view, tx: end.tx + 50 }).tx - this.clamped({ ...this.view, tx: end.tx - 50 }).tx > 1;
      this.panBy(wide ? give(dx, past[0]) : 0, give(dy, past[1]), true);
    } else if (touches.size === 2) {
      const other = [...touches].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev[0] - other[0], prev[1] - other[1]) || 1;
      const d1 = Math.hypot(now[0] - other[0], now[1] - other[1]) || 1;
      const m0: XY = [(prev[0] + other[0]) / 2, (prev[1] + other[1]) / 2];
      const m1: XY = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
      const z = zoomAt(this.view, m0[0], m0[1], d1 / d0);
      this.applyView({ s: z.s, tx: z.tx + m1[0] - m0[0], ty: z.ty + m1[1] - m0[1] }, true);
    }
  }

  /** Erase whole strokes along the eraser's path since the last event. */
  private eraseTo(e: PointerEvent) {
    const c = this.current;
    if (c?.mode !== "erase") return;
    const to = toPage(this.view, ...this.pos(e));
    const r = ERASER_RADIUS / this.view.s;
    // Sample the path so a fast swipe does not jump over thin strokes.
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - c.last[0], to[1] - c.last[1]) / r));
    for (let i = 1; i <= steps; i++) {
      const x = c.last[0] + ((to[0] - c.last[0]) * i) / steps;
      const docY = c.last[1] + ((to[1] - c.last[1]) * i) / steps;
      const index = this.pageAt(docY);
      const p = this.pages[index];
      const y = docY - index * PITCH;
      const hit = p.drawn.filter((d) => inBox(d.box, x, y, r) && hitsStroke(d.stroke.points, x, y, r + d.stroke.size / 2));
      if (!hit.length) continue;
      p.drawn = p.drawn.filter((d) => !hit.includes(d));
      c.removed.push(...hit.map((d) => d.stroke));
      this.touch(p, unionBox(hit.map((d) => d.box)));
    }
    c.last = to;
    c.at = this.pos(e);
  }

  private up = (e: PointerEvent) => {
    if (e.pointerType === "touch" && this.current?.id !== e.pointerId) {
      if (!this.touches.delete(e.pointerId)) return;
      if (this.touches.size === 0 && this.finishTap(e.type === "pointerup")) return;
      const flick = this.touches.size === 0 && e.type === "pointerup" && performance.now() - this.lastMove < 80;
      if (this.touches.size) {
        this.velocity = [0, 0];
        return;
      }
      const end = this.clamped(this.view), stretched = Math.hypot(end.tx - this.view.tx, end.ty - this.view.ty) > 0.5;
      if (stretched) this.flyTo(this.view);
      else if (flick && Math.hypot(...this.velocity) > 0.1) this.glide();
      else this.velocity = [0, 0];
      return;
    }
    const c = this.current;
    if (!c || c.id !== e.pointerId) return;
    if (e.type === "pointercancel" && this.stylusId !== null && e.pointerId > TOUCH_ID) {
      // Safari took the pointer away but the Pencil is still on the glass. Ending
      // here and starting again from touch events would cut one line in two:
      // carry the same stroke on from the touch events instead.
      c.id = TOUCH_ID - this.stylusId;
      return;
    }
    // pointercancel ends here too: keep what was done rather than drop it.
    this.finish(c, e.type === "pointerup" ? e : null);
  };

  /** All fingers are up: if that was a two- or three-finger tap, undo or redo. */
  private finishTap(lifted: boolean): boolean {
    const tap = this.tap;
    this.tap = null;
    if (!tap || !lifted) return false;
    const t = performance.now();
    if (tap.fingers === 1 && t - tap.t0 < 350 && tap.travel < 10) {
      // One finger, down and up in place: a tap on a review mark opens it.
      const [at] = tap.origins.values();
      const mark = at && this.markUnder(at);
      if (mark) {
        if (this.gesture) this.applyView(this.gesture.view);
        this.velocity = [0, 0];
        this.openMark(mark);
        return true;
      }
      if (at && t - this.lastPen > PEN_AWAY_MS && this.tapPhoto(at)) {
        if (this.gesture) this.applyView(this.gesture.view);
        this.velocity = [0, 0];
        return true;
      }
    }
    if (!this.gestures) return false;
    const command = tapCommand({ fingers: tap.fingers, duration: t - tap.t0, spread: tap.lastDown - tap.t0, travel: tap.travel });
    if (!command) return false;
    // Two fingers landing always nudge the page a little: put it back.
    if (this.gesture) this.applyView(this.gesture.view);
    this.velocity = [0, 0];
    if (command === "undo") this.undo();
    else this.redo();
    return true;
  }

  /** End the current stroke or gesture. `lift` is the pointerup that ended it, when there was one. */
  private finish(c: Current, lift: PointerEvent | null) {
    this.conclude(c, lift);
    for (const change of this.waiting.splice(0)) this.receive(change);
    this.refreshPhotos();
    this.invalidate(true); // the tiles that waited for the pen to lift
  }

  private conclude(c: Current, lift: PointerEvent | null) {
    clearTimeout(this.holdTimer);
    this.current = null;
    if (lift?.pointerType !== "touch") this.lastPen = performance.now();

    if (c.mode === "mark") {
      // A tap, not a drag that happened to start on the mark.
      if (lift && Math.hypot(this.pos(lift)[0] - c.start[0], this.pos(lift)[1] - c.start[1]) < 12) this.openMark(c.mark);
      return;
    }
    if (c.mode === "ink" && (this.tool.kind === "pen" || this.tool.kind === "highlighter")) {
      if (!c.shape && lift) {
        // The lift position only arrives with pointerup. Without it a fast stroke ends
        // short of where the pen left the glass. Pressure is 0 on lift, so reuse the last one.
        const [x, y] = this.local(lift, c.page);
        const last = c.points[c.points.length - 1];
        if (x !== last[0] || y !== last[1]) c.points.push([x, y, last[2]]);
      }
      const p = this.pages[c.page];
      if (!p) return this.drawOverlay(); // the page went away under the pen: nothing to write on
      if (this.scribbleErase && this.tool.kind === "pen" && !c.shape && isScribble(c.points)) {
        const hit = scribbleTargets(c.points, p.drawn.map((d) => d.stroke));
        if (hit.length) {
          // The zigzag was a command, not ink: remove what it covers and keep nothing of it.
          this.commit({ before: hit, after: [] });
          return this.drawOverlay();
        }
      }
      const stroke: Stroke = {
        format_version: STROKE_FORMAT_VERSION,
        id: crypto.randomUUID(),
        page_id: p.page.id,
        tool: this.tool.kind,
        color: this.tool.color,
        size: this.tool.size,
        scale: Math.round(this.view.s * 1000) / 1000,
        points: c.shape ? shapePoints(c.shape) : c.points,
        created_at: Date.now(),
      };
      // Fast path: paint just this stroke instead of redrawing the page.
      const d = makeDrawn(stroke);
      p.drawn.push(d);
      // Now, not on the next frame: the line would blink as it leaves the overlay.
      if (this.dirty || this.renderFrame || this.view.s !== this.drawnFor.s) {
        this.layers.delete(c.page);
        this.render();
      } else this.addInk(c.page, d);
      this.growIfLastHasInk();
      db.strokes
        .add(stroke)
        .catch(() => this.events.onError("No se pudo guardar el último trazo. Revisa el espacio libre del iPad."));
      this.record({ before: [], after: [stroke] });
      this.tell({ strokes: [stroke] });
    } else if (c.mode === "erase" && c.removed.length) {
      // Already removed from the screen as the eraser passed; persist and make it undoable.
      db.strokes
        .bulkDelete(c.removed.map((s) => s.id))
        .catch(() => this.events.onError("No se pudo guardar el borrado."));
      this.record({ before: c.removed, after: [] });
      this.tell({ goneStrokes: c.removed.map((s) => s.id) });
      this.events.onEraseEnd();
    } else if (c.mode === "lasso") {
      const loop = c.points.length > 2, around = boxOf(c.points);
      // It is about the page it goes around, wherever it began: the gap above a page belongs to the one before.
      const over = this.pageAt(c.page * PITCH + (around[1] + around[3]) / 2), up = (c.page - over) * PITCH, p = this.pages[over];
      const line = c.points.map(([x, y]): XY => [x, y + up]);
      if (Math.max(around[2] - around[0], around[3] - around[1]) * this.view.s < TAP_LASSO) {
        this.select(null);
        this.tapPhoto(this.toScreen(over, line[0]));
        return;
      }
      const items = loop && p ? p.drawn.filter((d) => fractionInside(d.stroke.points, line) >= 0.5) : [];
      const photos = loop ? this.photosOn(over).filter((photo) => inLasso(photo, line)) : [];
      this.reselect({ page: over }, items.map((d) => d.stroke), photos);
    } else if (c.mode === "turn") {
      this.hidden = new Set();
      const photo = this.selection!.photos[0], angle = draggedAngle(photo, c.start, c.now);
      if (angle === photo.picture.angle) this.invalidate();
      else this.changePhoto((p) => withAngle(p, angle));
    } else if (c.mode === "move" || c.mode === "scale") {
      const sel = this.selection!;
      this.hidden = new Set();
      if (c.now[0] === c.start[0] && c.now[1] === c.start[1]) {
        this.invalidate();
      } else {
        const f = this.transformOf(c);
        const before = sel.items.map((d) => d.stroke);
        const after = before.map((s) => ({ ...s, points: s.points.map(([x, y, pr]): Point => [...f(x, y), pr]) }));
        const photos = sel.photos.map((p) => transformed(p, f));
        const page = c.mode === "move" ? this.land(sel.page, after, photos) : sel.page;
        this.commit({ before, after, photos: { before: sel.photos, after: photos } });
        this.reselect({ ...sel, page }, after, photos);
        this.growIfLastHasInk();
      }
    }
    this.drawOverlay();
  }

  /**
   * Safari does not always give the Pencil its pointer events: with a hand already
   * resting on the glass, the first stroke's pointerdown can be withheld, or the
   * stroke cancelled part-way, and nothing more arrives until the pen lifts. Touch
   * events keep coming and say which touch is the stylus, so they are the safety
   * net: whenever the stylus is on the glass and no stroke is running, draw from them.
   *
   * Calling preventDefault here also stops Safari's own long-press and scroll
   * handling from taking the touches away.
   */
  private stylusTouch = (e: TouchEvent) => {
    e.preventDefault();
    for (const touch of Array.from(e.changedTouches)) {
      if ((touch as Touch & { touchType?: string }).touchType !== "stylus") continue;
      const id = TOUCH_ID - touch.identifier;
      const as = (type: string) =>
        ({
          type, pointerType: "pen", pointerId: id, button: 0,
          clientX: touch.clientX, clientY: touch.clientY, pressure: touch.force,
        }) as unknown as PointerEvent;
      if (e.type === "touchstart" || e.type === "touchmove") {
        this.stylusId = touch.identifier;
        // Pointer events fire before touch events, so a stroke would already exist.
        if (!this.current) this.down(as("pointerdown"));
        else if (e.type === "touchmove") {
          // The stroke is being drawn from pointer events and they have gone quiet
          // while the Pencil keeps moving: take the same stroke over from here.
          const stalled = this.current.id > TOUCH_ID && performance.now() - this.lastPen > POINTER_STALL_MS;
          if (stalled) this.current.id = id;
          if (this.current.id === id) this.move(as("pointermove"));
        }
      } else {
        this.stylusId = null;
        if (this.current?.id === id) this.up(as(e.type === "touchend" ? "pointerup" : "pointercancel"));
      }
    }
  };

  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    this.stopGlide();
    this.frame = null;
    const [x, y] = this.pos(e);
    this.applyView(
      e.ctrlKey
        ? zoomAt(this.view, x, y, Math.exp(-e.deltaY * 0.01))
        : { ...this.view, tx: this.view.tx + this.rest[0] - e.deltaX, ty: this.view.ty + this.rest[1] - e.deltaY },
    );
  };

  private prevent = (e: Event) => e.preventDefault();

  private resize = () => {
    const { clientWidth: width, clientHeight: height } = this.host;
    if (!width || !height || (this.overlay.width === Math.round(width * (window.devicePixelRatio || 1)) && this.overlay.height === Math.round(height * (window.devicePixelRatio || 1)))) return;
    // A page that filled the old width fills the new one, on the same spot of the notebook.
    const fitted = Math.abs(this.view.s / fitWidth(this.width, height).s - 1) < 0.02;
    this.width = width;
    this.sizeOverlay();
    const s = fitted ? fitWidth(width, height).s : this.view.s;
    this.stopGlide(); // it was going somewhere of another size
    this.applyView({ s, tx: this.view.tx, ty: TOP + ((this.view.ty - TOP) * s) / this.view.s });
    this.drawOverlay(); // at once: resizing a canvas empties it
    this.render();
  };
}
