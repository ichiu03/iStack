// Tries breaks, one at a time, in a copy of the PR's code, until each new test has failed on one of
// them or there are none left it reaches. See breaks.ts for what a break is.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Break, type Switch, WRONG_VALUE, withSwitches } from "./breaks.ts";
import type { Clock } from "./clock.ts";
import { type Copies, readCopy } from "./copies.ts";
import type { TestRun } from "./results.ts";
import { type Asked, runTests } from "./runs.ts";
import type { Tries } from "./verdicts.ts";

/** Breaks tried per test, and in all: past these, it is inconclusive. */
const PER_TEST = 25;
const MAX_MS = 15 * 60_000;

/** Tests of one file, tried together. */
export interface Group extends Asked {
  tests: TestRun[];
  /** Whether only the breaks on lines the PR wrote count. */
  own: boolean;
}

/** What a test made of a break. */
type How = "noticed" | "crashed" | "passed";
type Met = Map<number, How>;

export class BrokenCopy {
  readonly dir: string;
  readonly #switch: string;
  readonly #reached: string;
  readonly #used: string;
  /** Every break by its id, the ones on lines the PR wrote first in `#order`. */
  readonly #breaks = new Map<number, Break>();
  readonly #changed = new Set<number>();
  readonly #clock: Clock;
  readonly #until: number;

  constructor(copies: Copies, clock: Clock) {
    this.#clock = clock;
    this.#until = Date.now() + clock.within(MAX_MS);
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

  /** The breaks these tests reach that count, by whether they are in code or a constant: on lines the
   * PR wrote first, then the last code they got to. Null when none passes here with no break on, so
   * nothing they do here says anything. */
  async #reaches(group: Group): Promise<{ code: number[]; constants: number[] } | null> {
    this.#turn(0);
    const passed = (await this.#run(group)).some((test) => test.state === "passed");
    if (!passed) return null;
    const text = existsSync(this.#reached) ? readFileSync(this.#reached, "utf8") : "";
    const ids = [...new Set(text.split("\n").filter(Boolean).map(Number))].reverse();
    const own = ids.filter((id) => this.#changed.has(id));
    const all = group.own ? own : [...own, ...ids.filter((id) => !this.#changed.has(id))];
    const isConstant = (id: number) => this.#breaks.get(id)?.what === WRONG_VALUE;
    return { code: all.filter((id) => !isConstant(id)), constants: all.filter(isConstant) };
  }

  /** Runs tests with one break on: what each made of it, or null when the break changed nothing. */
  async #meet(id: number, group: Group): Promise<Map<string, How> | null> {
    this.#turn(id);
    const ran = await this.#run(group);
    if (!existsSync(this.#used)) return null;
    return new Map(group.tests.map(({ name }) => [name, howOf(ran, name)]));
  }

  #run = async (group: Group) =>
    (await runTests({ dir: this.dir, clock: this.#clock }, [group]))[0]?.tests ?? [];

  /** Turns breaks on for all the tests at once, since most are noticed by one of the first few. What
   * each met, by its name. */
  async #sweep(group: Group, until: number): Promise<Map<string, Met>> {
    const met = new Map(group.tests.map(({ name }): [string, Met] => [name, new Map()]));
    const reached = await this.#reaches(group);
    const ids = [reached?.code, reached?.constants].flatMap(
      (some) => some?.slice(0, PER_TEST) ?? [],
    );
    let left = group.tests;
    for (const id of ids) {
      if (left.length === 0 || Date.now() > until) break;
      const how = await this.#meet(id, { ...group, tests: left });
      for (const [name, one] of how ?? []) met.get(name)?.set(id, one);
      left = left.filter(({ name }) => how?.get(name) !== "noticed");
    }
    return met;
  }

  /** Tries breaks until a check in the test notices one, or its tries or the time are used up. */
  async #tryAll(ids: number[], one: Group, known: Met, until: number): Promise<Tries> {
    const met: How[] = [];
    const tries = (noticed: string | null, stopped: Tries["stopped"]): Tries => {
      const crashed = met.filter((how) => how === "crashed").length;
      return { noticed, reached: ids.length, tried: met.length, crashed, stopped };
    };
    for (const id of ids) {
      if (met.length === PER_TEST) return tries(null, "tries");
      if (Date.now() > until) return tries(null, "time");
      const [{ name }] = one.tests;
      const how = known.get(id) ?? (await this.#meet(id, one))?.get(name);
      if (how === "noticed") return tries(this.#say(id), null);
      if (how) met.push(how);
    }
    return tries(null, null);
  }

  /** The same, told apart when this check's own time ran out amid it. */
  async #tryInTime(one: Group, known: Met, until: number): Promise<Tries | null> {
    const tries = await this.#tryOne(one, known, until);
    if (tries?.noticed || !this.#clock.over) return tries;
    return {
      ...{ reached: 0, tried: 0, crashed: 0 },
      ...tries,
      noticed: null,
      stopped: "deadline",
    };
  }

  /** What a test alone makes of the code it reaches broken; null if it can't run here. */
  async #tryOne(one: Group, known: Met, until: number): Promise<Tries | null> {
    const seen = [...known.values()];
    const crashed = seen.filter((how) => how === "crashed").length;
    if (Date.now() > until)
      return { noticed: null, reached: 0, tried: seen.length, crashed, stopped: "time" };
    const reached = await this.#reaches(one);
    if (!reached) return null;
    const code = await this.#tryAll(reached.code, one, known, until);
    if (code.noticed) return code;
    // A module's constants are all reached when it loads, so one that goes unnoticed says nothing.
    const { noticed } = await this.#tryAll(reached.constants, one, known, until);
    return { ...code, noticed };
  }

  /** What each of these tests, by its name, makes of the code it reaches broken, in the share of the
   * time that `groupsLeft`, this one among them, leave it. */
  async try(group: Group, groupsLeft: number): Promise<Map<string, Tries | null>> {
    const until = Date.now() + (this.#until - Date.now()) / groupsLeft;
    const met = group.tests.length > 1 ? await this.#sweep(group, until) : new Map<string, Met>();
    const found = new Map<string, Tries | null>();
    for (const test of group.tests) {
      const known = met.get(test.name) ?? new Map();
      const [noticed] = [...known].find(([, how]) => how === "noticed") ?? [];
      const sure = { reached: known.size, tried: known.size, crashed: 0, stopped: null };
      found.set(
        test.name,
        noticed === undefined
          ? await this.#tryInTime({ ...group, tests: [test] }, known, until)
          : { ...sure, noticed: this.#say(noticed) },
      );
    }
    return found;
  }

  #say(id: number): string {
    const { file, line, what } = this.#breaks.get(id) as Break;
    return `${file}:${line}, ${what}`;
  }
}

function howOf(ran: TestRun[], name: string): How {
  const test = ran.find((one) => one.name === name);
  if (test?.failures.some((one) => one.assertion)) return "noticed";
  return test?.failures.length === 0 ? "passed" : "crashed";
}
