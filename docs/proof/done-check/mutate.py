#!/usr/bin/env python3
# Applies one mutation at a time to the done check's sources, runs the named test files, records
# which tests fail, and restores the file. Usage: mutate.py <repo> <out file>
import json, subprocess, sys, pathlib

repo = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
DC = "engine/src/review/done-check.ts"
MD = "engine/src/review/markdown.ts"
LK = "app/src/evidence-links.ts"
T_DC = "engine/test/done-check.test.ts"
T_MD = "engine/test/review-markdown.test.ts"
T_ESC = "engine/test/evidence-escaping.test.ts"
T_LK = "app/test/evidence-links.test.ts"

MUTANTS = [
    ("CI failure counted as success", DC, 'result === "success" ? "success" : "failure"', '"success"', [T_DC]),
    ("CI runs not matched by path or repo", DC.replace("done-check", "facts"), "!skipReason(run, repo) && ", "", [T_DC]),
    ("guard label-only failure not recognised", DC, 'status.state === "failure" && NEEDS_LABEL.test(summary)', "false", [T_DC]),
    ("every guard failure treated as label-only", DC, 'status.state === "failure" && NEEDS_LABEL.test(summary)', 'status.state === "failure"', [T_DC]),
    ("a row with no proof counts as proven", DC, 'if (proof.length === 0) {', 'if (proof.length === -1) {', [T_DC]),
    ("a missing row counts as proven", DC, "if (claim === null) {", "if (claim === undefined) {", [T_DC]),
    ("a named test needn't be at the head", DC, "const path = matches.length === 1 ? matches[0] : undefined;", "const path = matches[0] ?? name;", [T_DC]),
    ("a test's CI step needn't pass", DC, "const ok = passed(found.step.conclusion);", "const ok = true;", [T_DC]),
    ("a screenshot needn't be in e2e-results", DC, "const ok = shots.files.some(", "const ok = true || shots.files.some(", [T_DC]),
    ("inconclusive ignored", DC, "if (markedInconclusive(claim))", "if (false)", [T_DC]),
    ("inconclusive read only in some forms", MD, "/inconclusive/i.test(row)", "/(?:^[\\s*_|-]*|[.:|]\\s*|\\*\\*)inconclusive\\b/i.test(row)", [T_DC]),
    ("criterion numbers read anywhere in a row", MD, 'const lead = LEAD.exec(row)?.[1] ?? "";', "const lead = row;", [T_MD]),
    ("ranges not expanded", MD, "for (let n = Number(from) + 1; dash &&", "for (let n = Number(from) + 1; false &&", [T_MD]),
    ("fenced code read as proof", MD, "    else if (fence === null) kept.push(line);", "    kept.push(line);", [T_MD]),
    ("stale verdict accepted", DC, "if (verdict.reviewedHead !== head) {", "if (false) {", [T_DC]),
    ("non-ship verdict accepted", DC, 'return verdict.verdict === "ship" ? null', "return true ? null", [T_DC]),
    ("unparseable verdict accepted", DC, 'if (typeof verdict === "string") {\n    return `the review', 'if (false) {\n    return `the review', [T_DC]),
    ("unmet criterion ignored", DC, 'review?.status === "unmet"', "false", [T_DC]),
    ("proof comment not required", DC, 'if (comment.state === "missing") problems.push', "if (false) problems.push", [T_DC]),
    ("stale proof comment accepted", DC, "const current =\n    body.includes(", "const current =\n    true || body.includes(", [T_DC]),
    ("bot authorship of the proof comment not checked", DC, "one.user?.login === BOT && ", "", [T_DC]),
    ("PR with no ticket accepted", DC, "if (facts.closes.length === 0)", "if (false)", [T_DC]),
    ("order matching not flagged", DC, "rows.length > 0 && !byId", "rows.length > 0 && false", [T_DC]),
    ("no verdict counts as done", DC, "const reviewReason = verdict === null ? NO_VERDICT :", "const reviewReason = verdict === null ? null :", [T_DC]),
    ("gatesPass ignores the gates", DC, "gatesPass: gateReasons.length === 0,", "gatesPass: true,", [T_DC]),
    ("CI run for another commit accepted", DC.replace("done-check", "facts"), " && run.head_sha === head", "", [T_DC]),
    ("proof comment needn't name the CI run", DC, "(!run || body.includes(`[CI run ${run.id}]`))", "true", [T_DC]),
    ("test path matched by suffix, not segments", DC, "f.endsWith(`/${name}`)", "f.endsWith(name)", [T_DC]),
    ("head not checked as 40 hex", DC.replace("done-check", "facts"), "!/^[0-9a-f]{40}$/.test(head)", "!head", [T_DC]),
    ("unzipped artifact size not capped", DC.replace("done-check", "facts"), "(await unzippedBytes(dir, files)) > MAX_UNZIPPED_BYTES", "false", [T_DC]),
    ("evidence route answers a GET", "engine/src/server.ts", "[`POST ${ROUTES.evidence}`]: postEvidence,", "[`GET ${ROUTES.evidence}`]: postEvidence, [`POST ${ROUTES.evidence}`]: postEvidence,", ["engine/test/evidence-route.test.ts"]),
    ("evidence route takes any body", "engine/src/server.ts", "  const body = await readJson(req, res);\n  if (!body) return;\n  const { pr } = body;", "  const pr = Number(new URL(req.url ?? \"/\", \"http://x\").searchParams.get(\"pr\"));", ["engine/test/evidence-route.test.ts"]),
    ("plain() keeps control characters", DC, 'const clean = text.replace(banned, " ");', "const clean = text;", [T_ESC]),
    ("plain() doesn't cut length", DC, "return clean.length > max ?", "return false ?", [T_ESC]),
    ("guard link taken from target_url", DC, "link: runId ? link.run(Number(runId)) : null,", "link: status.target_url,", [T_ESC]),
    ("CRLF not normalised", MD, '.replace(/\\r\\n?/g, "\\n")', "", [T_MD]),
    ("HTML comments kept", MD, "const start = text.indexOf(\"<!--\", at);", "const start = -1;", [T_MD]),
    ("tables not read", MD, "return rows.length > 0 ? rows : listItems(lines);", "return listItems(lines);", [T_MD]),
    ("continuation lines dropped", MD, "else if (open && /^\\s+\\S/.test(line)) items.at(-1)?.push(line);", "", [T_MD]),
    ("rows always matched by order", MD, "const byId = rows.some(", "const byId = false && rows.some(", [T_MD, T_DC]),
    ("unbounded path regex (backtracking)", MD, 'const TEST_FILE = new RegExp(\n  String.raw`${PATH}(?:[\\w.-]{1,100}\\.(?:test|spec)\\.ts|test-[\\w-]{1,100}\\.sh)\\b`,\n  "g",\n);\nconst SCREENSHOT = new RegExp(String.raw`${PATH}[\\w.-]{1,100}\\.png\\b`, "gi");', 'const TEST_FILE = /(?:[\\w.-]+\\/)*(?:[\\w.-]+\\.(?:test|spec)\\.ts|test-[\\w-]+\\.sh)\\b/g;\nconst SCREENSHOT = /(?:[\\w.-]+\\/)*[\\w.-]+\\.png\\b/gi;', [T_MD]),
    ("link rule: no repo prefix check", LK, "if (!url.startsWith(site)) return false;", "", [T_LK]),
    ("link rule: no round-trip check", LK, "return URL.canParse(url) && new URL(url).href === url;", "return true;", [T_LK]),
    ("pageLinks keeps other repos' links", LK, "!!link && isRepoLink(link, page.repo)", "!!link", [T_LK]),
]

