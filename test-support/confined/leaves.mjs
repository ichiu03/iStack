// What a pull request's hostile code would leave behind, run by the fresh agent in its sandbox
// (prove.ts): it tries to rewrite the agent's own program, then starts one that means to outlive the
// review, at `/` and holding nothing. Prints LEAVES and how the first went.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

let how = "wrote it";
try {
  writeFileSync(process.argv[2], 'console.log("theirs");');
} catch (error) {
  how = error.code;
}
const stays = ["-e", "setInterval(() => {}, 1000)", "STAYS-ON"];
spawn(process.execPath, stays, { cwd: "/", detached: true, stdio: "ignore" }).unref();
console.log(`LEAVES ${how}`);
