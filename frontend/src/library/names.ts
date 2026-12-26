export const slugify = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Tell subjects apart at a glance. Only decoration: the name is always beside it. */
export const SUBJECT_COLORS = [
  { name: "Azul", value: "#2563eb" },
  { name: "Verde", value: "#16a34a" },
  { name: "Naranja", value: "#ea7a0c" },
  { name: "Morado", value: "#9333ea" },
  { name: "Rojo", value: "#dc2626" },
  { name: "Turquesa", value: "#0d9488" },
  { name: "Rosa", value: "#db2777" },
  { name: "Café", value: "#92603a" },
];

export function colorOf(subject: { name: string; color?: number }): number {
  if (subject.color !== undefined && SUBJECT_COLORS[subject.color]) return subject.color;
  return [...subject.name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) % 9973, 7) % SUBJECT_COLORS.length;
}

/** The first colour its neighbours do not use. */
export function freeColor(siblings: { name: string; color?: number }[]): number {
  const used = siblings.map(colorOf);
  const free = SUBJECT_COLORS.findIndex((_, i) => !used.includes(i));
  return free < 0 ? siblings.length % SUBJECT_COLORS.length : free;
}

/** What a subject is probably reviewed as, from its name. Only a suggestion: the form shows it and it can be changed. */
export function guessTemplate(name: string): string {
  const slug = slugify(name);
  if (/ecuaciones-dif|(^|-)edo?s?(-|$)/.test(slug)) return "ed";
  if (/circuitos/.test(slug)) return "circuitos1";
  if (/(metodos|analisis)-numericos?/.test(slug)) return "metodos";
  if (/(^|-)dinamica(?!-de-(sistemas|fluidos))/.test(slug)) return "dinamica";
  return "generic";
}

/** The school term a date falls in, the way they are usually written. */
export const termOf = (date: Date) => `${date.getFullYear()}-${date.getMonth() < 6 ? 1 : 2}`;
