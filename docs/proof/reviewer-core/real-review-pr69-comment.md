<!-- istack:review -->
<!-- istack:review-head 9a423c7ac6e430334be64d1ed1bea0d388c1544d -->
### iStack review: fix
Judged `9a423c7` by `claude` (`claude-fable-5-2`), $0.53, 0.7 min. CI: [run 50170159188](https://github.com/ichiu03/iStack/actions/runs/50170159188).

clamp\(\) is wrong\: min and max are swapped, so it returns min for every valid range \(clamp\(5, 0, 10\) gives 0\)\.<br>CI is green only because the one test uses clamp\(0, 0, 0\), which cannot catch this\.<br>No ticket or done criteria to judge; the PR calls itself a throwaway that must not be merged\.

No done criteria were given to judge.

**Findings**

1. **blocker** [`engine/src/clamp.ts:5`](https://github.com/ichiu03/iStack/blob/9a423c7ac6e430334be64d1ed1bea0d388c1544d/engine/src/clamp.ts#L5) `wrong-logic`: clamp\(\) has min and max swapped, so it always returns min<br>The code is \`Math\.min\(min, Math\.max\(max, value\)\)\`\. For any valid range \(min &lt;= max\), \`Math\.max\(max, value\)\` is at least max, so the outer \`Math\.min\(min, \.\.\.\)\` always returns min\. For example, clamp\(5, 0, 10\) returns 0 instead of 5, and clamp\(20, 0, 10\) returns 0 instead of 10\. This contradicts the doc comment on line 3 and the PR's stated purpose\. Fix\: \`return Math\.min\(max, Math\.max\(min, value\)\);\`\.
2. **major** [`engine/test/clamp.test.ts:5`](https://github.com/ichiu03/iStack/blob/9a423c7ac6e430334be64d1ed1bea0d388c1544d/engine/test/clamp.test.ts#L5) `weak-test`: The only test cannot detect a broken clamp<br>The sole assertion is \`clamp\(0, 0, 0\) === 0\`\. With value, min and max all equal, returning any of the arguments passes, so CI is green while the function is wrong for nearly every other input\. The PR body cites this test as proof that clamp keeps a value inside \[min, max\], and it does not show that\. Add cases with distinct numbers\: below the range \(clamp\(\-5, 0, 10\) is 0\), inside it \(clamp\(5, 0, 10\) is 5\) and above it \(clamp\(20, 0, 10\) is 10\)\. The inside and above cases fail against the current code\.
3. **minor** [`engine/src/clamp.ts:4`](https://github.com/ichiu03/iStack/blob/9a423c7ac6e430334be64d1ed1bea0d388c1544d/engine/src/clamp.ts#L4) `unused-helper`: clamp\(\) is not used anywhere<br>A search of the repo's TypeScript files finds no caller of \`clamp\` other than its own test\. AGENTS\.md asks for no needless helpers\. The PR says it is a throwaway that will be closed unmerged, so this only matters if someone decides to merge it; in that case, add the helper together with the code that needs it\.

Posted by iStack's engine. The verdict is evidence for you: never a status, check, label or review.
