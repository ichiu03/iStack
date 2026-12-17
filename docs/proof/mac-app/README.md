# Proof: iStack as a double-clickable Mac app (issue #7)

Recorded 2026-12-16 on an Apple silicon Mac (macOS 26), from branch `istack/mac-app/claude-code/7`.
Every launch set `ISTACK_NO_FOCUS=1`, and `ISTACK_SETTINGS` pointed at a temp file, so the real
`~/.istack/` was never touched.

## 1. `pnpm package` builds `out/mac-arm64/iStack.app`

```
$ rm -rf out dist && pnpm package
$ pnpm build && electron-builder --mac dir --arm64
$ tsc -p tsconfig.build.json
  • electron-builder  version=26.18.1 os=25.5.0
  • loaded configuration  file=package.json ("build" field)
  • description is missed in the package.json  appPackageFile=<checkout>/package.json
  • author is missed in the package.json  appPackageFile=<checkout>/package.json
  • detected workspace root for project using packageManager field  pm=pnpm config=pnpm@12.29.0 resolved=<checkout> projectDir=<checkout>
  • executing @electron/rebuild  electronVersion=45.8.0 arch=arm64 buildFromSource=false workspaceRoot=<checkout> projectDir=./ appDir=./
  • installing native dependencies  arch=arm64
  • completed installing native dependencies
  • packaging       platform=darwin arch=arm64 electron=45.8.0 appOutDir=out/mac-arm64
  • downloaded      label=electron progress=100%
  • downloaded electron zip extracted successfully  output=<checkout>/out/mac-arm64
  • searching for node modules  pm=pnpm searchDir=<checkout>
  • no node modules found in collection, trying next search directory  pm=pnpm searchDir=<checkout>
  • searching for node modules  pm=traversal searchDir=<checkout>
  • using manual traversal of node_modules to build dependency tree
  • no node modules found in collection, trying next search directory  pm=traversal searchDir=<checkout>
  • no node modules returned while searching directories  searchDirectories=[""]
  • default Electron icon is used  reason=application icon is not set
  • signing         file=out/mac-arm64/iStack.app platform=darwin type=distribution identityName=- identityHash=none provisioningProfile=none
  • skipped macOS notarization  reason=`notarize` options were unable to be generated
$ codesign -dv out/mac-arm64/iStack.app
Identifier=dev.istack.app
CodeDirectory v=20400 size=423 flags=0x2(adhoc) hashes=3+7 location=embedded
Signature=adhoc
$ du -sh out/mac-arm64/iStack.app
258M	out/mac-arm64/iStack.app
```

## 2–4. A copy outside the checkout, opened with `open`

The app was copied with `ditto out/mac-arm64/iStack.app /tmp/istack-app-4xBF/iStack.app`.
`open` is what a double-click does. Run A is a plain open. Runs B and C add
`--args --remote-debugging-port=9333` so a script can read the window, click the voice toggle and
save the screenshots. The agent's shell has no Screen Recording permission, so `screencapture`
can't capture the window. The script is a 40-line Chrome DevTools Protocol client (`Runtime.evaluate`,
`Input.dispatchMouseEvent`, `Page.captureScreenshot`) kept outside the repo.

