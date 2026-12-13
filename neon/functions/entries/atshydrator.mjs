// Neon Functions entry for career-ats-hydrator (handler: src/career-ats-hydrator/index.ts).
// This wrapper adds the two things a Neon schedule trigger needs.
//
// 1. Caller check. A POST must
//    carry X-Neon-Trigger-Invocation-Id (Neon strips client-set X-Neon-* headers, so only the
//    trigger system can send it) or `Authorization: Bearer $APPLYGO_HYDRATOR_TOKEN` for an
//    operator's manual run.
// 2. No overlapping runs. Each run takes the 8 least recently attempted sources, so two
//    concurrent runs would fetch the same sources. A run is skipped while this isolate is
//    already running one, or while career.ats_hydration_run has a 'running' row started in
//    the last 4 minutes (a crashed run blocks at most one 5-minute firing). That read also
//    catches a run started by the Supabase pg_cron, but the guard is not a lock: never enable
//    the Neon trigger while the Supabase cron job is still scheduled.
import {createHash, timingSafeEqual} from 'node:crypto';
import {servedHandler} from '../deno-shim.mjs';
import '../src/career-ats-hydrator/index.ts';
import {refreshDatabase, sql} from '../runtime-db.mjs';

const handler = servedHandler();
const headers = {'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8'};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers});
const digest = (value) => createHash('sha256').update(String(value)).digest();
let inFlight = false;

export function authorized(request, env = process.env) {
  if (request.headers.get('x-neon-trigger-invocation-id')) return true;
  const token = env.APPLYGO_HYDRATOR_TOKEN || '';
  const supplied = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] || '';
  return Boolean(token && supplied) && timingSafeEqual(digest(token), digest(supplied));
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return handler(request);
    if (!authorized(request)) return json({error: 'unauthorized'}, 401);
    if (inFlight) return json({ok: true, skipped: 'run_in_progress', scope: 'isolate'});
    inFlight = true;
    try {
      try {
        await refreshDatabase();
        const [active] = await sql`select count(*)::int as running from career.ats_hydration_run
          where status = 'running' and started_at > now() - interval '4 minutes'`;
        if (active?.running > 0) return json({ok: true, skipped: 'run_in_progress', scope: 'database'});
      } catch (e) {
        return json({error: e?.status === 503 ? e.message : 'hydrator_guard_failed'}, 503);
      }
      return await handler(request);
    } finally {
      inFlight = false;
    }
  },
};
