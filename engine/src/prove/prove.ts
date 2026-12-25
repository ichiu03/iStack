// Proves something of a repo's web app in one command (proof.ts), and is what a repo gets that has no
// prove.ts of its own. README.md says how to use it.
//
//   node prove.ts [--dir <the app's folder>] <name> [--at <commit>] <steps file>
//   node prove.ts [--dir <the app's folder>] <name> [--at <commit>] --run <program> [words]
import { resolve } from "node:path";
import { prove } from "./proof.ts";
import { openWeb } from "./web.ts";

const words = process.argv.slice(2);
const [, dir = "."] = words[0] === "--dir" ? words.splice(0, 2) : [];
const root = resolve(dir);
await prove(
  {
    root,
    // This tool isn't one of the app's files, so an old version needs nothing brought.
    onOld: (files) => [import.meta.filename, "--dir", files],
    open: (_, evidence) => openWeb(root, evidence),
  },
  words,
);
