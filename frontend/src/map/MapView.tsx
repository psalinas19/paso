import { Empty, Head } from "../ui/Screen";
import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { db } from "../db";
import { buildMap, layout, textOfReview, type Source } from "./graph";

const SIZE = 1000;
/** Beyond this many pages the picture is a smudge: the most connected ones are drawn, all are listed. */
const MAX_DRAWN = 140;

async function sources(): Promise<Source[]> {
  const [pages, notebooks, subjects, reviews] = await Promise.all([db.pages.toArray(), db.notebooks.toArray(), db.subjects.toArray(), db.reviews.toArray()]);
  const subject = new Map(subjects.map((s) => [s.id, s.name])), notebook = new Map(notebooks.map((n) => [n.id, n]));
  const said = new Map<string, string[]>();
  for (const r of reviews) said.set(r.page_id, [...(said.get(r.page_id) ?? []), textOfReview(r)]);
  const place = new Map<string, number>();
  const count = new Map<string, number>();
  for (const p of pages.sort((a, b) => a.position - b.position)) {
    count.set(p.notebook_id, (count.get(p.notebook_id) ?? 0) + 1);
    place.set(p.id, count.get(p.notebook_id)!);
  }
  return pages.flatMap((page) => {
    const book = notebook.get(page.notebook_id), text = [...(said.get(page.id) ?? []), page.text ?? ""].join("\n");
    return book && text.trim() ? [{ page, text, title: `${book.title}, página ${place.get(page.id)}`, subject: subject.get(book.subject_id) ?? "" }] : [];
  });
}

