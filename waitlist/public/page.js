// The challenge, and the form. The page reads the same without this, except
// that the form needs it.
const $ = (id) => document.getElementById(id);
const from = new URLSearchParams(location.search).get("de") ?? "";

async function send(path, data) {
  try {
    const answer = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    const body = await answer.json();
    return answer.ok ? null : body.error;
  } catch {
    return "No hubo conexión. Revisa tu internet e inténtalo de nuevo.";
  }
}

/** Wires a form: one try at a time, the problem said beside it. */
function wire(form, path, read, done) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button"), error = form.querySelector(".error"), says = button.textContent;
    button.disabled = true;
    button.textContent = "Un momento…";
    const problem = await send(path, read(new FormData(form)));
    button.disabled = false;
    button.textContent = says;
    error.hidden = !problem;
    error.textContent = problem ?? "";
    if (!problem) done();
  });
}

const lines = [...document.querySelectorAll(".line")];
if (lines.length) {
  const start = performance.now();
  let hinted = false;
  const tell = (strong, text) => {
    const p = document.createElement("p"), s = document.createElement("strong");
    s.textContent = strong;
    p.append(s, text);
    $("told").replaceChildren(p);
  };
  lines.forEach((line, i) => line.addEventListener("click", () => {
    if (i === 0) return tell("Ese es el ejercicio.", "Ahí no hay nada que revisar todavía. Busca más abajo.");
    if (i === 1) {
      line.classList.remove("fine");
      void line.offsetWidth; // so that it shakes again
      line.classList.add("fine");
      return tell("Ese está bien.", "Es la integración por partes, tal cual.");
    }
    const seconds = Math.max(1, Math.round((performance.now() - start) / 1000));
    lines[1].classList.add("fine");
    line.classList.add("wrong");
    for (const l of lines) l.disabled = true;
    $("hint").hidden = true;
    tell("Ahí está. Era menos, no más.", `${hinted ? "Con una pista, " : ""}${hinted ? "lo" : "Lo"} encontraste en ${seconds} ${seconds === 1 ? "segundo" : "segundos"}. En una hoja llena no siempre es tan fácil.`);
  }));
  $("hint").addEventListener("click", () => {
    hinted = true;
    tell("Una pista.", "Estás restando la integral de eˣ. ¿Qué signo le queda al resultado?");
    $("hint").hidden = true;
  });
}

if ($("join")) {
  wire($("join"), "/api/join", (data) => ({
    email: data.get("email"),
    subject: data.get("subject"),
    ipad: data.has("ipad") ? data.get("ipad") === "si" : undefined,
    adult: data.has("adult"),
    website: data.get("website"),
    notice: $("join").dataset.notice,
    source: from,
  }), () => {
    $("join").hidden = true;
    $("done").hidden = false;
    $("done").focus();
  });
  $("share").addEventListener("click", async () => {
    const url = `${location.origin}/?de=reto`, text = "¿Cuál de estos pasos está mal? A ver en cuántos segundos lo ves.";
    if (navigator.share) return navigator.share({ text, url }).catch(() => {});
    await navigator.clipboard.writeText(`${text} ${url}`).then(() => { $("share").textContent = "Enlace copiado"; }, () => { $("share").textContent = url; });
  });
}

if ($("leave")) wire($("leave"), "/api/leave", (data) => ({ email: data.get("email") }), () => {
  $("leave").hidden = true;
  $("gone").hidden = false;
});
