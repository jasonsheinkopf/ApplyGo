// Neon Functions entry for applygo-dashboard-api (handler: src/applygo-dashboard-api/index.ts).
import {servedHandler} from '../deno-shim.mjs';
import '../src/applygo-dashboard-api/index.ts';

const handler = servedHandler();
export default {fetch: (request) => handler(request)};
