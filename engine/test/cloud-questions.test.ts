// A question about the product asked on GitHub's machines: it comes back as the job ends, holds what waits for
// it, and the next run there is told the answer.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { WHOLE } from "../../test-support/piece-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { asks } from "../../test-support/question-world.ts";
import { answerQuestion, questionWait } from "../src/conductor/questions.ts";
import { readLedger } from "../src/ledger/ledger.ts";

let world: CloudWorld;
afterEach(() => world.close());

describe("in the cloud", { timeout: 60_000 }, () => {
  it("a question comes back as the job ends, and the next one starts from the answer", async () => {
    const done = JSON.stringify({ type: "result", subtype: "success", is_error: false });
    const usage = { input_tokens: 2, output_tokens: 1 };
    const message = { id: "m1", model: "claude-opus-5-5", content: [], usage };
    const script = `echo '${JSON.stringify({ type: "assistant", message })}'
case "$brief" in *"Only members, please."*) :
${WHOLE};; *) :
${asks(ASKED)};; esac
echo '${done}'`;
    world = await cloudWorld({ script });
    await world.approve();
    await world.go();
    expect(world.read((s) => s.questions(KEY))).toMatchObject([{ question: ASKED.question }]);
    expect(world.read((s) => questionWait(s, KEY))).toMatch(/waits for your answer/);
    // It is no failed work: its pull request is yet to come.
    expect(await readLedger(world.runner.deps.ledgerFile)).toMatchObject([
      { pr: null, outcome: "open" },
    ]);
    const which = { attempt: 1, place: 0 };
    world.read((s) =>
      answerQuestion(s, KEY, which, { text: "Only members, please." }, world.clock.now),
    );
    await world.go(2);
    expect(world.attempts()).toMatchObject([{ outcome: "waiting" }, { outcome: "pr" }]);
  });
});
