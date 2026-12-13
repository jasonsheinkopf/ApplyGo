// Minimal Deno surface for the ApplyGo handlers (neon/functions/src/, written in the Deno
// style) on Node.js 24 (Neon Functions). Each entry imports this module first, so `Deno`
// exists before the handler module runs. The handlers use only Deno.env.get and
// Deno.serve(handler). Empty values read as unset, as in Deno.
let served = null;

globalThis.Deno = {
  env: {
    get(name) {
      const value = process.env[name];
      return value === undefined || value === '' ? undefined : value;
    },
  },
  serve(handler) {
    if (typeof handler !== 'function') throw new Error('deno_serve_handler_required');
    if (served) throw new Error('deno_serve_called_twice');
    served = handler;
    return {finished: new Promise(() => {}), shutdown: async () => {}};
  },
};

export function servedHandler() {
  if (!served) throw new Error('deno_serve_not_called');
  return served;
}