```
## Run A: open the copy, nothing running yet
$ ls /tmp/istack-app-4xBF
home
iStack.app
$ curl -s http://127.0.0.1:47474/health   # before: nothing running
(no answer)
$ open -g -n --env ISTACK_NO_FOCUS=1 --env ISTACK_SETTINGS=/tmp/istack-app-4xBF/home/settings /tmp/istack-app-4xBF/iStack.app
$ curl -s http://127.0.0.1:47474/health
{"name":"istack-engine","pid":97226,"build":"924e46b562d92e47"}
$ ps -o pid,command -p 97226
  PID COMMAND
97226 /private/tmp/istack-app-4xBF/iStack.app/Contents/MacOS/iStack /private/tmp/istack-app-4xBF/iStack.app/Contents/Resources/app.asar/dist/engine/src/main.js
$ cat /tmp/istack-app-4xBF/home/engine.log
istack engine listening on http://127.0.0.1:47474 (settings: /tmp/istack-app-4xBF/home/settings)

## Run B: fresh start, with the DevTools port open for a screenshot and a click
$ (quit the app from run A and stop its engine)
$ curl -s http://127.0.0.1:47474/health
(no answer)
$ cat /tmp/istack-app-4xBF/home/settings
cat: /tmp/istack-app-4xBF/home/settings: No such file or directory
$ open -g -n --env ISTACK_NO_FOCUS=1 --env ISTACK_SETTINGS=/tmp/istack-app-4xBF/home/settings /tmp/istack-app-4xBF/iStack.app --args --remote-debugging-port=9333
$ node cdp.mjs 9333 docs/proof/mac-app/connected-started.png click
window: {"status":"Connected to the engine at http://127.0.0.1:47474 (started it, pid 98190)","source":"started","voiceChecked":false,"voiceDisabled":false}
after clicking the voice toggle: {"status":"Connected to the engine at http://127.0.0.1:47474 (started it, pid 98190)","source":"started","voiceChecked":true,"voiceDisabled":true}
saved docs/proof/mac-app/connected-started.png
$ curl -s http://127.0.0.1:47474/health
{"name":"istack-engine","pid":98190,"build":"924e46b562d92e47"}
$ cat /tmp/istack-app-4xBF/home/settings
voice=on

## Run C: the engine from run B is still running when the app opens again
$ (quit the app from run B; its engine keeps running)
$ curl -s http://127.0.0.1:47474/health
{"name":"istack-engine","pid":98190,"build":"924e46b562d92e47"}
$ open -g -n --env ISTACK_NO_FOCUS=1 --env ISTACK_SETTINGS=/tmp/istack-app-4xBF/home/settings /tmp/istack-app-4xBF/iStack.app --args --remote-debugging-port=9333
$ node cdp.mjs 9333 docs/proof/mac-app/connected-existing.png
window: {"status":"Connected to the engine at http://127.0.0.1:47474 (already running, pid 98190)","source":"existing","voiceChecked":true,"voiceDisabled":false}
saved docs/proof/mac-app/connected-existing.png
$ curl -s http://127.0.0.1:47474/health
{"name":"istack-engine","pid":98190,"build":"924e46b562d92e47"}
```

Screenshots: [connected-started.png](connected-started.png) (run B, after the toggle click) and
[connected-existing.png](connected-existing.png) (run C).

## Automated: the e2e suite against the packaged app

`e2e/app.spec.ts` drives a packaged app when `ISTACK_APP` names one (`pnpm e2e:mac` packages first
and points it at `out/`). Run here against the temp copy outside the checkout:

```
$ ISTACK_APP=/tmp/istack-app-4xBF/iStack.app pnpm exec playwright test
Running 5 tests using 1 worker

  ✓  1 e2e/app.spec.ts:81:1 › starts the engine when none is running and shows it connected (7.0s)
  ✓  2 e2e/app.spec.ts:89:1 › the window can't navigate away or open new windows (3.3s)
  ✓  3 e2e/app.spec.ts:106:1 › reuses an engine of the same build that is already running (1.1s)
  ✓  4 e2e/app.spec.ts:113:1 › replaces an engine of another build (1.5s)
  ✓  5 e2e/app.spec.ts:122:1 › voice-mode toggle saves through the engine and survives a restart (2.1s)

  5 passed (15.5s)
```

Seen failing: a package built from mutated sources (the app never reuses a running engine, and the
engine ignores `ISTACK_SETTINGS`), with the sources restored straight after:

```
$ ISTACK_APP=<scratch>/mutant/mac-arm64/iStack.app pnpm exec playwright test --grep "reuses|voice"
  ✘  1 e2e/app.spec.ts:106:1 › reuses an engine of the same build that is already running (10.2s)
    Expected: "existing"
    Received: "replaced"
  ✘  2 e2e/app.spec.ts:122:1 › voice-mode toggle saves through the engine and survives a restart (920ms)
    Error: ENOENT: no such file or directory, open '/var/folders/…/istack-test-AIpxII/settings'
  2 failed
```
