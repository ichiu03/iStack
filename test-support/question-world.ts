// The piece world (piece-world.ts), with an agent that asks the user about the product (questions.ts): the
// shell that asks, and what the user says to it.
import type { QuestionAnswer, QuestionView } from "../engine/src/api.ts";
import { offerNow, turnOff, turnOn } from "../engine/src/conductor/autopilot.ts";
import { answerQuestion } from "../engine/src/conductor/questions.ts";
import { KEY } from "./cant-do-world.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { type PieceWorld, pieceWorld, ranWorld } from "./piece-world.ts";
import { TICKET_BODY } from "./pr-fake.ts";

export const ASKED = {
  ...{ question: "Should a guest see the prices?", pick: "No, only members" },
  ...{ others: ["Yes, everyone"], why: "The whole page and its rules" },
  waits: ["C1"],
};
/** The piece world, its ticket with two done criteria, C1 and C2. */
export const askingWorld = (...turns: string[]) => pieceWorld(turns, { body: TICKET_BODY });
export const askedWorld = (...turns: string[]) => ranWorld(turns, { body: TICKET_BODY });

/** Shell that asks, in the file as a run leaves it. */
export const asks = (...all: object[]) =>
  `cat > "$box/questions.tmp" <<'ASKS'\n${JSON.stringify(all)}\nASKS\nmv "$box/questions.tmp" "$box/questions.json"\n`;
/** Shell that waits until what iStack told it of its questions holds `words`, and keeps a copy as `name`. */
export const hears = (words: string, name = "heard") =>
  `box_of="$box"; told="\${box_of%.out}.playbooks/answers.md"
until grep -qF '${words}' "$told" 2>/dev/null; do sleep 0.02; done
cp "$told" "$here/${name}"
`;
/** Shell that waits until the test makes the file `name`. */
export const until = (name: string) =>
  `echo > "$here/at-${name}"; while [ ! -e "$here/${name}" ]; do sleep 0.02; done\n`;

export const questionsOf = async (w: PieceWorld): Promise<QuestionView[]> =>
  (await w.shown()).questions ?? [];

/** The user's answer to the ticket's question `place` of `attempt`. */
export const answer = (w: PieceWorld, said: QuestionAnswer, attempt = 1, place = 0) =>
  w.read((s) => answerQuestion(s, KEY, { attempt, place }, said, w.clock.now));

export const autopilotOn = (w: PieceWorld) =>
  w.read((s) => {
    const offer = offerNow(s, FAKE_REPO);
    if (!offer) throw new Error("nothing to cover");
    turnOn(s, FAKE_REPO, { version: offer.version, bed: false }, w.clock.now);
  });
export const autopilotOff = (w: PieceWorld) =>
  w.read((s) => turnOff(s, FAKE_REPO, "user", w.clock.now));
