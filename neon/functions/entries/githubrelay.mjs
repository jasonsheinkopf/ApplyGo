// Neon Functions entry for applygo-github-relay (handler: src/applygo-github-relay/index.ts):
// the GitHub OIDC issuer, audiences, repository, workflow and sweep-policy checks.
import {servedHandler} from '../deno-shim.mjs';
import '../src/applygo-github-relay/index.ts';

const handler = servedHandler();
export default {fetch: (request) => handler(request)};
