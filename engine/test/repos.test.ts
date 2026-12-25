// Which repos iStack works on (engine/src/repos.ts): its own, and those the user's settings turn on.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { OddSettings, readRepos, reposOf, reposOn, sameRepo } from "../src/repos.ts";
import { readVoice, writeVoice } from "../src/settings.ts";

const OWN = "octo/demo";
let settings: string;
beforeEach(async () => {
  settings = join(await tempDir(), "settings");
});
const read = async (...lines: string[]) => {
  await writeFile(settings, `${["voice=on", ...lines, "look=arcade"].join("\n")}\n`);
  return readRepos(settings, OWN);
};

describe("the repos iStack works on", () => {
  it("are its own alone, with no line for another and with no settings at all", async () => {
    expect(await readRepos(settings, OWN)).toEqual({ own: OWN, others: [] });
    expect(reposOn(await read())).toEqual([OWN]);
  });

  it("are also each the settings turn on, its own first, one that is off still being named", async () => {
    const repos = await read("repo.octo/second=on", "repo.acme/The_third.app=off");
    expect(reposOn(repos)).toEqual([OWN, "octo/second"]);
    expect(repos.others).toEqual([
      { repo: "octo/second", on: true },
      { repo: "acme/The_third.app", on: false },
    ]);
  });

  it("go by the last line of a repo, whatever its case, and take none for iStack's own", async () => {
    const repos = await read("repo.octo/second=on", "repo.Octo/Second=off", "repo.OCTO/demo=off");
    expect(repos).toEqual({ own: OWN, others: [{ repo: "Octo/Second", on: false }] });
    expect(reposOn(repos)).toEqual([OWN]);
    expect(sameRepo("Octo/Second", "octo/second")).toBe(true);
  });

  it.each([
    ["repo.second=on", "names no GitHub repo"],
    ["repo.octo/second/more=on", "names no GitHub repo"],
    ["repo.octo/..=on", "names no GitHub repo"],
    ["repo.octo/second.git=on", "names no GitHub repo"],
    ["repo.octo/a b=on", "names no GitHub repo"],
    ["repo.-octo/second=on", "names no GitHub repo"],
    ["repo.https://github.com/octo/second=on", "names no GitHub repo"],
    ["repo.octo/second=yes", "turns its repo neither on nor off"],
    ["repo.octo/second", "turns its repo neither on nor off"],
    ["Repo.octo/second=on", "names no GitHub repo"],
    [" repo.octo/second=on", "names no GitHub repo"],
    ["repo:octo/second=on", "names no GitHub repo"],
    ["repos.octo/second=on", "names no GitHub repo"],
    ["repo .octo/second=on", "names no GitHub repo"],
    ["\ufeffrepo.octo/second=on", "names no GitHub repo"],
  ])(
    "are refused whole for the odd line %j, saying which, why, what one looks like, and no name",
    async (line, why) => {
      const asked = read("repo.octo/third=on", line);
      await expect(asked).rejects.toThrow(`line 3 of the settings file ${why}`);
      await expect(asked).rejects.toThrow("reads repo.<owner>/<name>=on, or =off");
      await expect(asked).rejects.not.toThrow(/octo|second/);
    },
  );

  it("are refused too when the settings can't be read at all, as for an odd line", async () => {
    await mkdir(settings);
    const asked = readRepos(settings, OWN);
    await expect(asked).rejects.toThrow(
      new OddSettings("the settings file can't be read (EISDIR)"),
    );
    await expect(asked).rejects.toBeInstanceOf(OddSettings);
  });

  it("take nothing from a line behind a #", async () => {
    expect((await read("# repo.octo/second=on")).others).toEqual([]);
  });

  it("go with iStack's own as the registry names it, and stay as other settings are written", async () => {
    const registry = join(await tempDir(), "agents.yaml");
    await writeFile(registry, `repo: ${OWN}\n`);
    await read("repo.octo/second=on");
    await writeVoice(settings, "off");
    expect(await readVoice(settings)).toBe("off");
    expect(reposOn(await reposOf(settings, registry))).toEqual([OWN, "octo/second"]);
  });
});
