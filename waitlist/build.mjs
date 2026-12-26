// public/ -> dist/, with who answers for the data written in the privacy page.
// That is asked once and stays on this computer: the repository is public.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const FILE = "responsable.json";
const ASK = {
  NAME: "Nombre completo de quien responde por los datos: ",
  PLACE: "Ciudad y estado: ",
  EMAIL: "Correo de contacto (se verá en la página): ",
};

async function responsible() {
  if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, "utf8"));
  console.log("\nEl aviso de privacidad es público y tiene que decir quién guarda los correos.\n");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const lines = terminal[Symbol.asyncIterator]();
  const who = {};
  for (const [key, question] of Object.entries(ASK)) {
    while (!who[key]) {
      process.stdout.write(question);
      const { value, done } = await lines.next();
      if (done) throw new Error("Faltaron respuestas; no se guardó nada.");
      who[key] = value.trim();
    }
  }
  terminal.close();
  writeFileSync(FILE, JSON.stringify(who, null, 2));
  return who;
}

const plain = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const who = await responsible();
rmSync("dist", { recursive: true, force: true });
cpSync("public", "dist", { recursive: true });
const page = "dist/privacidad.html";
const html = readFileSync(page, "utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!who[key]) throw new Error(`Falta ${key} en ${FILE}. Bórralo y vuelve a empezar.`);
  return plain(who[key]);
});
writeFileSync(page, html);

if (process.argv.includes("--deploy")) {
  // wrangler writes the database's id into the file it is given. Given a copy,
  // the one in the repository stays as it is and `git pull` never trips on it.
  const copy = "wrangler.publish.jsonc";
  cpSync("wrangler.jsonc", copy);
  const { status } = spawnSync(`npx --yes wrangler@4.161.0 deploy --config ${copy}`, { stdio: "inherit", shell: true });
  rmSync(copy, { force: true });
  process.exit(status ?? 1);
}
