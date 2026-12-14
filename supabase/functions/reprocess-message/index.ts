/**
 * reprocess-message (TRD §13.5)
 *
 * Authenticated user operation. Re-runs a stored *sanitized* event through a
 * supported parser version and records the new interpretation in parse history.
 * It never creates or modifies transactions, so it cannot create duplicate
 * spending or silently overwrite user corrections. The UI shows the result and
 * the user can act on it through the normal review RPCs.
 */
import { parseMessage, SUPPORTED_PARSER_VERSIONS } from '../_shared/message-parser/src/index.ts';
import { corsHeaders, json, log } from '../_shared/http.ts';
import { admin, asUser } from '../_shared/rest.ts';

const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? '';

Deno.serve(async (req) => {
  const request_id = crypto.randomUUID();
  const cors = corsHeaders(req, 'authorization, content-type, apikey, x-client-info');
  const reply = (status: number, body: Record<string, unknown>) => {
    log({ fn: 'reprocess-message', request_id, http: status });
    return json(status, { request_id, ...body }, cors);
  };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return reply(401, { error: 'unauthenticated' });
    // Explicitly validate the user session (a publishable key is not identity).
    const userClient = asUser(authHeader.slice(7), req.headers.get('apikey') ?? ANON);
    const user = await userClient.user();
    if (!user) return reply(401, { error: 'unauthenticated' });

    const body = (await req.json().catch(() => null)) as { ingestion_event_id?: string; parser_version?: string } | null;
    if (!body?.ingestion_event_id) return reply(400, { error: 'invalid_field', field: 'ingestion_event_id' });
    const version = body.parser_version ?? SUPPORTED_PARSER_VERSIONS[SUPPORTED_PARSER_VERSIONS.length - 1];
    if (!(SUPPORTED_PARSER_VERSIONS as readonly string[]).includes(version!)) {
      return reply(400, { error: 'unsupported_parser_version' });
    }

    // Read through the user's client so RLS enforces ownership.
    const [ev] = await userClient.select<{ id: string; sender_label: string | null; captured_at: string; message_time: string | null; sanitized_body: string | null }>(
      'ingestion_events', `select=id,sender_label,captured_at,message_time,sanitized_body&id=eq.${encodeURIComponent(body.ingestion_event_id)}`);
    if (!ev) return reply(404, { error: 'not_found' });
    if (!ev.sanitized_body) return reply(410, { error: 'message_text_expired' });

    const [profile] = await userClient.select<{ reporting_timezone: string; default_currency: string }>(
      'profiles', 'select=reporting_timezone,default_currency');
    const result = await parseMessage({
      text: ev.sanitized_body,
      sender: ev.sender_label?.startsWith('rule:') ? null : ev.sender_label,
      senderRuleLabel: ev.sender_label?.startsWith('rule:') ? ev.sender_label.slice(5) : null,
      capturedAt: new Date(ev.captured_at),
      messageTime: ev.message_time ? new Date(ev.message_time) : null,
      timeZone: profile?.reporting_timezone ?? 'Asia/Kolkata',
      defaultCurrency: profile?.default_currency ?? 'INR',
    });

    const snapshot = { ...result, sanitized_text: undefined, reprocessed: true };
    await admin.insert('ingestion_parse_results', {
      user_id: user.id, // derived from the verified session
      ingestion_event_id: ev.id,
      parser_id: result.parser_id,
      parser_version: result.parser_version,
      result: snapshot,
      actor_type: 'user',
    });
    return reply(200, { result: snapshot });
  } catch (_e) {
    return reply(500, { error: 'internal_error' });
  }
});
