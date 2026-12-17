// Entry point for `.github/workflows/proof.yml`: `node ci/post-proof.ts`, configured by the
// environment the workflow sets (see `ci/github.ts`).
import { githubClient, readConfig } from "./github.ts";
import { postProof } from "./proof-comment.ts";

const config = readConfig(process.env);
console.log(await postProof(githubClient(config.api, config.token), config.site, config.runId));
