// An ordinary Node program, for N seconds: idle connections, short connections, and short programs.
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
const end = Date.now() + Number(process.argv[2]) * 1000;
let idle = 0;
const server = createServer((socket) => { socket.on("error", () => {}); if (idle++ >= 200) socket.end("x"); });
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  for (let i = 0; i < 200; i++) connect(port, "127.0.0.1");
  const talk = () => {
    if (Date.now() > end) process.exit(0);
    connect(port, "127.0.0.1").on("error", () => {}).on("close", talk).resume();
  };
  const run = () => spawn("true", { stdio: "pipe" }).on("exit", run);
  setTimeout(() => { for (let i = 0; i < 20; i++) talk(); for (let i = 0; i < 2; i++) run(); }, 200);
});
