// "A second brain that builds itself": what each page is about, found in what
// the app has already read of it (its reviews, the text of imported pages), and
// which pages are about the same thing. Pure, local and free: no model involved.
import type { Page, Review } from "../db";

export interface Concept { id: string; name: string; pages: string[] }
export interface PageNode {
  id: string;
  notebookId: string;
  /** "Apuntes, página 3" */
  title: string;
  subject: string;
  concepts: string[];
  /** The pages most like it, best first. */
  related: string[];
}
export interface KnowledgeMap { concepts: Concept[]; pages: PageNode[] }

/** What the map is built from: a page with the words and formulas known of it. */
export interface Source { page: Page; title: string; subject: string; text: string }

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Name and how it shows, in plain lower-case text without accents or in the
// SymPy form of a formula (lower-cased too).
const KNOWN: [string, RegExp][] = [
  ["Transformada de Laplace", /laplacetransform|\blaplace\b|\\mathcal ?\{?l\}?/],
  ["Transformada inversa", /inverselaplace|transformada inversa/],
  ["Transformada de Fourier", /\bfourier\b/],
  ["Transformada Z", /transformada z\b/],
  ["Derivadas", /derivative\(|\bderivad|\\frac\{d\}|\bdiferenciacion\b/],
  ["Integrales", /integral\(|\bintegral(?:es)?\b|\\int\b|\bintegracion\b/],
  ["Límites", /limit\(|\blimites?\b|\\lim\b/],
  ["Series", /\bsum\(|\\sum\b|\bseries? de\b|\btaylor\b/],
  ["Ecuaciones diferenciales", /derivative\([^=]*eq\(|eq\([^=]*derivative\(|ecuacion(?:es)? diferencial|\bedos?\b/],
  ["EDO de segundo orden", /derivative\([^()]*(?:\([^()]*\))?[^()]*(?:\(t, 2\)|\(x, 2\)|, (?:t, t|x, x)\))|segundo orden|y''|\\ddot/],
  ["Condiciones iniciales", /condicion(?:es)? inicial|valor(?:es)? inicial|subs\(.*derivative/],
  ["Variables separables", /variables separables|separacion de variables/],
  ["Factor integrante", /factor integrante/],
  ["Ecuación característica", /ecuacion caracteristica|polinomio caracteristico/],
  ["Coeficientes indeterminados", /coeficientes indeterminados/],
  ["Fracciones parciales", /fracciones parciales/],
  ["Matrices", /matrix\(|\bmatri(?:z|ces)\b|\\begin\{[pb]?matrix\}/],
  ["Determinantes", /\bdet\(|\bdeterminantes?\b/],
  ["Valores propios", /\beigen|(?:valor|vector)(?:es)? propios?|autovalor/],
  ["Sistemas de ecuaciones", /sistemas? de ecuaciones/],
  ["Vectores", /\bvector(?:es|ial)?\b|\\vec\b/],
  ["Trigonometría", /\b(?:sin|cos|tan)\(|\btrigonometri/],
  ["Exponenciales y logaritmos", /\bexp\(|\blog\(|\\ln\b|\blogaritm|\bexponencial/],
  ["Números complejos", /\bnumeros? complejos?\b|\bimaginari/],
  ["Newton-Raphson", /newton[- ]raphson/],
  ["Bisección", /\bbiseccion\b/],
  ["Runge-Kutta", /runge[- ]kutta/],
  ["Interpolación", /\binterpolacion\b|\blagrange\b/],
  ["Integración numérica", /\bsimpson\b|regla del trapecio|integracion numerica/],
  ["Leyes de Newton", /leyes? de newton|segunda ley/],
  ["Trabajo y energía", /\benergia (?:cinetica|potencial|mecanica)|trabajo y energia/],
  ["Cantidad de movimiento", /cantidad de movimiento|\bmomentum\b|\bimpulso\b/],
  ["Cinemática", /\bcinematica\b|movimiento (?:rectilineo|circular|parabolico)/],
  ["Vibraciones", /\bvibraci|\bamortigua|masa[- ]resorte/],
  ["Fricción", /\bfriccion\b|\brozamiento\b/],
  ["Leyes de Kirchhoff", /\bkirchhoff\b/],
  ["Ley de Ohm", /ley de ohm/],
  ["Capacitores e inductores", /\bcapacitor|\binductor|\binductancia\b|\bcapacitancia\b/],
  ["Circuitos RLC", /\brlc\b|\bcircuitos? r[lc]\b/],
  ["Fasores e impedancia", /\bfasor|\bimpedancia/],
  ["Thévenin y Norton", /\bthevenin\b|\bnorton\b/],
  ["Función de transferencia", /funcion(?:es)? de transferencia/],
  ["Diagramas de bloques", /diagramas? de bloques/],
  ["Lazo cerrado", /lazo (?:cerrado|abierto)|\bretroalimentaci/],
  ["Estabilidad", /\bestabilidad\b|\brouth\b|\bnyquist\b/],
  ["Lugar de las raíces", /lugar (?:geometrico )?de las raices/],
  ["Diagrama de Bode", /\bbode\b/],
  ["Control PID", /\bpid\b|\bcontrolador/],
  ["Espacio de estados", /espacio de estados|variables? de estado/],
  ["Polos y ceros", /polos y ceros|\bpolos\b/],
  ["Álgebra booleana", /algebra booleana|compuertas? logicas?|mapas? de karnaugh/],
  ["Probabilidad", /\bprobabilidad|\bdistribucion normal\b|desviacion estandar/],
];

// Long words that say nothing about the subject.
const EMPTY = new Set("ademas algunos anterior aplicando apuntes calcular capitulo clase cualquier cuando cuanto desarrollo despues determina determinar diferentes ejemplo ejemplos ejercicio ejercicios encontrar encuentra entonces ecuacion ecuaciones forma formula funcion funciones general ingenieria manera mediante metodo mientras mismo nombre numero numeros obtener obtenemos obtiene pagina paginas permite podemos primera primero problema problemas profesor propiedades respuesta respuestas respecto resolver resolviendo resultado resultados resuelve segunda segundo siguiente siguientes solucion soluciones solamente tenemos tercera tienen tiene universidad utilizando utilizar valor valores verdadero variable variables".split(" "));

/** Everything a review says about its page: what was written, and the topics the model named. */
export function textOfReview(r: Review): string {
  const steps = r.recognition.steps.flatMap((s) => [s.latex, s.sympy ?? ""]);
  return [...steps, r.hint?.topic ?? "", r.solution?.method ?? "", r.explanation?.overview ?? ""].join("\n");
}

const MIN_WORD = 7;

export function buildMap(sources: Source[]): KnowledgeMap {
  const found = new Map<string, Set<string>>(); // concept name -> page ids
  const add = (name: string, page: string) => found.set(name, (found.get(name) ?? new Set()).add(page));
  const words = new Map<string, { pages: Set<string>; shown: string }>();
  for (const { page, text } of sources) {
    const clean = plain(text);
    for (const [name, pattern] of KNOWN) if (pattern.test(clean)) add(name, page.id);
    // Only prose has words worth sharing: that is the text of imported pages.
    for (const word of (page.text ?? "").match(/\p{L}+/gu) ?? []) {
      const key = plain(word);
      if (key.length < MIN_WORD || EMPTY.has(key)) continue;
      const entry = words.get(key) ?? { pages: new Set(), shown: word.toLowerCase() };
      entry.pages.add(page.id);
      words.set(key, entry);
    }
  }
  // A word links pages when a few share it: one page is no link, and most pages is no news.
  const most = Math.max(2, Math.floor(sources.length * 0.4));
  const covered = plain([...found.keys()].join(" "));
  [...words].filter(([key, { pages }]) => pages.size >= 2 && pages.size <= most && !covered.includes(key.replace(/(?:es|s)$/, "")))
    .sort((a, b) => b[1].pages.size - a[1].pages.size || a[0].localeCompare(b[0]))
    .slice(0, 25)
    .forEach(([, { pages, shown }]) => pages.forEach((p) => add(shown[0].toUpperCase() + shown.slice(1), p)));

  const concepts: Concept[] = [...found].map(([name, pages]) => ({ id: `c:${name}`, name, pages: [...pages] }))
    .sort((a, b) => b.pages.length - a.pages.length || a.name.localeCompare(b.name));
  const of = new Map<string, Concept[]>();
  for (const c of concepts) for (const p of c.pages) of.set(p, [...(of.get(p) ?? []), c]);
  const pages = sources.filter((s) => of.has(s.page.id)).map((s): PageNode => {
    // Sharing something rare says more than sharing what is everywhere.
    const score = new Map<string, number>();
    for (const c of of.get(s.page.id)!) {
      const weight = Math.log(1 + sources.length / c.pages.length);
      for (const other of c.pages) if (other !== s.page.id) score.set(other, (score.get(other) ?? 0) + weight);
    }
    return {
      id: s.page.id, notebookId: s.page.notebook_id, title: s.title, subject: s.subject, concepts: of.get(s.page.id)!.map((c) => c.id),
      related: [...score].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([id]) => id),
    };
  });
  return { concepts, pages };
}

export type Spot = { x: number; y: number };

/** Where to draw each node: things that are linked pull together, everything else pushes apart. Always the same for the same map. */
export function layout(ids: string[], links: [string, string][], size = 1000): Map<string, Spot> {
  const n = ids.length, index = new Map(ids.map((id, i) => [id, i]));
  // A sunflower to start from: spread out, and no two in the same place.
  const x = ids.map((_, i) => Math.sqrt((i + 0.5) / n) * Math.cos(i * 2.39996)), y = ids.map((_, i) => Math.sqrt((i + 0.5) / n) * Math.sin(i * 2.39996));
  const edges = links.flatMap(([a, b]) => (index.has(a) && index.has(b) ? [[index.get(a)!, index.get(b)!]] : []));
  const k = 1.1 / Math.sqrt(Math.max(1, n));
  for (let heat = 0.12, round = 0; round < 220; round++, heat *= 0.98) {
    const dx = new Float64Array(n), dy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const ax = x[i] - x[j], ay = y[i] - y[j], d2 = ax * ax + ay * ay + 1e-6, f = (k * k) / d2;
        dx[i] += ax * f; dy[i] += ay * f; dx[j] -= ax * f; dy[j] -= ay * f;
      }
      dx[i] -= x[i] * 0.35 * k; dy[i] -= y[i] * 0.35 * k; // nothing drifts away
    }
    for (const [a, b] of edges) {
      const ax = x[a] - x[b], ay = y[a] - y[b], f = Math.hypot(ax, ay) / k * 0.12;
      dx[a] -= ax * f; dy[a] -= ay * f; dx[b] += ax * f; dy[b] += ay * f;
    }
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(dx[i], dy[i]) || 1, step = Math.min(d, heat);
      x[i] += (dx[i] / d) * step; y[i] += (dy[i] / d) * step;
    }
  }
  const reach = Math.max(1e-6, ...x.map(Math.abs), ...y.map(Math.abs));
  return new Map(ids.map((id, i) => [id, { x: Math.round((x[i] / reach) * size * 0.46 + size / 2), y: Math.round((y[i] / reach) * size * 0.46 + size / 2) }]));
}
