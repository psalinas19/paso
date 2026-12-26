import type { ReactNode } from "react";

/** Fingertips on the glass: the number of them is the gesture. */
function Fingers({ n }: { n: 1 | 2 | 3 }) {
  const at = { 1: [[20, 20]], 2: [[13, 22], [27, 18]], 3: [[9, 24], [20, 16], [31, 20]] }[n];
  return <Drawing>{at.map(([x, y]) => <circle key={x} cx={x} cy={y} r="5" fill="currentColor" />)}</Drawing>;
}

function Drawing({ children }: { children: ReactNode }) {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const GUIDE: { title: string; rows: { icon: ReactNode; do: string; get: ReactNode }[] }[] = [
  {
    title: "Con los dedos",
    rows: [
      { icon: <Fingers n={1} />, do: "Arrastra con un dedo", get: "Mueve la hoja. El lápiz es el que escribe." },
      { icon: <Drawing><path d="M16 24L7 33M7 26v7h7M24 16l9-9M26 7h7v7" /></Drawing>, do: "Pellizca con dos dedos", get: "Acerca o aleja la hoja." },
      { icon: <Fingers n={2} />, do: "Toque rápido con dos dedos", get: "Deshace lo último que hiciste." },
      { icon: <Fingers n={3} />, do: "Toque rápido con tres dedos", get: "Rehace lo que acabas de deshacer." },
    ],
  },
  {
    title: "Con el lápiz",
    rows: [
      { icon: <Drawing><path d="M7 30L33 10" /><circle cx="33" cy="10" r="2.5" fill="currentColor" /></Drawing>, do: "Dibuja una figura y deja el lápiz quieto, sin levantarlo", get: "Se endereza sola: recta, flecha, círculo, triángulo o rectángulo." },
      { icon: <Drawing><path d="M12 30l-6-6L20 10l10 10-10 10zM13 17l10 10M12 30h20" /></Drawing>, do: "Borrador", get: "Borra lo que tocas y, al levantar, vuelve a la pluma." },
      { icon: <Drawing><path d="M6 26l5-12 4 12 5-12 4 12 5-12 5 12" /></Drawing>, do: "Garabatea encima de algo", get: "Lo borra, si lo encendiste en Escritura y gestos." },
    ],
  },
  {
    title: "Mover y cambiar",
    rows: [
      { icon: <Drawing><ellipse cx="20" cy="17" rx="14" ry="9" strokeDasharray="4 4" /><path d="M11 25c-1 3-1 5 2 8" /></Drawing>, do: "Lazo: encierra lo que quieras", get: "Arrástralo para moverlo, también a otra hoja. Las esquinas cambian el tamaño. Junto a lo que encerraste salen Revisar, Graficar, Duplicar y Borrar." },
      { icon: <Drawing><rect x="6" y="9" width="28" height="22" rx="3" /><path d="M7 27l8-7 5 4 6-7 8 8" /></Drawing>, do: "Toca una foto con el dedo", get: "La selecciona para moverla, girarla, recortarla o mandarla al frente o al fondo." },
      { icon: <Drawing><path d="M20 9v22M9 20h22" /></Drawing>, do: "Botón +", get: "Agrega fotos, un PDF o una celda de Python." },
    ],
  },
  {
    title: "Revisar",
    rows: [
      { icon: <Drawing><path d="M8 21l8 8 16-18" /></Drawing>, do: "Encierra el desarrollo con el lazo y toca Revisar", get: "La hoja completa se revisa desde ⋯." },
      { icon: <Drawing><path d="M8 13l4 4 7-8M8 28h24M24 13h8" /></Drawing>, do: "Toca una marca junto a un renglón", get: "Dice qué se comprobó de ese paso y puede darte una pista." },
    ],
  },
];

/** What every gesture and tool does, in the words of what you want to do. */
export function Guide() {
  return GUIDE.map((group) => (
    <section key={group.title} className="guide">
      <h3>{group.title}</h3>
      <dl className="card">
        {group.rows.map((row) => (
          <div key={row.do}>
            {row.icon}
            <dt>{row.do}</dt>
            <dd>{row.get}</dd>
          </div>
        ))}
      </dl>
    </section>
  ));
}
