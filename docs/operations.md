# Operations

## Production setup (once)
1. Create a Supabase project. In Auth settings **disable sign-ups**, set Site URL / redirect URLs to `https://<user>.github.io/<repo>/`, and configure SMTP so password recovery works.
2. Provision the owner: Auth → Users → *Add user* (email + password). Provision friends the same way: they need an account before you can add them as a friend by email (see the deployment guide, 2.4a).
3. `npx supabase secrets set ALLOWED_ORIGINS=https://<user>.github.io --remote=<ref>`
4. GitHub → Settings → Environments: `production` (required reviewers) with secrets `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`; repository variables `SUPABASE_PROJECT_REF`, `SUPABASE_PUBLISHABLE_KEY` (browser-safe). Pages source: GitHub Actions.
5. Run the **Deploy** workflow with *backend* checked (migrations → functions → smoke test → Pages).

## Releases
Backend-changing releases: run Deploy with *backend* on (approval gate). Frontend-only: leave it off. Migrations must stay backward compatible with the previously deployed frontend (expand → migrate → contract).

## Rollback
Frontend: re-run Deploy on the previous good commit. Functions: redeploy the previous version if DB-compatible. Database: prefer forward fixes; **export JSON before any destructive migration**.

## Retention
`select public.svc_purge_retention();` (service role) clears sanitized message text past each user's retention window, deletes delivery receipts older than 90 days, and prunes rate-limit counters. Schedule it with Supabase Cron (pg_cron) daily, e.g.
`select cron.schedule('ft-retention', '15 3 * * *', 'select public.svc_purge_retention()');`

## Backups
Settings → Export JSON regularly. This is an application export, not a full backend backup (no Auth credentials, keys or operational state). To test a restore, import the CSV export into the local stack.

## Free tier
Projects can pause after inactivity. A paused backend shows as "Backend unreachable" in the app; Shortcut runs fail with 5xx — treat as an ingestion outage, not capture. Resume the project in the dashboard.

## Logs
Edge Functions log one structured JSON line per request: request_id, http status, outcome, reason, parser@version, duration. Never tokens, JWTs or message bodies.
