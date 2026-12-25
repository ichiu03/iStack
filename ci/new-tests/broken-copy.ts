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

/** Breaks tried per test: past these, it is inconclusive. */
const PER_TEST = 25;

/** Tests of one file, tried together. */
export interface Group extends Asked {
  tests: TestRun[];
  /** Whether only the breaks on lines the PR wrote count. */
  own: boolean;
}

/** What a test made of a break. */
type How = "noticed" | "crashed" | "passed";
/** The same of each break it was tried on, by the break's id; null for one that changed nothing it saw. */
type Met = Map<number, How | null>;
/** The breaks a test reaches, by whether they are in code or a constant. */
interface Reached {
  code: number[];
  constants: number[];
}
/** A round's part of the time, and how many breaks were tried in it: always one, so each round gets on. */
interface Share {
  until: number;
  tried: number;
}

export class BrokenCopy {
  readonly dir: string;
  readonly #switch: string;
  readonly #reached: string;
  readonly #used: string;
  /** Every break by its id, the ones on lines the PR wrote first in `#order`. */
  readonly #breaks = new Map<number, Break>();
  readonly #changed = new Set<number>();
  readonly #clock: Clock;
  /** What each test met so far, by its file and name, and what it reaches. */
  readonly #met = new Map<string, Met>();
  readonly #reaching = new Map<Met, Reached>();
  /** The breaks to turn on for a file's tests together, as their shared run reached them. */
  readonly #shared = new Map<string, number[]>();

  constructor(copies: Copies, clock: Clock) {
    this.#clock = clock;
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
  async #reaches(group: Group): Promise<Reached | null> {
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

  /** What this test met so far. */
  #metBy({ file }: Group, { name }: TestRun): Met {
    const key = JSON.stringify([file, name]);
    const met = this.#met.get(key) ?? new Map();
    this.#met.set(key, met);
    return met;
  }

  #isSpent = ({ until, tried }: Share) => this.#clock.over || (tried > 0 && Date.now() > until);

  /** The breaks these tests reach together, first those in code. */
  async #reachTogether(group: Group): Promise<number[]> {
    const key = JSON.stringify([group.file, group.own]);
    const known = this.#shared.get(key);
    if (known) return known;
    const { code = [], constants = [] } = (await this.#reaches(group)) ?? {};
    const ids = [code, constants].flatMap((some) => some.slice(0, PER_TEST));
    this.#shared.set(key, ids);
    return ids;
  }

  /** Turns breaks on for all the tests at once, since most are noticed by one of the first few. Asked
   * again it goes on from where it was; true once it has tried them all. */
  async #sweep(group: Group, share: Share): Promise<boolean> {
    for (const id of await this.#reachTogether(group)) {
      const left = group.tests.filter((test) => {
        const met = this.#metBy(group, test);
        return !met.has(id) && this.#noticedIn(met) === undefined;
      });
      if (left.length === 0) continue;
      if (this.#isSpent(share)) return false;
      share.tried++;
      const how = await this.#meet(id, { ...group, tests: left });
      for (const test of left) this.#metBy(group, test).set(id, how?.get(test.name) ?? null);
    }
    return true;
  }

  #noticedIn = (met: Met) => [...met].find(([, how]) => how === "noticed")?.[0];

  /** What a test met of these breaks, once it was asked about `asked` of them. */
  #soFar(ids: number[], met: Met, asked: number, stopped: Tries["stopped"]): Tries {
    const hows = ids.slice(0, asked).flatMap((id) => met.get(id) ?? []);
    const crashed = hows.filter((how) => how === "crashed").length;
    const noticed = ids.find((id) => met.get(id) === "noticed");
    return {
      ...{ reached: ids.length, tried: hows.length, crashed, stopped },
      noticed: noticed === undefined ? null : this.#say(noticed),
    };
  }

  /** Tries breaks until a check in the test notices one, or its tries or the time are used up. */
  async #tryAll(ids: number[], one: Group, met: Met, share: Share): Promise<Tries> {
    for (const [asked, id] of ids.entries()) {
      const now = this.#soFar(ids, met, asked, null);
      if (now.noticed) return now;
      if (now.tried === PER_TEST) return { ...now, stopped: "tries" };
      if (met.has(id)) continue;
      if (this.#isSpent(share)) return { ...now, stopped: "time" };
      share.tried++;
      const how = await this.#meet(id, one);
      met.set(id, how?.get(one.tests[0].name) ?? null);
    }
    return this.#soFar(ids, met, ids.length, null);
  }

  /** What a test alone makes of the code it reaches broken; null if it can't run here. */
  async #tryOne(one: Group, met: Met, share: Share): Promise<Tries | null> {
    const reached = this.#reaching.get(met) ?? (await this.#reaches(one));
    if (!reached) return null;
    this.#reaching.set(met, reached);
    const code = await this.#tryAll(reached.code, one, met, share);
    if (code.noticed) return code;
    // A module's constants are all reached when it loads, so one that goes unnoticed says nothing.
    const { noticed, stopped } = await this.#tryAll(reached.constants, one, met, share);
    return { ...code, noticed, stopped: stopped === "time" && !noticed ? stopped : code.stopped };
  }

  /** The same; what a run said that the check's time cut off counts for nothing. */
  async #tryInTime(one: Group, met: Met, share: Share, isSwept: boolean): Promise<Tries | null> {
    const found = this.#noticedIn(met);
    const known = this.#soFar([...met.keys()], met, met.size, found === undefined ? "time" : null);
    if (found !== undefined || !isSwept || this.#clock.over) return known;
    const tries = await this.#tryOne(one, met, share);
    return tries?.noticed || !this.#clock.over ? tries : { ...known, ...tries, stopped: "time" };
  }

  /** What each of these tests, by its name, makes of the code it reaches broken, in their share of the
   * time there is for the `testsLeft`, them among those. Asked again of one whose share ran out, it goes
   * on from there. */
  async try(group: Group, testsLeft: number): Promise<Map<string, Tries | null>> {
    const until = Date.now() + (this.#clock.left * group.tests.length) / testsLeft;
    const isSwept = group.tests.length < 2 || (await this.#sweep(group, { until, tried: 0 }));
    const found = new Map<string, Tries | null>();
    for (const test of group.tests) {
      const one = { ...group, tests: [test] };
      const met = this.#metBy(group, test);
      found.set(test.name, await this.#tryInTime(one, met, { until, tried: 0 }, isSwept));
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
