# Local development

## Prerequisites
Node 22+, pnpm 10, Docker (or another Supabase-supported container runtime), Git. The Supabase CLI is a pinned dev dependency (`npx supabase`).

## Workflow
1. Start Docker.
2. `pnpm install`
3. `npx supabase start -x imgproxy,storage-api,realtime,logflare,vector,supavisor` — starts Auth, Postgres, Edge Functions and Studio, applies `supabase/migrations/*`, loads `supabase/seed.sql` (synthetic users + data).
4. `npx supabase status` — copy the **PUBLISHABLE_KEY** (never the secret key) into `app/.env.development.local` (see `app/.env.example`).
5. `pnpm sync:shared` after any change in `packages/` (copies the parser into `supabase/functions/_shared`; the CI check fails if you forget).
6. `pnpm dev` → http://127.0.0.1:5173. Verify the yellow **LOCAL** badge.
7. Send a synthetic capture: Integrations → New token → *Send synthetic test capture*, or `node supabase/tests/send-fixtures.mjs`.
8. Confirm only the local DB changed (Studio: http://127.0.0.1:54323).

Reset everything: `npx supabase db reset`.

## Configuration contract
`VITE_APP_ENV` (`local|test|production`), `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_BASE_PATH`, `VITE_ENABLE_PERSISTENT_CACHE`, `VITE_BUILD_ID` (production).
Validation runs at build time **and** at startup and fails closed: production must be HTTPS, must not point at localhost/LAN, and secret-looking keys are rejected. There is no fallback to production.

Edge Function settings: `ALLOWED_ORIGINS` (browser origins allowed to call functions; set in `supabase/config.toml` locally, `supabase secrets set` in production), optional `INGEST_MAX_BODY_BYTES`, `INGEST_RATE_PER_MINUTE`, `INGEST_RATE_PER_DAY`. The service-role credential is injected by the Supabase runtime.

## Testing on an iPhone
`localhost` on the phone is the phone. Use an HTTPS tunnel/reverse proxy that exposes **only** the Vite dev server and the Supabase API gateway (port 54321) — never Postgres (54322) or Studio (54323).
Set `VITE_SUPABASE_URL` to the tunnel's API URL, add the tunnel origin to `ALLOWED_ORIGINS` and to `auth.additional_redirect_urls` in `supabase/config.toml`, use a LOCAL token, and shut the tunnel down afterwards. A plain LAN HTTP test is fine for exercising the endpoint from Shortcuts, but not for service-worker / Home Screen behaviour.

## Corporate networks
If the Edge runtime container can't fetch remote modules (TLS interception), it still works: functions intentionally have no remote imports.
