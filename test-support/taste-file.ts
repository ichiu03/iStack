// The question of taste the pretend agents leave, as a careless one writes it: with markup, a path and a
// login that the user is never to see.

export const TASTE_FILE = JSON.stringify([
  {
    question: "Which color should the **Save** button have, as @octocat asked in `src/ui/save.ts`?",
    pick: "Blue",
    others: ["Green", "<b>Red</b>"],
  },
]);
/** The same as the user reads it. */
export const TASTE = {
  question: "Which color should the Save button have, as someone on GitHub asked in save.ts?",
  options: ["Blue", "Green", "Red"],
};
