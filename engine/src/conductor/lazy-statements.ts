// The store is opened again for each look and each write, and has some 300 statements, of which one use
// needs a few. SQLite reading them all took most of each opening, several milliseconds, and an engine whose
// watches look often did little else. So a statement is read when it is first used. See
// docs/architecture.md, "Conductor".
import type { DatabaseSync, StatementSync } from "node:sqlite";

/** The statement that `prepare` gives, asked for once something of it is used. */
function onUse(prepare: () => StatementSync): StatementSync {
  let statement: StatementSync | undefined;
  return new Proxy({} as StatementSync, {
    get(_, name) {
      statement ??= prepare();
      const found = Reflect.get(statement, name);
      return typeof found === "function" ? found.bind(statement) : found;
    },
  });
}

/** Has this connection read each statement only when it is first used. */
export function readOnUse(db: DatabaseSync): void {
  const prepare = db.prepare.bind(db);
  db.prepare = (...what) => onUse(() => prepare(...what));
}