/** The map of what the notes cover (ADR 0017): concepts, the pages about each, and which pages go together. */
export function MapView({ focus, onBack, onOpen }: {
  /** Arrive with this page picked. */
  focus?: string;
  onBack(): void;
  onOpen(notebookId: string, pageId: string): void;
}) {
  const all = useLiveQuery(sources);
  const [subject, setSubject] = useState("");
  const [picked, setPicked] = useState<string | undefined>(focus);
  const [view, setView] = useState({ x: 0, y: 0, w: SIZE });
  const fingers = useRef(new Map<number, [number, number]>());
  const moved = useRef(false);
  const svg = useRef<SVGSVGElement>(null);

  const map = useMemo(() => buildMap((all ?? []).filter((s) => !subject || s.subject === subject)), [all, subject]);
  const drawn = useMemo(() => {
    const pages = [...map.pages].sort((a, b) => b.concepts.length - a.concepts.length).slice(0, MAX_DRAWN);
    const here = new Set(pages.map((p) => p.id));
    const links = pages.flatMap((p) => p.concepts.map((c): [string, string] => [c, p.id]));
    const concepts = map.concepts.filter((c) => c.pages.some((p) => here.has(p)));
    return { pages, concepts, links, at: layout([...concepts.map((c) => c.id), ...pages.map((p) => p.id)], links, SIZE) };
  }, [map]);
  if (!all) return null;

  const subjects = [...new Set(all.map((s) => s.subject))].sort();
  const pageOf = new Map(map.pages.map((p) => [p.id, p])), conceptOf = new Map(map.concepts.map((c) => [c.id, c]));
  const page = picked ? pageOf.get(picked) : undefined, concept = picked ? conceptOf.get(picked) : undefined;
  const lit = new Set(page ? [page.id, ...page.concepts, ...page.related] : concept ? [concept.id, ...concept.pages] : []);
  const dim = (id: string) => (lit.size && !lit.has(id) ? "dim" : undefined);

  const zoom = (factor: number, cx = 0.5, cy = 0.5) =>
    setView((v) => {
      const w = Math.max(200, Math.min(SIZE * 1.4, v.w * factor));
      return { w, x: v.x + (v.w - w) * cx, y: v.y + (v.w - w) * cy };
    });
  const part = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect(), side = Math.min(r.width, r.height) || 1;
    return [(e.clientX - r.left - (r.width - side) / 2) / side, (e.clientY - r.top - (r.height - side) / 2) / side];
  };
  const move = (e: PointerEvent) => {
    const before = fingers.current.get(e.pointerId);
    if (!before) return;
    const now = part(e), others = [...fingers.current].filter(([id]) => id !== e.pointerId);
    if (!moved.current && Math.hypot(now[0] - before[0], now[1] - before[1]) < 0.01) return; // a tap trembles
    moved.current = true;
    fingers.current.set(e.pointerId, now);
    if (others.length) {
      const [, o] = others[0];
      zoom((Math.hypot(before[0] - o[0], before[1] - o[1]) || 1) / (Math.hypot(now[0] - o[0], now[1] - o[1]) || 1), (now[0] + o[0]) / 2, (now[1] + o[1]) / 2);
    } else setView((v) => ({ ...v, x: v.x - (now[0] - before[0]) * v.w, y: v.y - (now[1] - before[1]) * v.w }));
  };
  const lift = (e: PointerEvent) => fingers.current.delete(e.pointerId);
  const pick = (id: string) => () => !moved.current && setPicked((now) => (now === id ? undefined : id));
  const link = (id: string) => {
    const p = pageOf.get(id);
    return p && (
      <li key={id}>
        <button type="button" className="link" onClick={() => setPicked(id)}>{p.title}</button>
        <button type="button" className="quiet" onClick={() => onOpen(p.notebookId, p.id)}>Abrir</button>
      </li>
    );
  };

  return (
    <main className="library map">
      <Head title="Mapa de temas" onBack={onBack}>
        {subjects.length > 1 && (
          <select aria-label="Materia" value={subject} onChange={(e) => { setSubject(e.target.value); setPicked(undefined); }}>
            <option value="">Todas las materias</option>
            {subjects.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
      </Head>
      {map.pages.length > 0 && <p className="muted">
        Se arma solo con lo que la app ya leyó: tus revisiones y el texto de los PDF que importaste. Una hoja que no has revisado no aparece.
      </p>}
      {!map.pages.length ? (
        <Empty title="Todavía no hay nada que enlazar" icon={<><circle cx="6" cy="7" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="13" cy="18" r="2.5" /><path d="M8.5 7l7-.8M7 9.4l5 6.4M17 8.4l-3 7.2" /></>}>
          El mapa se arma solo con tus revisiones y con el texto de los PDF que importes. Revisa algún desarrollo y vuelve.
        </Empty>
      ) : (
        <div className="chart">
          <svg
            ref={svg}
            viewBox={`${view.x} ${view.y} ${view.w} ${view.w}`}
            role="group"
            aria-label={`Mapa con ${map.concepts.length} temas y ${map.pages.length} páginas`}
            onPointerDown={(e) => { if (!fingers.current.size) moved.current = false; fingers.current.set(e.pointerId, part(e)); }}
            onPointerMove={move}
            onPointerUp={lift}
            onPointerCancel={lift}
            onPointerLeave={lift}
            onWheel={(e: WheelEvent) => zoom(Math.exp(e.deltaY * 0.0015), ...part(e))}
          >
            {drawn.links.map(([c, p]) => {
              const a = drawn.at.get(c)!, b = drawn.at.get(p)!;
              return <line key={c + p} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={lit.size && !(lit.has(c) && lit.has(p)) ? "dim" : undefined} />;
            })}
            {drawn.pages.map((p) => {
              const { x, y } = drawn.at.get(p.id)!;
              return (
                <g key={p.id} className={`page ${dim(p.id) ?? ""} ${picked === p.id ? "picked" : ""}`} onClick={pick(p.id)}>
                  <title>{p.title}</title>
                  <circle cx={x} cy={y} r={22} className="reach" />
                  <rect x={x - 6} y={y - 8} width={12} height={16} rx={2} />
                </g>
              );
            })}
            {drawn.concepts.map((c) => {
              const { x, y } = drawn.at.get(c.id)!, r = 9 + 4 * Math.sqrt(c.pages.length);
              return (
                <g key={c.id} className={`concept ${dim(c.id) ?? ""} ${picked === c.id ? "picked" : ""}`} onClick={pick(c.id)}>
                  <circle cx={x} cy={y} r={Math.max(22, r)} className="reach" />
                  <circle cx={x} cy={y} r={r} />
                  <text x={x} y={y - r - 6} textAnchor="middle">{c.name}</text>
                </g>
              );
            })}
          </svg>
          <aside aria-live="polite">
            {page ? (
              <>
                <h2>{page.title}</h2>
                <p className="muted">{page.subject}</p>
                <button type="button" className="primary" onClick={() => onOpen(page.notebookId, page.id)}>Abrir esta hoja</button>
                <h3>Temas</h3>
                <ul>{page.concepts.map((id) => <li key={id}><button type="button" className="link" onClick={() => setPicked(id)}>{conceptOf.get(id)!.name}</button></li>)}</ul>
                <h3>Hojas relacionadas</h3>
                {page.related.length ? <ul>{page.related.map(link)}</ul> : <p className="muted">Ninguna por ahora.</p>}
              </>
            ) : concept ? (
              <>
                <h2>{concept.name}</h2>
                <ul>{concept.pages.map(link)}</ul>
              </>
            ) : (
              <>
                <h2>Temas</h2>
                {focus && picked === focus && <p className="muted">De esa hoja la app todavía no ha leído nada.</p>}
                <ul>
                  {map.concepts.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="link" onClick={() => setPicked(c.id)}>{c.name}</button>
                      <span className="muted">{c.pages.length === 1 ? "1 hoja" : `${c.pages.length} hojas`}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}
