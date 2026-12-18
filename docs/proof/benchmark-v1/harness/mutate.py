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
  'fix-reachable': (B+'attempt.ts', '`${golden.baseCommit}:refs/heads/${BRANCH}`);',
            '`${golden.baseCommit}:refs/heads/${BRANCH}`, `${golden.fixCommit}:refs/heads/x`); return;',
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
}
names = sys.argv[1:] or list(MUTANTS)
for name in names:
    path, old, new, test = MUTANTS[name]
    full = ROOT + path
    backup = full + '.bak'
    shutil.copy(full, backup)
    try:
        src = open(full).read()
        assert old in src, (name, old)
        open(full, 'w').write(src.replace(old, new, 1))
        r = subprocess.run(['npx', 'vitest', 'run', 'engine/test/bench-harness.test.ts', '-t', test],
                           cwd=ROOT, capture_output=True, text=True, timeout=600)
        out = r.stdout + r.stderr
        summary = [l.strip() for l in out.splitlines() if 'Tests ' in l or l.strip().startswith('×')][:4]
        print(f'{name}: exit {r.returncode} ' + ' | '.join(summary), flush=True)
    finally:
        shutil.move(backup, full)
