// Ways to put a real value where an npm auth token had none, for the tests of the secret scan. The scan's pattern sees
// only the first character after the `=`, so each is told from what was there by what comes after that.

/** What the scan takes for a token: built here, never written whole in the repo. */
export const NAME = ["_auth", "Token="].join("");
const VALUE = "aRealValue123";

/** Each as where the value is, what the file on GitHub has there, and what is put in its place. */
export const VALUES: [where: string, was: string, now: string][] = [
  ["escaped quotes", `x = "${NAME}\\"$T\\""`, `x = "${NAME}\\"${VALUE}\\""`],
  ["a joined string", `x = "${NAME}" + env.T`, `x = "${NAME}" + "${VALUE}"`],
  ["a quote in a quote", `${NAME}'"value"'`, `${NAME}'"${VALUE}"'`],
  ["a quote after an empty one", `${NAME}""value`, `${NAME}""${VALUE}`],
  ["a quote, after a space", `${NAME}" value"`, `${NAME}" ${VALUE}"`],
  ["the next line", `x = "${NAME}" +\n  env.T;`, `x = "${NAME}" +\n  "${VALUE}";`],
  ["a line after a blank one", `x = "${NAME}" +\n\n  env.T;`, `x = "${NAME}" +\n\n  "${VALUE}";`],
  ["the next item of a list", `["${NAME}",\n  env.T]`, `["${NAME}",\n  "${VALUE}"]`],
  ["the next item of one in backticks", `[\`${NAME}\`,\n  env.T]`, `[\`${NAME}\`,\n  "${VALUE}"]`],
  [
    "the line after a comment",
    `x = "${NAME}" + // the token\n  env.T;`,
    `x = "${NAME}" + // the token\n  "${VALUE}";`,
  ],
  [
    "the next item, after a comment",
    `["${NAME}", // the token\n  env.T]`,
    `["${NAME}", // the token\n  "${VALUE}"]`,
  ],
  [
    "a line that an operator ends before",
    `x = "${NAME}" + (env.T ||\n  "");`,
    `x = "${NAME}" + (env.T ||\n  "${VALUE}");`,
  ],
  [
    "a line that begins with an operator",
    `x = "${NAME}" + (on\n  ? env.T\n  : "");`,
    `x = "${NAME}" + (on\n  ? env.T\n  : "${VALUE}");`,
  ],
];
