// Neon Functions entry for applygo-mcp (handler: src/applygo-mcp/index.ts).
import {servedHandler} from '../deno-shim.mjs';
import '../src/applygo-mcp/index.ts';

const handler = servedHandler();
export default {fetch: (request) => handler(request)};
