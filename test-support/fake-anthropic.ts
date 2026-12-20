// A stand-in for the Messages API on 127.0.0.1, so a test can drive the real Claude Code binary
// (its flags, permission rules and sandbox) with no model, no login and no spend. It answers each
// request of the main loop with the next scripted tool call, counted by the tool results already in
// the conversation, so a repeated request gets the same answer; then one closing line.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface FakeAnthropic {
  url: string;
  /** What each scripted call answered, in order, as the model would have read it. */
  results: string[];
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

/** Starts it with the tool calls the "model" makes for a prompt, in order. */
export async function fakeAnthropic(
  script: (prompt: string) => ToolCall[],
): Promise<FakeAnthropic> {
  const results: string[] = [];
  let requests = 0;
  const server: Server = createServer(async (request, response) => {
    const body = await bodyOf(request);
    const main = body.tools?.some((tool) => tool.name === "Bash");
    if (!request.url?.startsWith("/v1/messages") || !main) {
      send(response, { model: body.model, stream: body.stream }, undefined, "side");
      return;
    }
    const done = toolResults(body);
    results.splice(0, results.length, ...done);
    requests += 1;
    send(response, body, script(promptOf(body))[done.length], `${done.length}_${requests}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    results,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
