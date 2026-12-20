# Breaks one thing at a time and runs the test that should notice it (PR #93): CAUGHT or MISSED.
# From a clean main checkout (it restores engine/, bench/ and test-support/ with git after each) on Linux with Docker,
# bubblewrap allowed as in .github/workflows/bench-container.yml, with 127.0.0.1:43117 and 0.0.0.0:43119
# served as it does:
#   python3 docs/proof/benchmark-v1/container/mutate.py [check | <part of a name>]
# `check` only applies the edits; part of a name runs only those.
import re, subprocess, sys
B='engine/src/bench/'; R='engine/test/bench-reasons.test.ts'; L='engine/test/bench-launcher.test.ts'; C='engine/test/bench-container.test.ts'
P='test-support/bench-probe.ts'
RUN='bench/container/run.sh'
# The check's server on every address: what engines on a Mac make of its loopback.
OPEN=(RUN,'s.listen(0, "127.0.0.1"','s.listen(0, "0.0.0.0"')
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
('review 3: control not told of its packages','host',[(B+'arms.ts','\\n\\n${packagesLine(input.packages)}\\n`;','\\n`;')],R,'are installed in both arms'),
('review 4: API cut-offs count as losses','host',[(B+'harness.ts','  if (ran.apiFailure) return `claude was cut off by ${ran.apiFailure}`;\n','')],R,'claude cut off'),
('review 4: an invalid request excused too','host',[(B+'attempt.ts','status >= 500','status >= 400')],R,'claude cut off'),
('review 13: outage blamed on a changed manifest','host',[(B+'grading.ts','manifests && !registryDown(output)','manifests')],R,'blames an install'),
('review 13: a missing package excused','host',[(B+'grading.ts','HTTP status server error','HTTP status')],R,'blames an install'),
('review 2: the check leaves its server running','host',[(RUN,'kill "$server" 2>/dev/null; ','')],L,'checks with a server'),
('review 1: the probe looks at no process','box',[(P,'/^\\d+$/','/^\\\\d+$/')],C,'the real Claude Code'),
('review 2: the proxy lets out more','box',[('engine/src/conductor/claude-worker.ts','SANDBOX_HOSTS = [','SANDBOX_HOSTS = ["example.com", ')],C,'the real Claude Code'),
('review 2: agents unsandboxed, by the check','check',[OPEN,('engine/src/conductor/claude-worker.ts','enabled: true,\n      failIfUnavailable: true,','enabled: false,\n      failIfUnavailable: false,')],'',''),
('review 2: grading shares the network, by the check','check',[OPEN,(B+'grade-sandbox.ts','"--unshare-all", "--unshare-user"','"--unshare-pid", "--unshare-ipc", "--unshare-user"')],'',''),
('review 11: the token in an exported log','box',[(B+'attempt.ts','    this.write(`ended: ','    this.write(`${this.input.env.CLAUDE_CODE_OAUTH_TOKEN} ended: ')],C,'the real Claude Code'),
('review 12: planted files dropped','host',[(B+'container.ts','found?.isFile() && found.size === 0','found?.isFile()')],R,'refuses a clone'),
('review 4: the real usage limit counts as a loss','box',[(B+'harness.ts','  if (ran.apiFailure) return `claude was cut off by ${ran.apiFailure}`;\n','')],C,'the real Claude Code'),
]
bad=0
only=sys.argv[1] if len(sys.argv)>1 and sys.argv[1]!='check' else ''
for name,where,subs,test,pat in [m for m in M if only in m[0]]:
    for p,a,b in subs:
        s=open(p).read()
        if s.count(a)!=1: print(f'SETUP {name}: {p} has {s.count(a)} matches'); bad=1
        open(p,'w').write(s.replace(a,b))
    v=['node_modules/.bin/vitest','run','--reporter','verbose',test,'-t',pat]
    if where=='box':
        import shlex
        v=[RUN,'exec','env','BENCH_HOST_PORT=43117','BENCH_HOST_OPEN_PORT=43119','bash','-c','cp -r iStack tree && cd tree && '+shlex.join(v)]
    if where=='check': v=[RUN,'check']
    if sys.argv[1:]!=['check']:
        r=subprocess.run(v,capture_output=True,text=True,timeout=900)
        out=re.sub(r'\x1b\[[0-9;]*m','',r.stdout+r.stderr)
        n=([None]+list(re.finditer(r'FAIL: .*' if where=='check' else r'Tests  .*',out)))[-1]
        caught = r.returncode!=0 and n and ('failed' in n.group(0) or where=='check' or 'Failed Suites' in out)
        print(('CAUGHT  ' if caught else 'MISSED  ')+name+' | '+(n.group(0).strip() if n else 'no tests ran'))
        for l in [l for l in out.split('\n') if 'Error: ' in l or (where=='check' and ': ' in l)][:8]: print('          '+l.strip()[:230])
        if not caught: bad=1; print(out[-2500:])
        sys.stdout.flush()
    subprocess.run(['git','checkout','-q','--','engine','bench','test-support'],check=True)
sys.exit(bad)
