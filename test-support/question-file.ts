// A question about the product as an agent writes it for the user (questions.json).
export const ASKED = {
  ...{ question: "Should a guest see the prices?", pick: "No, only members" },
  ...{ others: ["Yes, everyone"], why: "The whole page and its rules" },
  waits: ["C1"],
};
