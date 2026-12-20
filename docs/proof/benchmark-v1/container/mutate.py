# Breaks one thing at a time and runs the test that should notice it (PR #93): CAUGHT or MISSED.
# From a clean main checkout (it restores engine/ and bench/ with git after each) on Linux with Docker,
# bubblewrap allowed as in .github/workflows/bench-container.yml, and something serving 127.0.0.1:43117:
#   python3 docs/proof/benchmark-v1/container/mutate.py [check]     `check` only applies the edits
import re, subprocess, sys
B='engine/src/bench/'; R='engine/test/bench-reasons.test.ts'; L='engine/test/bench-launcher.test.ts'; C='engine/test/bench-container.test.ts'
RUN='bench/container/run.sh'
M=[
('7 run allowed outside the container','host',[(B+'cli.ts','  await requireContainer();\n','')],R,'refuses to run outside'),
('2 no preinstall','host',[(B+'attempt.ts','const packages = await packagesFor(paths.clone, tmp, env, input.signal);','const packages = "none"; void packagesFor;')],R,'^packages'),
('6 grading output not kept','host',[(B+'grading.ts','await appendFile(ran.paths.grading, logged(command, ended), { mode: 0o600 });','')],R,'keeps what each attempt'),
('4 git apply reads the checkout config','box',[(B+'grading.ts','{ ...hardened(env), GIT_DIR: "/dev/null" }','{ ...env }')],R,'runs no filter'),
('6 skipped retry not recorded','host',[(B+'harness.ts','    await appendLine(this.file.results, line);\n    await this.export((exporter) => exporter.records());\n    return false;','    void line;\n    return false;')],R,"a retry that doesn't start"),
('6 gaps never reported','host',[(B+'gaps.ts','const about = latest(lines)','const about = latest([])')],R,"inconclusive"),
('1 attempts not exported','host',[(B+'export.ts','    await this.#next(async () => {','    if (kept) return;\n    await this.#next(async () => {')],R,'the records a container'),
('3 placeholders kept','host',[(B+'container.ts','if (found?.isFile() && found.size === 0) await rm(path, { force: true });','void found; void rm;')],'engine/test/bench-placeholders.test.ts','.'),
('3 attempt files dropped too','host',[(B+'container.ts','found?.isFile() && found.size === 0','found?.isFile()')],'engine/test/bench-placeholders.test.ts','.'),
('1 token on the command line','host',[(RUN,'pass=(--env CLAUDE_CODE_OAUTH_TOKEN)','pass=(--env "CLAUDE_CODE_OAUTH_TOKEN=$CLAUDE_CODE_OAUTH_TOKEN")')],L,'.'),
('1 repo writable (launcher)','host',[(RUN,'iStack,readonly"','iStack"')],L,'.'),
('1 worktree accepted','host',[(RUN,'[ -d "$repo/.git" ] ||','[ -e "$repo/.git" ] ||')],L,'.'),
('1 host network, docker socket, writable repo, all capabilities','box',[(RUN,'iStack,readonly"','iStack"'),(RUN,'--cap-drop ALL','--cap-add ALL --user 0 --network host --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock'),],C,'^the container'),
('3 git placeholders denied','box',[(B+'attempt.ts','LINUX ? linuxSandbox(denied, paths.clone) : denied','denied; void linuxSandbox')],C,'the real Claude Code'),
('3 long TMPDIR','box',[(B+'attempt.ts','    ...(LINUX ? { TMPDIR: claudeTemp(attempt.session) } : {}),\n','')],C,'the real Claude Code'),
('3 agents unsandboxed','box',[('engine/src/conductor/claude-worker.ts','enabled: true,\n      failIfUnavailable: true,','enabled: false,\n      failIfUnavailable: false,')],C,'the real Claude Code'),
('4 grading shares processes and network','box',[(B+'grade-sandbox.ts','"--unshare-all", "--unshare-user", "--disable-userns"','"--unshare-user"')],C,'graded code'),
('4 grading sees the home folder','box',[(B+'grade-sandbox.ts','    ...["--bind", dir, dir],','    ...["--bind", homes[0] as string, homes[0] as string],')],C,'graded code'),
('5 golden: no packages','box',[(B+'attempt.ts','const packages = await packagesFor(paths.clone, tmp, env, input.signal);','const packages = "none"; void packagesFor;')],'engine/test/bench-container-golden.test.ts','.'),
('5 golden: hidden tests not applied','box',[(B+'grading.ts','await must("applying hidden-tests.patch", ["git", "apply", patch])','await must("applying hidden-tests.patch", ["git", "--version", patch])')],'engine/test/bench-container-golden.test.ts','.'),
]
bad=0
for name,where,subs,test,pat in M:
    for p,a,b in subs:
        s=open(p).read()
        if s.count(a)!=1: print(f'SETUP {name}: {p} has {s.count(a)} matches'); bad=1
        open(p,'w').write(s.replace(a,b))
    v=['node_modules/.bin/vitest','run','--reporter','verbose',test,'-t',pat]
    if where=='box':
        import shlex
        v=[RUN,'exec','env','BENCH_HOST_PORT=43117','bash','-c','cp -r iStack tree && cd tree && '+shlex.join(v)]
    if len(sys.argv)<2:
        r=subprocess.run(v,capture_output=True,text=True)
        out=re.sub(r'\x1b\[[0-9;]*m','',r.stdout+r.stderr)
        n=([None]+list(re.finditer(r'Tests  .*',out)))[-1]
        caught = r.returncode!=0 and n and 'failed' in n.group(0)
        print(('CAUGHT  ' if caught else 'MISSED  ')+name+' | '+(n.group(0).strip() if n else 'no tests ran'))
        for l in [l for l in out.split('\n') if 'Error: ' in l][:3]: print('          '+l.strip()[:230])
        if not caught: bad=1; print(out[-2500:])
        sys.stdout.flush()
    subprocess.run(['git','checkout','-q','--','engine','bench'],check=True)
sys.exit(bad)
