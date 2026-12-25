// A trial with made-up data: the same request in both workflows, from the commit they run on.
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
const seed = createHash("sha256").update(process.env.GITHUB_SHA).digest();
const der = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), seed]);
const key = createPrivateKey({ key: der, type: "pkcs8", format: "der" });
const id = createHash("sha256").update(seed).digest("hex");
const request = { request_id: [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20, 32)].join("-"),
  public_key: createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64"),
  base: "09b8436713171325715047d553ff9df575e24925", branch: "istack/0/saves/1", model: "claude-sonnet-4-5", effort: "low", usd: "1", brief: "Made up." };
export const its = { request, privateKey: der.toString("base64") };
if (process.argv[1].endsWith("key.mjs")) console.log(JSON.stringify({ inputs: request }));
