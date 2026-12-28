// Files nobody but the user may read, in a folder of the engine's own: a run's conversation, and what
// is kept of a run in the cloud.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, rename } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

/** Writes `file`, somewhere below `folder`, whole or not at all; each folder down to it is closed too. */
export async function writePrivate(folder: string, file: string, text: string | Buffer) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let at = folder;
  await chmod(at, 0o700);
  for (const name of relative(folder, dir).split(sep)) {
    at = join(at, name);
    await chmod(at, 0o700);
  }
  const partial = join(dir, `.${randomUUID()}`);
  const to = await open(partial, "wx", 0o600);
  try {
    await to.writeFile(text);
    await to.sync();
  } finally {
    await to.close();
  }
  await rename(partial, file);
}
