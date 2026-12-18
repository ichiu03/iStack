#!/usr/bin/env python3
# Breaks one piece of the harness at a time, runs the test that should catch it, restores the file.
import subprocess, sys, shutil
import os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..')) + '/'
B = 'engine/src/bench/'
MUTANTS = {
  'decoy': (B+'harness.ts', '    await mkdir(o.runDir, { recursive: true, mode: 0o700 });',
            '    await mkdir(o.runDir, { recursive: true, mode: 0o700 });\n    await writeFile(join(o.runDir, "..", "..", "ledger.jsonl"), "x");',
            'leaves the real'),
  'fix-reachable': (B+'attempt.ts', '    `${golden.baseCommit}:refs/heads/${BRANCH}`,\n  );',
            '    `${golden.baseCommit}:refs/heads/${BRANCH}`,\n    `${golden.fixCommit}:refs/heads/x`,\n  );\n  await g("reset", "--quiet", "--hard", BRANCH);\n  return;',
            'unreachable'),
  'push': (B+'attempt.ts', 'GIT_CONFIG_COUNT: "3",', 'GIT_CONFIG_COUNT: "2",', 'denies git push'),
  'gh': (B+'attempt.ts', 'await writeFile(join(tmp, "bin", "gh"), NO_GH, { mode: 0o755 });', '', 'denies git push'),
  'clean-config': (B+'attempt.ts', 'CLAUDE_CONFIG_DIR: paths.config,', '', 'clean Claude config'),
  'run-cap': (B+'harness.ts', 'if (this.spent + this.reserved + usd > this.o.capUsd) return false;', '', 'run cap'),
  'leak': (B+'grading.ts', 'if (hit) return hit[0];', 'if (hit) return null;', 'planted leak'),
  'caps': (B+'attempt.ts', '    if (minutes > caps.minutes) this.stop', '    if (minutes < 0) this.stop', 'time or dollar'),
  'hidden-after': (B+'attempt.ts', '  await mkdir(outbox(paths.log), { recursive: true, mode: 0o700 });',
            '  await mkdir(outbox(paths.log), { recursive: true, mode: 0o700 });\n  (await import("node:child_process")).execFileSync("git", ["apply", join(input.golden.dir, "hidden-tests.patch")], { cwd: paths.clone });',
            'own clone of the base'),
  # Added after PR #81's review.
  'M1-live-files': (B+'run-command.ts', 'const known = ["conductor.db", "ledger.jsonl", "settings", "mirrors", "runs", "work"];',
            'const known: string[] = [];', "live engine's files"),
  'other-temp': (B+'harness.ts', '        ...others,\n', '', "live engine's files"),
  'M2-no-sandbox': (B+'grading.ts', 'sandbox.wrap(command, phase, places)', 'command', 'hostile commit'),
  'M2-homes': (B+'grading.ts', 'homes: homesOf(input.env)', 'homes: []', 'hostile commit'),
  'M3-fix-reachable': (B+'attempt.ts', 'if (fix) throw new Error(', 'if (!fix && fix) throw new Error(', 'fix the clone would hold'),
  'error-line': (B+'harness.ts', '      await appendLine(this.file.results, line);\n      const paths', '      const paths', 'fix the clone would hold'),
  'sweep': (B+'attempt.ts', 'const found = await sweep(dirs, this.tree);', 'const found = 0;', 'left running'),
  'abort': (B+'attempt.ts', 'this.input.signal?.addEventListener("abort", abort, { once: true });', '', 'run is stopped'),
  'secret-scan': (B+'grading.ts', 'const secret = commits > 0 ? await scanObjects(mirror, range, input.env) : null;',
            'const secret = null;', 'hold a secret'),
  'outside-home': (B+'run-command.ts', '  await insideHome(home, { root, repo, golden: goldenDir });\n', '', 'outside the home folder'),
  'leak-edit': (B+'grading.ts', '{ Bash: "command", WebFetch: "url", WebSearch: "query" }',
            '{ Bash: "command", WebFetch: "url", WebSearch: "query", Edit: "new_string", Write: "content" }', 'where a tool reaches out'),
  'proxy-any-host': (B+'grade-sandbox.ts', 'if (!target || target[1] !== REGISTRY || target[2] !== "443") {',
            'if (!target) {', 'only through its proxy'),
  'install-network': (B+'grade-sandbox.ts', '`(allow network-outbound (remote ip "localhost:${proxyPort}"))`',
            '"(allow network-outbound)"', 'install phase connect'),
  # Added after PR #81's re-check.
  'allow-default': (B+'grade-sandbox.ts', '"(deny default)",', '"(allow default)",', 'opening apps'),
  'install-scripts': (B+'grading.ts', '"--frozen-lockfile", "--ignore-scripts"]', '"--frozen-lockfile"]', 'grades each attempt'),
  'grade-sweep': (B+'grading.ts', '    await sweep([own]);\n', '', 'graded suite left running'),
  'grade-group': (B+'validate.ts', 'if (pid) process.kill(-pid, "SIGKILL");', 'if (pid) process.kill(pid, "SIGKILL");', 'stops grading when'),
  'grade-abort': (B+'grading.ts', 'return shell(checkout, boxedEnv, timeoutMs, signal).sh(', 'return shell(checkout, boxedEnv, timeoutMs).sh(', 'stops grading when'),
  'second-sigint': (B+'cli.ts', '  process.on("SIGINT", onSignal);', '  process.once("SIGINT", onSignal);', 'second Ctrl-C'),
}
names = sys.argv[1:] or list(MUTANTS)
for name in names:
    path, old, new, test = MUTANTS[name]
    full = ROOT + path
    backup = full + '.bak'
    shutil.copy(full, backup)
    try:
        src = open(full).read()
        if old not in src:
            print(f'{name}: ANCHOR MISSING', flush=True)
            continue
        open(full, 'w').write(src.replace(old, new, 1))
        r = subprocess.run(['npx', 'vitest', 'run', 'engine/test/bench-harness.test.ts', '-t', test],
                           cwd=ROOT, capture_output=True, text=True, timeout=600)
        out = r.stdout + r.stderr
        summary = [l.strip() for l in out.splitlines() if 'Tests ' in l or l.strip().startswith('×')][:4]
        print(f'{name}: exit {r.returncode} ' + ' | '.join(summary), flush=True)
    finally:
        shutil.move(backup, full)
        # A mutant that hangs a test leaves its fake claude running; its sleeps end on their own.
        subprocess.run(['pkill', '-9', '-f', ROOT + 'test-support/fake-bench-claude.ts'])
        subprocess.run(['pkill', '-9', '-f', 'bench-mark-[0-9a-f]{12}'])  # a graded suite's processes
