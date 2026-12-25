// A stand-in for the Messages API on 127.0.0.1, so a test can drive the real Claude Code binary
// (its flags, permission rules and sandbox) with no model, no login and no spend. It answers each
// request of the main loop (an agent's or a reviewer's) with the next scripted tool call, counted by
// the tool results already in the conversation, so a repeated request gets the same answer; then
// one closing line.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

/** The API failing a request instead: the status, the error and the headers it answers with. */
export interface Failure {
  status: number;
  error: { type: string; message: string };
  headers?: Record<string, string>;
}

/** What the API answers next: a tool call, or a failure it repeats as long as it is asked. */
export type Answer = ToolCall | Failure;

export interface FakeAnthropic {
  url: string;
  /**
   * What each scripted call answered, in order, as the model would have read it, in the latest
   * agent's conversation (one offering Bash; a reviewer's has none).
   */
  results: string[];
  /** Everything it was sent, whole. */
  asked: string[];
  close(): Promise<void>;
}

type Block = { type?: string; content?: unknown };
type Body = { model?: string; stream?: boolean; tools?: { name: string }[]; messages?: Message[] };
type Message = { role: string; content: string | Block[] };

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part: { text?: string }) => part.text ?? "").join("")
    : String(content ?? "");

/** The text of every tool result in the conversation so far. */
const toolResults = (body: Body) =>
  (body.messages ?? []).flatMap(({ content }) =>
    Array.isArray(content)
      ? content.filter((block) => block.type === "tool_result").map((b) => textOf(b.content))
      : [],
  );

async function bodyOf(request: IncomingMessage): Promise<Body> {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? (JSON.parse(text) as Body) : {};
}

function send(response: ServerResponse, body: Body, call: ToolCall | undefined, id: string) {
  const usage = { input_tokens: 10, output_tokens: 10 };
  const block = call
    ? { type: "tool_use", id: `toolu_${id}`, name: call.name, input: call.input }
    : { type: "text", text: "done" };
  const stop = call ? "tool_use" : "end_turn";
  const message = { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, usage };
  if (!body.stream) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    return;
  }
  const empty = call ? { ...block, input: {} } : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "done" };
  const events = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null } },
    { type: "content_block_start", index: 0, content_block: empty },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
}

/** The text of everything the user said: the prompt, and what Claude Code adds to it. */
const promptOf = (body: Body) =>
  (body.messages ?? [])
    .filter(({ role }) => role === "user")
    .map(({ content }) => textOf(content))
    .join("\n");

/**
 * Starts it with what the "model" answers a prompt with, in order: tool calls, or a failure. The
 * script is also given what the calls so far answered.
 */
export async function fakeAnthropic(
  script: (prompt: string, results: string[]) => Answer[],
): Promise<FakeAnthropic> {
  const results: string[] = [];
  const asked: string[] = [];
  let requests = 0;
  const server: Server = createServer(async (request, response) => {
    const body = await bodyOf(request);
    asked.push(JSON.stringify(body));
    // The main loop: an agent's, with Bash, or a reviewer's, which must answer in StructuredOutput.
    const offered = (name: string) => body.tools?.some((tool) => tool.name === name);
    const agent = offered("Bash");
    if (!request.url?.startsWith("/v1/messages") || !(agent || offered("StructuredOutput"))) {
      send(response, { model: body.model, stream: body.stream }, undefined, "side");
      return;
    }
    const done = toolResults(body);
    if (agent) results.splice(0, results.length, ...done);
    requests += 1;
    const next = script(promptOf(body), done)[done.length];
    if (next && "status" in next) {
      response.writeHead(next.status, { "content-type": "application/json", ...next.headers });
      response.end(JSON.stringify({ type: "error", error: next.error }));
      return;
    }
    send(response, body, next, `${done.length}_${requests}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    ...{ results, asked },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
