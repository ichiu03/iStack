// Tries breaks, one at a time, in a copy of the PR's code, until each new test has failed on one of
// them or there are none left it reaches. See breaks.ts for what a break is.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Break, type Switch, WRONG_VALUE, withSwitches } from "./breaks.ts";
import { type Copies, readCopy } from "./copies.ts";
import { type Asked, runTests } from "./runs.ts";
import { type Tries, testIn } from "./verdicts.ts";

/** Breaks tried per test, and in all: past these, it is inconclusive. */
const PER_TEST = 25;
const MAX_MS = 15 * 60_000;

/** One test, asked for alone. */
export type OneTest = Asked & { name: string };

export class BrokenCopy {
  readonly dir: string;
  readonly #switch: string;
  readonly #reached: string;
  readonly #used: string;
  /** Every break by its id, the ones on lines the PR wrote first in `#order`. */
  readonly #breaks = new Map<number, Break>();
  readonly #changed = new Set<number>();
  readonly #until = Date.now() + MAX_MS;

  constructor(copies: Copies) {
    this.dir = copies.make("broken", "head");
    this.#switch = join(copies.scratch, "switch.json");
    this.#reached = join(copies.scratch, "reached");
    this.#used = join(copies.scratch, "used");
    this.#turn(0);
    for (const file of copies.sources()) {
      const source = readCopy(this.dir, file);
      const { code, breaks } = withSwitches(source, file, this.#breaks.size + 1, this.#switch);
      const changed = breaks.length > 0 ? copies.changedLines(file) : new Set<number>();
      for (const one of breaks) {
        this.#breaks.set(one.id, one);
        if (changed.has(one.line)) this.#changed.add(one.id);
      }
      writeFileSync(join(this.dir, file), code);
    }
  }

  /** Turns one break on, or none for 0, and forgets what the last run reached. */
  #turn(on: number): void {
    const { reached, used } = { reached: this.#reached, used: this.#used };
    rmSync(reached, { force: true });
    rmSync(used, { force: true });
    writeFileSync(this.#switch, JSON.stringify({ on, reached, used } satisfies Switch));
  }

  /** The breaks a test reaches: on lines the PR wrote first, then the last code it got to. Null
   * when it doesn't pass here with none on, so nothing it does here says anything. */
  async #reaches(one: OneTest): Promise<number[] | null> {
    this.#turn(0);
    if ((await this.#run(one))?.state !== "passed") return null;
    const text = existsSync(this.#reached) ? readFileSync(this.#reached, "utf8") : "";
    const ids = [...new Set(text.split("\n").filter(Boolean).map(Number))].reverse();
    return [
      ...ids.filter((id) => this.#changed.has(id)),
      ...ids.filter((id) => !this.#changed.has(id)),
    ];
  }

  /** Runs a test with one break on: what it made of it, or null when the break changed nothing. */
  async #meet(id: number, one: OneTest): Promise<"noticed" | "crashed" | "passed" | null> {
    this.#turn(id);
    const test = await this.#run(one);
    if (!existsSync(this.#used)) return null;
    if (!test) return "crashed";
    const { failures } = test;
    if (failures.some((one) => one.assertion)) return "noticed";
    return failures.length > 0 ? "crashed" : "passed";
  }

  /** Tries breaks until a check in the test notices one, or its tries or the time are used up. */
  async #tryAll(ids: number[], one: OneTest): Promise<Tries> {
    const met: string[] = [];
    const tries = (noticed: string | null, stopped: Tries["stopped"]): Tries => {
      const crashed = met.filter((how) => how === "crashed").length;
      return { noticed, reached: ids.length, tried: met.length, crashed, stopped };
    };
    for (const id of ids) {
      if (met.length === PER_TEST) return tries(null, "tries");
      if (Date.now() > this.#until) return tries(null, "time");
      const how = await this.#meet(id, one);
      if (how === "noticed") return tries(this.#say(id), null);
      if (how) met.push(how);
    }
    return tries(null, null);
  }

  /** What the test makes of the code it reaches broken; null if it can't run here. */
  async try(one: OneTest): Promise<Tries | null> {
    const ids = await this.#reaches(one);
    if (!ids) return null;
    const isConstant = (id: number) => this.#breaks.get(id)?.what === WRONG_VALUE;
    const code = await this.#tryAll(
      ids.filter((id) => !isConstant(id)),
      one,
    );
    if (code.noticed) return code;
    // A module's constants are all reached when it loads, so one that goes unnoticed says nothing.
    const { noticed } = await this.#tryAll(ids.filter(isConstant), one);
    return { ...code, noticed };
  }

  #run = async (one: OneTest) => testIn((await runTests(this.dir, [one]))[0], one.name);

  #say(id: number): string {
    const { file, line, what } = this.#breaks.get(id) as Break;
    return `${file}:${line}, ${what}`;
  }
}