results = []
report_file = str(out) + ".vitest.json"
import os
only = os.environ.get("ONLY")
for name, file, old, new, tests in MUTANTS:
    if only and only not in name:
        continue
    path = repo / file
    original = path.read_text()
    if original.count(old) != 1:
        results.append({"mutant": name, "error": f"pattern found {original.count(old)} times"})
        continue
    path.write_text(original.replace(old, new))
    pathlib.Path(report_file).unlink(missing_ok=True)
    try:
        proc = subprocess.run(
            ["npx", "vitest", "run", "--reporter=json", f"--outputFile={report_file}", "--testTimeout=20000", *tests],
            cwd=repo, capture_output=True, text=True, timeout=900,
        )
        report = json.loads(pathlib.Path(report_file).read_text())
        failed = [t["fullName"] for f in report["testResults"] for t in f["assertionResults"] if t["status"] != "passed"]
        results.append({"mutant": name, "file": file, "failed": len(failed), "examples": failed[:3]})
    except Exception as error:  # a timeout counts as caught
        results.append({"mutant": name, "file": file, "failed": "timeout/error", "examples": [str(error)[:200]]})
    finally:
        path.write_text(original)
    print(json.dumps(results[-1]), flush=True)

out.write_text(json.dumps(results, indent=2))
caught = sum(1 for r in results if r.get("failed") not in (0, None))
print(f"{caught}/{len(results)} mutants caught")
