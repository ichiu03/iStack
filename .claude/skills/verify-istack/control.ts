// Sends one command to a run's window and waits for what came of it.
import { request } from "node:http";
import type { Action, Run } from "./run-files.ts";

export function tell({ socket }: Run, words: string[]): Promise<Action> {
  return new Promise((done, fail) => {
    const asked = request({ socketPath: socket, method: "POST" }, async (res) => {
      const parts: Buffer[] = [];
      for await (const part of res) parts.push(part as Buffer);
      done(JSON.parse(Buffer.concat(parts).toString("utf8")) as Action);
    });
    asked.on("error", fail);
    asked.end(JSON.stringify(words));
  });
}
