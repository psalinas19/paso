// The pictures pages are written on (pages of an imported PDF), decoded and
// kept while they are being looked at. A decoded page takes some 12 MB, so only
// the last few stay: the iPad closes an app that keeps them all.
import { db } from "../db";

const KEEP = 8;
const ready = new Map<string, ImageBitmap>();
const coming = new Map<string, Promise<ImageBitmap | null>>();

/** The picture if it is at hand; if not, it is fetched and `then` is called when it can be drawn. */
export function pictureOf(id: string, then: () => void): ImageBitmap | null {
  const found = ready.get(id);
  if (found) {
    ready.delete(id);
    ready.set(id, found); // most recently used goes last
    return found;
  }
  if (!coming.has(id)) void loadPicture(id).then((picture) => picture && then());
  else void coming.get(id)!.then((picture) => picture && then());
  return null;
}

export function loadPicture(id: string): Promise<ImageBitmap | null> {
  const found = ready.get(id);
  if (found) return Promise.resolve(found);
  const loading = coming.get(id) ?? db.assets.get(id).then(async (asset) => {
    if (!asset) return null; // not on this device yet
    const picture = await createImageBitmap(new Blob([asset.data], { type: asset.type }));
    ready.set(id, picture);
    // Left to the garbage collector rather than closed: another drawing may still hold it.
    for (const old of ready.keys()) if (ready.size > KEEP) ready.delete(old);
    return picture;
  }).catch(() => null).finally(() => coming.delete(id));
  coming.set(id, loading);
  return loading;
}
