# Finance Tracker

Personal finance PWA that turns forwarded bank/card SMS (via Apple Shortcuts) into a
trustworthy spending dashboard. Spec: [docs/TRD.md](docs/TRD.md).

- **Frontend:** React + TypeScript + Vite, hash routing, TanStack Query, custom service worker (`app/`)
- **Backend:** Supabase Auth + Postgres (RLS) + Edge Functions (`supabase/`)
- **Parser:** deterministic, no AI, shared by tests and Edge Functions (`packages/message-parser`)
- **Domain:** money in bigint minor units, timezone-aware month ranges, reporting rules (`packages/domain`)

## Quick start (local)

```sh
pnpm install
npx supabase start            # Docker required; applies migrations + synthetic seed
cp app/.env.example app/.env.development.local   # paste PUBLISHABLE_KEY from `npx supabase status`
pnpm dev                      # http://127.0.0.1:5173  (shows a LOCAL badge)
```

Sign in with `owner@example.test` / `local-dev-password` (synthetic, local only).
`other@example.test` and `third@example.test` use the same password. Log in as them in a private
window to see shared expenses and groups from a friend's side.
Replay the synthetic SMS fixtures through the real endpoint to populate the Review queue:

```sh
node supabase/tests/send-fixtures.mjs
```

## Tests

| Command | What |
|---|---|
| `pnpm test` | Parser fixtures, domain math, config validation, CSV |
| `pnpm --filter @ft/backend-tests test:db` | RLS, grants, ingestion API, idempotency, dedupe, mutations (needs `supabase start`) |
| `pnpm --filter app e2e` | Browser smoke tests (iPhone profile; `PW_CHANNEL=chrome` to use local Chrome) |
| `pnpm check:shared` | Edge Functions bundle the current parser |
| `node scripts/check-artifacts.mjs app/dist` | Production build has no local config/secrets |

## Docs

- **[End-to-end deployment guide](docs/deployment-guide.md)** — GitHub, Supabase, iPhone Shortcut, verification
- [Local development](docs/local-development.md)
- [Apple Shortcut setup](docs/deployment-guide.md#part-6--build-the-apple-shortcut) (Part 6 of the deployment guide)
- [Operations](docs/operations.md)
- [Parser authoring](docs/parser-authoring.md)

**Scope:** tracking covers only messages you receive and successfully forward. It is not complete bank-account activity.
