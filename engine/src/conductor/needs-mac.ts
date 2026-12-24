// How a ticket says, where it lists what it waits for, that it can only run on the Mac: "needs the Mac:
// Xcode". One pattern for both that read it: what it waits for (waits.ts), and where it runs (route.ts).

/** The words alone, whoever's Mac it is, as a pattern's source. */
export const NEEDS_MAC = String.raw`\bneeds (?:the|a|my|your|this) mac\b`;
