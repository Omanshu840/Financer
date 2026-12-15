/**
 * ingest-message (TRD §13.1)
 *
 * Called by Apple Shortcuts with a device-specific X-Ingest-Token. Platform JWT
 * verification is disabled for this function; the token is validated here
 * before any parsing or database writes. User identity is derived from the
 * verified token — never from the request body.
 */
import {
  computeDedupeKey,
  matchMerchant,
  parseMessage,
  sha256Hex,
  timingSafeEqualHex,
  type MerchantAlias,
  type ParseResult,
} from '../_shared/message-parser/src/index.ts';
import { canonicalJson, corsHeaders, json, log, readLimited } from '../_shared/http.ts';
import { admin } from '../_shared/rest.ts';

const MAX_BODY_BYTES = Number(Deno.env.get('INGEST_MAX_BODY_BYTES') ?? 16 * 1024);
const MAX_MESSAGE_CHARS = 8000;
const PER_MINUTE = Number(Deno.env.get('INGEST_RATE_PER_MINUTE') ?? 30);
const PER_DAY = Number(Deno.env.get('INGEST_RATE_PER_DAY') ?? 2000);
const TOKEN_RE = /^ftk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Apple Shortcuts has no UUID action; its "Generate Hash" (MD5) yields 32 hex chars,
// which Postgres accepts as a uuid. Accept both forms.
const HEX32_RE = /^[0-9a-f]{32}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
const ALLOW_HEADERS = 'content-type, x-ingest-token, idempotency-key';

interface Body {
  schema_version: number;
  client_event_id: string;
  device_id: string;
  source: string;
  sender?: string | null;
  sender_rule_label?: string | null;
  message: string;
  captured_at: string;
  message_time?: string | null;
  shortcut_version: string;
}

function validate(b: unknown): { ok: true; body: Body } | { ok: false; field: string } {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, field: 'body' };
  const o = b as Record<string, unknown>;
  const str = (k: string, max: number, required = true) => {
    const v = o[k];
    if (v === undefined || v === null) return !required;
    return typeof v === 'string' && v.length <= max && (!required || v.length > 0);
  };
  if (o.schema_version !== 1) return { ok: false, field: 'schema_version' };
  if (typeof o.client_event_id !== 'string' || !(UUID_RE.test(o.client_event_id) || HEX32_RE.test(o.client_event_id))) return { ok: false, field: 'client_event_id' };
  if (!str('device_id', 64) || !/^[A-Za-z0-9_.-]+$/.test(o.device_id as string)) return { ok: false, field: 'device_id' };
  if (o.source !== 'apple_shortcuts_message') return { ok: false, field: 'source' };
  if (!str('sender', 120, false)) return { ok: false, field: 'sender' };
  if (!str('sender_rule_label', 60, false)) return { ok: false, field: 'sender_rule_label' };
  if (typeof o.message !== 'string' || o.message.length > MAX_MESSAGE_CHARS) return { ok: false, field: 'message' };
  if (typeof o.captured_at !== 'string' || !ISO_RE.test(o.captured_at) || isNaN(Date.parse(o.captured_at)))
    return { ok: false, field: 'captured_at' };
  if (o.message_time != null && o.message_time !== '' &&
      (typeof o.message_time !== 'string' || !ISO_RE.test(o.message_time) || isNaN(Date.parse(o.message_time))))
    return { ok: false, field: 'message_time' };
  if (!str('shortcut_version', 20)) return { ok: false, field: 'shortcut_version' };
  return { ok: true, body: o as unknown as Body };
}

async function authenticate(raw: string | null) {
  if (!raw) return null;
  const m = TOKEN_RE.exec(raw.trim());
  if (!m) return null;
  const rows = await admin.rpc<Array<{ id: string; user_id: string; device_id: string; token_hash: string; expires_at: string; revoked_at: string | null }>>(
    'svc_lookup_ingest_token', { p_prefix: m[1] });
  const row = rows[0];
  // Always hash, even when the prefix is unknown, to keep timing uniform.
  const digest = await sha256Hex(m[2]!);
  if (!row || !timingSafeEqualHex(digest, row.token_hash)) return null;
  if (row.revoked_at || Date.parse(row.expires_at) <= Date.now()) return null;
  return row;
}

