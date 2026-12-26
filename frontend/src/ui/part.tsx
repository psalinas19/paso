// Parts of the app that are not needed to start writing. They are read once the
// page is up, before anyone asks for them, so that opening the app does not wait
// for them and opening them does not wait either.
import { lazy, Suspense, type ComponentType } from "react";

const waiting: (() => Promise<unknown>)[] = [];

function Missing() {
  return (
    <div className="banner banner-error" role="alert">
      No se pudo cargar esta parte de la app. Revisa tu conexión, cierra Write y vuelve a abrirla: tus notas están guardadas.
    </div>
  );
}

export function part<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let loading: Promise<ComponentType<P>> | undefined;
  // Asked for again after a failure, it tries again.
  const get = () => (loading ??= load().catch((error) => {
    loading = undefined;
    throw error;
  }));
  waiting.push(get);
  const Lazy = lazy(() => get().catch(() => Missing as ComponentType<P>).then((component) => ({ default: component })));
  return function Part(props: P) {
    return <Suspense fallback={null}><Lazy {...props} /></Suspense>;
  };
}

/** Long enough for the notebook to be on screen: opening the database leaves gaps that look like rest. */
const SETTLE_MS = 1500;

/** Read every part, one after another, while there is nothing better to do. */
export async function loadParts(): Promise<void> {
  await new Promise((next) => setTimeout(next, SETTLE_MS));
  const idle = () => new Promise<unknown>((next) => ("requestIdleCallback" in window ? requestIdleCallback(next, { timeout: 2000 }) : setTimeout(next, 200)));
  for (const get of waiting) {
    await idle();
    await get().catch(() => {});
  }
}
