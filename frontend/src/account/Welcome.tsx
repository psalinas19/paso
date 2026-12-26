import { SignIn } from "./SignIn";

/** The first thing someone new sees: what this is, and how to come in. */
export function Welcome({ onSkip }: { onSkip(): void }) {
  return (
    <main className="welcome">
      <div>
        <h1>Write</h1>
        <p className="lead">Un cuaderno que revisa tus ejercicios.</p>
        <ol>
          <li>Escribe con tu lápiz, como en papel.</li>
          <li>Encierra tu desarrollo y toca <b>Revisar</b>.</li>
          <li>Te dice en qué renglón está el error y te ayuda a entenderlo.</li>
        </ol>
      </div>
      <section aria-label="Entrar">
        <SignIn onSkip={onSkip} />
        <p className="muted">Sin cuenta puedes escribir todo lo que quieras; la revisión y la copia de tus notas la necesitan.</p>
      </section>
    </main>
  );
}
