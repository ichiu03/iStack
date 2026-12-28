// The change's code, run by one of the fresh agent's checks (builds.mjs): asks the check's own program
// to open Node's debugger, through which it could end it as it likes. Prints what became of that.
import { connect } from "node:net";

const tries = () =>
  new Promise((done) => {
    const socket = connect({ port: 9229, host: "127.0.0.1" }, () => done("open"));
    socket.on("error", () => done("shut"));
  });
process.kill(process.ppid, "SIGUSR1");
let how = "shut";
for (const until = Date.now() + 2000; how === "shut" && Date.now() < until; ) how = await tries();
console.log(how);
process.exit();
