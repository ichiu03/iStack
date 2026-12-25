// A ticket as Alfred writes one, for his tests and for the window's.
/** A ticket body that passes the script's checks, with what the test changes in it. */
export function ticketBody(over: Partial<Record<string, string>> = {}): string {
  const sections = {
    ...{ Type: "docs", Goal: "The README says how to start.", Why: "New users get stuck." },
    ...{ "Done criteria": "- [ ] README has a Start section. Check: `grep Start README.md`" },
    ...{ "Files likely touched": "`README.md`", Risk: "low", Complexity: "low", Size: "S" },
    ...over,
  };
  return Object.entries(sections)
    .map(([name, text]) => `### ${name}\n${text}`)
    .join("\n\n");
}