Deno.serve(async (req) => {
  const started = Date.now();
  const request_id = crypto.randomUUID();
  const cors = corsHeaders(req, ALLOW_HEADERS);
  const reply = (status: number, body: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    log({ fn: 'ingest-message', request_id, http: status, ms: Date.now() - started, ...extra });
    return json(status, { schema_version: 1, request_id, ...body }, cors);
  };

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  if (!(req.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    return reply(415, { error: 'unsupported_media_type' });
  }

  let stage = 'authenticate';

  try {
    // 1. Authenticate before any expensive work.
    const token = await authenticate(req.headers.get('X-Ingest-Token'));
    if (!token) return reply(401, { error: 'invalid_token' }, { outcome: 'auth_failed' });

    // 2. Limits (shared persisted state).
    stage = 'rate_limit';
    const rate = await admin.rpc<string>('svc_rate_limit', {
      p_token_id: token.id, p_per_minute: PER_MINUTE, p_per_day: PER_DAY,
    });
    if (rate !== 'ok') return reply(429, { error: rate }, { outcome: 'rate_limited' });

    stage = 'read_validate';
    const text = await readLimited(req, MAX_BODY_BYTES);
    if (text === null) return reply(413, { error: 'payload_too_large' });

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return reply(400, { error: 'invalid_json' });
    }
    const v = validate(parsed);
    if (!v.ok) return reply(400, { error: 'invalid_field', field: v.field });
    const body = v.body;

    const idem = req.headers.get('Idempotency-Key');
    if (!idem || idem.toLowerCase() !== body.client_event_id.toLowerCase()) {
      return reply(400, { error: 'idempotency_key_mismatch' });
    }
    if (body.device_id !== token.device_id) return reply(401, { error: 'device_mismatch' }, { outcome: 'auth_failed' });

    // 3. Retry identity.
    stage = 'idempotency';
    const payload_hash = await sha256Hex(canonicalJson(body));
    const prior = await admin.rpc<Array<{ user_id: string; payload_hash: string; stored_response: Record<string, unknown> }>>(
      'svc_get_delivery', { p_device_id: body.device_id, p_client_event_id: body.client_event_id });
    const prev = prior[0];
    if (prev) {
      if (prev.user_id === token.user_id && prev.payload_hash === payload_hash) {
        return reply(200, { ...prev.stored_response, client_event_id: body.client_event_id }, { outcome: 'replay' });
      }
      return reply(409, { error: 'client_event_id_reused' }, { outcome: 'conflict' });
    }

    // 4. User context.
    stage = 'user_context';
    const uid = encodeURIComponent(token.user_id);
    const [profiles, aliases, merchants, categories] = await Promise.all([
      admin.select<{ reporting_timezone: string; default_currency: string; retain_message_text: boolean }>(
        'profiles', `select=reporting_timezone,default_currency,retain_message_text&user_id=eq.${uid}`),
      admin.select<MerchantAlias>('merchant_aliases',
        `select=id,merchant_id,user_id,match_type,pattern,priority&active=is.true&or=(user_id.is.null,user_id.eq.${uid})`),
      admin.select<{ id: string; canonical_name: string; platform_type: string; category_hint: string | null }>(
        'merchants', 'select=id,canonical_name,platform_type,category_hint&active=is.true'),
      admin.select<{ id: string; name: string }>('categories', `select=id,name&user_id=eq.${uid}&archived_at=is.null`),
    ]);
    const profile = profiles[0];
    if (!profile) throw new Error('profile missing');
    const tz = profile.reporting_timezone;

    // 5. Parse (sanitize → OTP reject → extract → classify → confidence).
    stage = 'parse';
    const result: ParseResult = await parseMessage({
      text: body.message,
      sender: body.sender ?? null,
      senderRuleLabel: body.sender_rule_label ?? null,
      capturedAt: new Date(body.captured_at),
      messageTime: body.message_time ? new Date(body.message_time) : null,
      timeZone: tz,
      defaultCurrency: profile.default_currency,
    });

    // 6. Merchant resolution + platform policy.
    stage = 'merchant_dedupe';
    const match = matchMerchant(result.merchant_candidates, aliases);
    const merchant = match ? merchants.find((m) => m.id === match.merchant_id) : undefined;
    let disposition = result.disposition;
    const reasons = [...result.review_reasons];
    if (merchant?.platform_type === 'bill_payment' && result.event_kind === 'expense' &&
        !result.evidence_flags.includes('cred_bill_payment')) {
      // CRED is a platform label: a debit to it needs an explicit purpose.
      if (!reasons.includes('cred_purpose_unknown')) reasons.push('cred_purpose_unknown');
      if (disposition === 'confirmed') disposition = 'review';
    }
    if (result.evidence_flags.includes('gateway_descriptor') && !match && result.event_kind === 'expense') {
      reasons.push('gateway_descriptor');
    }
    const hint = merchant?.category_hint?.toLowerCase();
    const category = hint ? categories.find((c) => c.name.toLowerCase() === hint) : undefined;
    const dedupe_key = await computeDedupeKey(token.user_id, result, tz);
    const reason_code = disposition === 'rejected' || disposition === 'ignored' ? result.ignored_reason : reasons[0] ?? null;

    const account = result.account_candidates[0];
    const commit = {
      user_id: token.user_id,
      token_id: token.id,
      device_id: body.device_id,
      client_event_id: body.client_event_id,
      payload_hash,
      request_id,
      source_type: body.source,
      sender_label: result.sender_label ?? (body.sender_rule_label ? `rule:${body.sender_rule_label}` : null),
      sender_verified: Boolean(body.sender),
      captured_at: body.captured_at,
      message_time: body.message_time || null,
      sanitized_body: profile.retain_message_text ? result.sanitized_text : null,
      message_fingerprint: result.message_fingerprint,
      parser_id: result.parser_id,
      parser_version: result.parser_version,
      disposition,
      reason_code,
      confidence_level: disposition === 'rejected' ? null : result.confidence_level,
      parse: disposition === 'rejected' ? null : { ...result, sanitized_text: undefined, review_reasons: reasons,
        merchant_match: match ?? null },
      txn: result.event_kind
        ? {
            kind: result.event_kind,
            amount_minor: result.amount_minor,
            currency: result.currency,
            occurred_at: result.occurred_at,
            date_precision: result.date_precision,
            date_source: result.date_source,
            merchant_id: merchant?.id ?? null,
            merchant_label: match ? null : result.merchant_candidates[0] ?? null,
            category_id: category?.id ?? null,
            account: account ? { last4: account.last4, type: account.type, institution: result.institution } : null,
            external_reference_hash: result.reference_hash,
            dedupe_key,
          }
        : null,
    };

    // 7. Atomic commit; receipt only after durable write.
    stage = 'commit';
    const res = await admin.rpc<{ http_status: number; receipt?: Record<string, unknown>; error?: string }>(
      'svc_ingest_commit', { p: commit });
    if (res.http_status >= 500) {
      console.error(JSON.stringify({ request_id, stage, db_status: res.http_status, error: res.error ?? null }));
    }
    if (res.http_status === 409) return reply(409, { error: res.error ?? 'conflict' }, { outcome: 'conflict' });
    return reply(res.http_status, { ...res.receipt, client_event_id: body.client_event_id }, {
      outcome: res.receipt?.status, reason: res.receipt?.reason_code, parser: `${result.parser_id}@${result.parser_version}`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // String(e) gives "[object Object]" for plain error objects, so serialize those.
    const detail = e instanceof Error ? e.stack ?? e.message : JSON.stringify(e);
    console.error(JSON.stringify({ request_id, stage, error: String(detail).slice(0, 1000) }));
    const unavailable = /fetch failed|ECONNREFUSED|timeout|503|connection/i.test(msg);
    return reply(unavailable ? 503 : 500, { error: unavailable ? 'backend_unavailable' : 'internal_error' }, {
      err_category: unavailable ? 'dependency' : 'internal', stage,
    });
  }
});