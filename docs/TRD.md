# Technical Requirements Document
## Personal Finance PWA with Supabase and Apple Shortcuts

**Version:** 1.0  
**Status:** Proposed implementation specification  
**Architecture:** Static PWA + Supabase Auth/Postgres/Edge Functions + Apple Shortcuts  
**Primary client:** iPhone Safari and Home Screen PWA  
**Primary use:** Single-user personal expense tracking  
**Default currency:** INR, configurable  
**Default reporting timezone:** Asia/Kolkata, configurable  
**AI dependency:** None  

---

# 1. Executive summary

Build a personal finance application that:

1. Receives selected financial SMS messages through Apple Shortcuts.
2. Sends those messages to a secure Supabase ingestion endpoint.
3. Parses messages into financial events using deterministic rules.
4. Prevents duplicate transactions.
5. Separates expenses, income, refunds, and transfers.
6. Displays spending, categories, merchant summaries, and budgets in an iPhone-friendly PWA.
7. Runs against a local Supabase stack during development.
8. Runs against hosted Supabase when deployed to GitHub Pages.

The PWA is the user interface. Supabase is the system of record. Apple Shortcuts is an external ingestion client.

**Important scope boundary:** Tracking is based on messages the user receives and successfully forwards. The application must not promise complete coverage of CRED, Swiggy, Zomato, Amazon, Flipkart, or Zepto purchases.

A merchant can be identified only when the forwarded message contains sufficient evidence or the user supplies a mapping.

---

# 2. Platform facts and constraints

## 2.1 Apple Shortcuts

Apple supports incoming-message automation triggers with sender and message-content conditions. Shortcuts also supports making web API requests. The exact automation input, unattended behavior, and permissions must be verified on the user's iPhone before implementation is considered production-ready. [S1][S2]

The design must not assume:

- General access to historical SMS.
- Access to notifications from other applications.
- Guaranteed delivery of every automation invocation.
- Guaranteed background execution while offline.
- Guaranteed automatic recovery after an interrupted network request.

## 2.2 Supabase

The Supabase CLI supports running a local development stack with a container runtime. Local development should use local Auth, Postgres, and Edge Functions—not only a standalone local database. [S3]

Browser database access must be protected using Row Level Security and grants. Privileged server keys must remain server-side. [S4][S5]

A custom-token ingestion endpoint needs its own authentication. Disabling the platform JWT check does not make an endpoint safe by itself. [S6]

## 2.3 GitHub Pages

GitHub Pages hosts static content; backend processing belongs in Supabase. GitHub Free supports Pages from public repositories. Private-repository Pages availability depends on the GitHub plan. [S7]

Public frontend source code is acceptable. Public financial data, credentials, database exports, and real SMS fixtures are not.

## 2.4 PWA hosting and configuration

Vite environment variables are substituted at build time, and client-exposed variables must not contain secrets. GitHub Pages project sites require the correct application base path. [S8][S9]

Service workers require a secure context. Desktop localhost development and testing an iPhone against a computer's LAN address are different cases; full iPhone PWA testing should use HTTPS. [S10]

## 2.5 Free-tier limitation

The design targets zero paid infrastructure within available free-tier limits, not a guaranteed permanently free service. Supabase Free projects can be paused after low activity over a seven-day period. [S11]

A paused or unavailable backend must be treated as an ingestion outage, not successful capture.

---

# 3. Goals

## 3.1 Product goals

- Minimize manual expense entry.
- Provide trustworthy monthly spending totals.
- Make uncertain parsing visible.
- Avoid counting credit-card repayments as new expenses.
- Make integration setup and troubleshooting understandable.
- Support user corrections without losing provenance.
- Keep financial information out of public deployment artifacts.

## 3.2 Engineering goals

- One frontend codebase.
- One database migration history.
- One parser implementation shared by local and production ingestion.
- Explicit environment selection.
- Automated parser and security testing.
- Idempotent ingestion.
- Minimal operational complexity.
- No paid parsing API or AI service.

## 3.3 Non-goals for MVP

- Direct integrations with the six merchant applications.
- Bank Account Aggregator integration.
- Email ingestion.
- Historical SMS scraping.
- Receipt OCR.
- Investment tracking.
- Tax reporting.
- Accurate account balances without complete transaction coverage.
- Household sharing.
- Automatic reconciliation against bank statements.
- Guaranteed offline SMS delivery.
- Full double-entry accounting.

Future sources may be added through the same financial-event ingestion model.

---

# 4. Proposed technology stack

| Layer | Proposed technology | Purpose |
|---|---|---|
| Frontend | React + TypeScript | Application UI |
| Build | Vite | Development server and static production build |
| Routing | Hash-based routing | Avoid dependency on server-side route rewrites |
| Server-state management | TanStack Query | Fetching, invalidation, pagination |
| Styling | Plain CSS or Tailwind CSS | Responsive iPhone layout |
| Forms and validation | Zod with a form library if desired | Typed input validation |
| PWA | Service worker and web app manifest | Installable shell and offline fallback |
| Local storage | IndexedDB | Pending manual entries and optional recent-data cache |
| Backend | Supabase | Auth, database, server functions |
| Database | PostgreSQL | Financial records and ingestion metadata |
| Server functions | Supabase Edge Functions, TypeScript | Ingestion and privileged operations |
| Automation | Apple Shortcuts | Forward selected incoming messages |
| Unit tests | Vitest | Parser and calculation tests |
| Browser tests | Playwright | UI and environment tests |
| Database tests | SQL integration tests or pgTAP | RLS, constraints, atomicity |
| Deployment | GitHub Actions + GitHub Pages | Static frontend publishing |

These are design selections, not required platform dependencies.

Pin selected stable versions and commit lockfiles when implementation begins. Do not depend on floating “latest” versions.

---

# 5. Architecture

## 5.1 Logical flow

    Financial SMS
          |
          v
    Apple Message Automation
          |
          v
    Shared "Capture Expense" Shortcut
          |
          | HTTPS + device-specific ingestion token
          v
    Supabase Edge Function: ingest-message
          |
          +-- Validate token, payload, and limits
          +-- Sanitize message
          +-- Calculate idempotency identity
          +-- Parse financial event
          +-- Identify merchant and account
          +-- Detect transaction duplicates
          |
          v
    Atomic database operation
          |
          +-- Save ingestion event
          +-- Save transaction or review item
          +-- Save provenance and processing result
          v
    Supabase Postgres
          ^
          | Authenticated queries under RLS
          |
    PWA hosted on GitHub Pages

## 5.2 Trust boundaries

### Public frontend

May contain:

- Supabase project URL.
- Supabase publishable key.
- Application environment identifier.
- Public application assets.

Must not contain:

- Supabase secret key or privileged service credentials.
- Database password.
- Device ingestion token in the compiled bundle.
- Supabase management access token.
- Real message fixtures.
- Production financial exports.

### PWA session

Uses Supabase Auth to identify the user. Database access is authorized through RLS.

### Apple Shortcut

Uses a separate, narrowly scoped ingestion credential.

It must not use:

- The user's long-lived application password.
- A copied Supabase session JWT as its permanent credential.
- A privileged Supabase project key.

### Edge Functions

Validate callers before privileged operations.

Any operation using a privileged database client must derive the user identity from a verified credential, not from client-supplied `user_id`.

---

# 6. Functional requirements

## 6.1 Authentication

**FR-AUTH-01:** The user can sign in using email and password.

**FR-AUTH-02:** Production public registration is disabled. The initial owner account is provisioned administratively.

**FR-AUTH-03:** Password recovery is configured and tested before deployment.

**FR-AUTH-04:** All financial screens require authentication.

**FR-AUTH-05:** Logout clears financial query caches and persistent user-specific caches.

**FR-AUTH-06:** Environment and user identities are part of all local cache namespaces.

**FR-AUTH-07:** Automatic background SMS ingestion does not depend on the PWA being open or logged in.

## 6.2 Transaction management

**FR-TXN-01:** Show a paginated transaction list.

**FR-TXN-02:** Filter by date, merchant, category, account, direction, source, and review state.

**FR-TXN-03:** Support manual expense, income, refund, and transfer entry.

**FR-TXN-04:** Allow editing merchant, category, account, amount, date, and notes.

**FR-TXN-05:** Preserve original parsed values and a correction audit trail.

**FR-TXN-06:** Allow excluding a transaction from reports.

**FR-TXN-07:** Support soft deletion with undo.

**FR-TXN-08:** Display source and provenance.

**FR-TXN-09:** Mark unknown merchants and accounts explicitly rather than inventing them.

## 6.3 Automatic capture

**FR-INGEST-01:** Accept selected messages from Apple Shortcuts.

**FR-INGEST-02:** Authenticate each capture using a revocable device token.

**FR-INGEST-03:** Parse supported templates deterministically.

**FR-INGEST-04:** Save ambiguous financial messages for review.

**FR-INGEST-05:** Ignore clearly irrelevant messages without creating transactions.

**FR-INGEST-06:** Reject OTP and credential-related messages.

**FR-INGEST-07:** Support repeated delivery without creating duplicate spending.

**FR-INGEST-08:** Return a structured receipt only after durable database commit.

**FR-INGEST-09:** Track transport success separately from parsing success.

## 6.4 Dashboard

**FR-DASH-01:** Show gross expenses, refunds, net spending, and income separately.

**FR-DASH-02:** Show category and merchant breakdowns.

**FR-DASH-03:** Show unresolved review items.

**FR-DASH-04:** Show last successful capture per device.

**FR-DASH-05:** Label stale/offline data.

**FR-DASH-06:** Do not present captured spending as complete bank-account activity.

## 6.5 Budgets

**FR-BUDGET-01:** Support monthly category budgets.

**FR-BUDGET-02:** Show spent, remaining, and percentage used.

**FR-BUDGET-03:** Use the same net-spending calculation as dashboard reports.

**FR-BUDGET-04:** Treat unlinked refunds as unallocated until reviewed.

## 6.6 Data portability

**FR-EXPORT-01:** Export normalized transactions as CSV and JSON.

**FR-EXPORT-02:** Export user corrections and report settings in JSON.

**FR-EXPORT-03:** Never export ingestion-token hashes or application credentials.

**FR-EXPORT-04:** CSV imports provide validation and preview before writing.

**FR-EXPORT-05:** Imported transactions retain batch identity for duplicate detection.

---

# 7. Merchant coverage and financial semantics

## 7.1 Initial merchant registry

Create merchant records for:

- CRED
- Swiggy
- Zomato
- Amazon
- Flipkart
- Zepto

Each merchant may have multiple aliases.

Aliases must be added from real, sanitized examples. Do not assume merchant descriptors from memory.

## 7.2 Evidence hierarchy

Use this order when deciding whether a message confirms spending:

1. Explicit successful bank/card/UPI debit.
2. Explicit successful merchant payment confirmation.
3. Order message explicitly confirming payment.
4. Order confirmation without clear payment status.
5. Promotional, delivery, or informational message.

Levels 4 and 5 must not automatically become confirmed expenses.

## 7.3 CRED treatment

CRED is a platform label, not automatically a spending category.

| Event | Classification |
|---|---|
| Credit-card bill repayment | Transfer / repayment |
| Merchant purchase through a payment flow | Expense if confirmed |
| Cashback | Refund adjustment or other income after review |
| Payment initiated | Pending evidence, not confirmed spending |
| Payment failed | Ignored or review; no confirmed expense |

A credit-card purchase is counted when the purchase occurs. Repaying that card is not counted again.

If an ambiguous bank message only says a debit occurred “to CRED,” send it to review unless a tested rule can identify the payment purpose.

## 7.4 Refunds

- Store refunds as separate positive-amount events.
- Link refunds to original expenses when evidence is sufficient.
- Preserve the expense and refund separately.
- Allow partial and multiple refunds.
- Flag cumulative refunds exceeding the original amount.
- Do not require original purchases to exist; mark unmatched refunds unlinked.
- Do not infer that every credit is a refund.

---

# 8. Environment configuration

## 8.1 Environments

| Environment | Frontend | Supabase | Data |
|---|---|---|---|
| Local desktop | Vite on localhost | Local Supabase stack | Synthetic fixtures |
| Local iPhone | HTTPS frontend reachable from phone | Local stack via controlled HTTPS ingress | Synthetic or explicitly approved test data |
| CI | Temporary build/test server | Ephemeral local Supabase stack | Synthetic fixtures |
| Production | GitHub Pages | Hosted Supabase project | Personal financial data |

A separate staging project is optional, not required for MVP.

## 8.2 Frontend configuration contract

| Variable | Required | Meaning |
|---|---|---|
| `VITE_APP_ENV` | Yes | `local`, `test`, or `production` |
| `VITE_SUPABASE_URL` | Yes | Public API URL of selected backend |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Yes | Browser-safe key for that backend |
| `VITE_APP_BASE_PATH` | Yes | `/` or GitHub Pages repository path |
| `VITE_ENABLE_PERSISTENT_CACHE` | Yes | Explicit boolean setting |
| `VITE_BUILD_ID` | Production | Build identifier |

Use these files:

- `.env.development.local`: local machine configuration; untracked.
- `.env.test`: synthetic test configuration; no privileged credentials.
- Production variables: supplied by GitHub Actions.
- `.env.example`: documents names and expected formats; no real credentials.

Vite's build-time configuration means switching a deployed backend requires a rebuild in this design. Runtime backend switching is deliberately excluded from production. [S8]

## 8.3 Configuration validation

Before rendering the application:

1. Validate required values.
2. Parse URL and base path.
3. Reject unsupported environment names.
4. Reject non-HTTPS production Supabase URLs.
5. Reject production builds pointing to localhost, loopback, or private LAN hosts.
6. Reject keys recognizable as privileged secret keys.
7. Display a visible LOCAL badge outside production.
8. Fail closed on invalid configuration.
9. Never silently fall back to production.

The development command must select development mode explicitly.

Use the Supabase API client in both environments. The browser must never connect directly to Postgres.

## 8.4 Server configuration

Edge Functions require:

- Internal Supabase API URL.
- Server-only privileged credential provided through the supported Supabase runtime configuration.
- Application environment.
- Payload-size limit.
- Token hashing configuration.
- Allowed browser origins.
- Enabled parser versions.

Do not hard-code runtime-provided credential names without checking the pinned CLI/runtime version.

Hosted and local public keys may have different formats. Use the browser-safe key produced by the selected environment; do not construct keys manually. [S5]

## 8.5 Shortcut configuration

Each configured Shortcut stores:

- Environment label.
- Full ingestion endpoint.
- Device-specific ingestion token.
- Device identifier.
- Shortcut version.

Maintain separate LOCAL and PRODUCTION shortcuts during testing.

The local shortcut must never fall back to the production endpoint.

---

# 9. Local development and iPhone testing

## 9.1 Development prerequisites

- Node.js version supported by the pinned frontend tooling.
- Package manager.
- Supabase CLI.
- Supported container runtime.
- Git.
- iPhone with Apple Shortcuts.
- Optional HTTPS reverse proxy or tunnel for phone testing.

## 9.2 Local workflow

The documented developer workflow must cover:

1. Start the container runtime.
2. Initialize Supabase configuration.
3. Start the local Supabase stack.
4. Apply committed migrations.
5. Load sanitized seed data.
6. Provision local test users.
7. Read local API URL and browser-safe key from CLI output.
8. Start local Edge Functions.
9. Start Vite in development mode.
10. Verify that the LOCAL badge is displayed.
11. Send a synthetic capture.
12. Confirm that only the local database changed.

Supabase CLI initialization, stack startup, migrations, and function development are supported local-development workflows. Exact commands should be pinned in the repository's developer scripts. [S3]

## 9.3 Phone networking

`localhost` on the iPhone means the iPhone itself, not the development computer.

Recommended full-device test topology:

    iPhone
      |
      | HTTPS
      v
    Controlled tunnel / reverse proxy
      |
      +-- Frontend route -> local Vite
      |
      +-- Backend route -> local Supabase API and Edge Functions

Requirements:

- Use test data.
- Keep the development computer awake.
- Restrict exposed services.
- Do not expose Postgres or Supabase Studio.
- Use a local ingestion token, never the production token.
- Avoid forwarding sensitive raw data through an untrusted tunnel.
- Configure the frontend to use the reachable backend URL.
- Preserve internal container URLs for server-to-server requests.
- Verify CORS and Auth redirect configuration.
- Remove or disable the tunnel after testing.

A simple LAN HTTP test may be sufficient to test an endpoint from Shortcuts, but it is not the acceptance environment for service-worker and Home Screen PWA behavior. [S10]

## 9.4 Local Auth

- Test users are synthetic.
- Production passwords are never reused.
- Local user provisioning must be repeatable.
- Auth redirect URLs cover local frontend origins.
- Production account records are not copied into seeds.

---

# 10. Database design

## 10.1 General conventions

- UUID primary keys unless a table specifies otherwise.
- `created_at` and `updated_at` use `timestamptz`.
- Store monetary amounts as integer minor units in `bigint`.
- Amounts are non-negative; direction comes from event type.
- API amounts are decimal strings representing minor units.
- Currency is an uppercase three-letter code.
- User-owned records carry `user_id`.
- Ownership cannot be changed by ordinary updates.
- Use soft deletion for transactions.
- No full card numbers, CVV, PINs, passwords, or OTPs.

For INR, `amount_minor = "129900"` represents ₹1,299.00.

Do not perform monetary calculations using binary floating-point arithmetic.

## 10.2 `profiles`

Fields:

- `user_id`: primary key, references Auth user.
- `display_name`.
- `default_currency`.
- `reporting_timezone`.
- `persistent_cache_enabled`.
- `created_at`.
- `updated_at`.

## 10.3 `accounts`

Fields:

- `id`.
- `user_id`.
- `name`.
- `account_type`: bank, credit_card, wallet, cash, unknown.
- `institution`.
- `masked_identifier`.
- `currency`.
- `archived_at`.
- Timestamps.

Account identification must use sanitized descriptors and partial identifiers.

Do not display a calculated balance in MVP.

## 10.4 `merchants`

Fields:

- `id`.
- `canonical_name`.
- `platform_type`.
- `active`.
- Timestamps.

Global read-only registry maintained through migrations or administrator tooling.

## 10.5 `merchant_aliases`

Fields:

- `id`.
- `merchant_id`.
- `user_id`: nullable for global aliases.
- `match_type`: exact, normalized_exact, regex.
- `pattern`.
- `priority`.
- `active`.
- Timestamps.

Regex patterns are developer-maintained in MVP to avoid arbitrary user-supplied expensive regex execution.

User-defined mappings use normalized exact matching.

## 10.6 `categories`

Fields:

- `id`.
- `user_id`.
- `name`.
- `parent_id`: optional.
- `color`.
- `archived_at`.
- Timestamps.

Initial suggested categories:

- Food delivery.
- Groceries.
- Shopping.
- Transport.
- Bills.
- Entertainment.
- Other.
- Uncategorized.

## 10.7 `transactions`

Fields:

- `id`.
- `user_id`.
- `kind`: expense, income, refund, transfer.
- `amount_minor`.
- `currency`.
- `occurred_at`: nullable when unresolved.
- `date_precision`: exact, date_only, received_fallback, unknown.
- `date_source`: message, user, received_time.
- `account_id`: nullable.
- `counterparty_account_id`: nullable; transfers only.
- `merchant_id`: nullable.
- `merchant_label`: sanitized unresolved descriptor.
- `category_id`: nullable.
- `status`: confirmed, needs_review, excluded.
- `source`: sms, manual, csv.
- `original_transaction_id`: nullable refund link.
- `external_reference_hash`: nullable.
- `dedupe_key`: nullable, server-generated.
- `notes`.
- `revision`.
- `deleted_at`.
- Timestamps.

Constraints:

- Amount is non-negative.
- Confirmed expense/income/refund amount must be greater than zero.
- Refund links reference expenses owned by the same user.
- Account and category references must belong to the same user.
- Transfer account references must differ when both are known.
- `dedupe_key` is unique per user where present.
- Server-generated metadata cannot be overwritten through ordinary browser updates.

Use composite foreign keys or validated mutation procedures to enforce cross-user reference integrity.

## 10.8 `ingestion_events`

Fields:

- `id`.
- `user_id`.
- `device_id`.
- `source_type`.
- `sender_label`: sanitized.
- `captured_at`: client time.
- `received_at`: server time.
- `message_time`: nullable actual message timestamp.
- `sanitized_body`: nullable according to retention setting.
- `message_fingerprint`.
- `parser_id`.
- `parser_version`.
- `processing_status`: processed, review, ignored, duplicate, failed.
- `reason_code`.
- `confidence_level`: high, medium, low.
- `parse_snapshot`: structured original interpretation.
- `request_id`.
- Timestamps.

A successful receipt is tied to a durable ingestion-event record.

Do not store the original unsanitized SMS by default.

## 10.9 `ingestion_deliveries`

Fields:

- `id`.
- `user_id`.
- `device_id`.
- `client_event_id`.
- `payload_hash`.
- `ingestion_event_id`.
- `stored_response`.
- `received_at`.

Unique constraint:

- `(device_id, client_event_id)`.

Purpose:

- Exact network-retry idempotency.
- Detection of a reused event ID with a different payload.
- Stable response replay.

## 10.10 `transaction_sources`

Fields:

- `id`.
- `user_id`.
- `transaction_id`.
- `ingestion_event_id`.

One ingestion event can support multiple explicitly parsed financial events. Multiple ingestion events can support one canonical transaction.

MVP parsers should default to one financial event unless a tested template explicitly requires more.

## 10.11 `review_items`

Fields:

- `id`.
- `user_id`.
- `ingestion_event_id`.
- `transaction_id`: nullable.
- `reason_code`.
- `candidate_transaction_ids`: optional.
- `state`: open, resolved, dismissed.
- `resolved_at`.
- Timestamps.

## 10.12 `ingestion_tokens`

Store in a non-exposed schema.

Fields:

- `id`.
- `user_id`.
- `device_id`.
- `label`.
- `token_prefix`.
- `token_hash`.
- `created_at`.
- `expires_at`.
- `revoked_at`.
- `last_used_at`.

The plaintext token is returned only once at creation.

## 10.13 `budgets`

Fields:

- `id`.
- `user_id`.
- `category_id`.
- `month_start`: first calendar day of reporting month.
- `currency`.
- `amount_minor`.
- Timestamps.

Unique constraint:

- `(user_id, category_id, month_start, currency)`.

## 10.14 `transaction_audit`

Fields:

- `id`.
- `user_id`.
- `transaction_id`.
- `actor_type`: user, parser, system.
- `action`.
- `changed_fields`.
- `request_id`.
- `created_at`.

Audit information must exclude secrets and unnecessary message content.

## 10.15 Indexes

At minimum:

- Transactions: `(user_id, occurred_at DESC, id DESC)`.
- Transactions: `(user_id, status)`.
- Transactions: `(user_id, merchant_id, occurred_at)`.
- Transactions: `(user_id, category_id, occurred_at)`.
- Ingestion events: `(user_id, received_at DESC)`.
- Ingestion events: `(user_id, message_fingerprint)`.
- Review items: `(user_id, state, created_at)`.
- Token prefix: unique.
- Delivery identity: unique.
- External transaction dedupe key: unique where present.

---

# 11. Access control

## 11.1 RLS policy requirements

Enable RLS on every exposed user-data table.

For authenticated user-owned operations:

- SELECT: current Auth user owns the row.
- INSERT: new row belongs to current Auth user.
- UPDATE: existing and new row belong to current Auth user.
- DELETE: permitted only where explicitly supported.

RLS is part of the database authorization boundary; table grants must also be reviewed. [S4]

## 11.2 Table access matrix

| Resource | Browser reads | Browser writes |
|---|---|---|
| Profiles | Own | Restricted own settings |
| Accounts | Own | Own through approved mutations |
| Categories | Own | Own |
| Merchants | Registry | No |
| Merchant aliases | Global + own | Own exact mappings |
| Transactions | Own | Through controlled mutation RPCs |
| Ingestion events | Own sanitized records | No direct writes |
| Ingestion deliveries | No direct access | No |
| Transaction sources | Own | No |
| Review items | Own | Through review-resolution RPC |
| Token metadata | Through authenticated function | Through authenticated function |
| Token hashes | Never | Never |
| Budgets | Own | Own |
| Audit | Own | No |

## 11.3 Database function safety

- Normal user mutation RPCs run with user authorization.
- Restrict any privileged RPC to the server role.
- Revoke default execution privileges from anonymous and authenticated roles where inappropriate.
- Use a fixed safe search path for security-definer functions.
- Validate owner and referenced-row ownership.
- Do not expose arbitrary SQL execution.
- Do not expose privileged ingestion procedures to browser credentials.

The Edge Function should invoke a single restricted database procedure for the atomic ingestion write.

---

# 12. Ingestion authentication

## 12.1 Device token design

Use a cryptographically random token containing at least 256 bits of randomness.

Suggested token structure:

- Fixed application prefix.
- Non-secret lookup identifier.
- Random secret component.

Store:

- Lookup identifier.
- SHA-256 digest of the random secret.
- User/device binding.
- Expiry and revocation state.

Because the token is uniformly random, a hash is appropriate; it is not a user-chosen password.

Compare derived hashes using a constant-time comparison.

## 12.2 Token scope

A device token can:

- Submit messages.
- Receive minimal capture receipts.

It cannot:

- Read transactions.
- Export financial data.
- Delete records.
- Create additional tokens.
- Change settings.
- Access arbitrary database tables.

## 12.3 Token management

The authenticated PWA supports:

- Create token.
- Show plaintext once.
- List token metadata.
- Revoke token.
- Rotate by creating a replacement.
- Display last accepted submission.

Default proposed expiry: 180 days, with a visible renewal warning.

The Shortcut is not equivalent to secure hardware secret storage. Treat its token as recoverable by anyone with sufficient access to the configured Shortcut.

Never distribute a Shortcut containing an active token.

## 12.4 Function JWT configuration

For `ingest-message`:

- Disable the platform JWT verification requirement because the caller uses a custom device token.
- Validate the custom token inside the handler before processing.

For token-management and other user endpoints:

- Require and explicitly validate a Supabase Auth user session.

Supabase documents different handling for user JWT calls and non-JWT external calls. Do not treat a publishable key as proof of user identity. [S6]

---

# 13. API contracts

## 13.1 Message ingestion

**Function:** `ingest-message`  
**Method:** POST  
**Endpoint suffix:** `/functions/v1/ingest-message`

Headers:

- `Content-Type: application/json`
- `X-Ingest-Token: device token`
- `Idempotency-Key: stable client event UUID`

Body fields:

| Field | Required | Meaning |
|---|---|---|
| `schema_version` | Yes | Integer, initially 1 |
| `client_event_id` | Yes | UUID generated once per captured event |
| `device_id` | Yes | Configured device identifier |
| `source` | Yes | Initially `apple_shortcuts_message` |
| `sender` | No | Sender if available |
| `sender_rule_label` | No | Explicit label of configured automation |
| `message` | Yes | Forwarded message text |
| `captured_at` | Yes | ISO-8601 timestamp with offset or UTC |
| `message_time` | No | Actual message timestamp if available |
| `shortcut_version` | Yes | Integration version |

The idempotency header and body event ID must match.

Do not accept `user_id` as an authorization input.

If sender is unavailable, record the automation rule label as inferred context, not verified sender identity.

## 13.2 Success receipt

Return JSON with:

- `schema_version`.
- `request_id`.
- `receipt_id`.
- `client_event_id`.
- `status`.
- `transaction_ids`.
- `review_item_id`: nullable.
- `reason_code`: nullable.
- `received_at`.

Status values:

- `processed`.
- `review`.
- `ignored`.
- `duplicate`.

A `review` response means the capture was saved but no unreviewed amount should silently enter confirmed spending.

## 13.3 HTTP behavior

| HTTP status | Meaning | Client action |
|---|---|---|
| 201 | New durable ingestion receipt | Mark delivery complete |
| 200 | Previously committed request replay | Mark delivery complete |
| 400 | Invalid schema or fields | Correct configuration |
| 401 | Missing, invalid, expired, or revoked token | Stop retries; renew token |
| 409 | Event ID reused with different payload | Manual investigation |
| 413 | Payload too large | Review input |
| 415 | Unsupported content type | Correct request |
| 429 | Rate limited | Retry later |
| 500 / 503 | Server or dependency failure | Retry later if safely queued |

Do not return success before database commit.

Do not return raw message text, full references, or financial data unrelated to the submitted event.

## 13.4 Limits

Proposed defaults:

- Body limit: 16 KiB.
- Message text limit: 8,000 characters.
- Per-token rate: 30 requests per minute.
- Per-token daily accepted-delivery limit: 2,000.
- Browser token creation: 10 active tokens per user maximum.

Authenticated rate limits must use shared persisted state, not process-local memory.

Reject unauthenticated requests before expensive parsing. Platform-level abuse protection is separate from per-token application limits.

## 13.5 Other backend operations

### `manage-ingestion-token`

Authenticated function operations:

- Create.
- List metadata.
- Revoke.

### `reprocess-message`

Authenticated operation:

- Re-run a sanitized stored event with a specified supported parser version.
- Preserve old parse results.
- Never create duplicate spending.
- Never overwrite user corrections silently.

### Transaction mutation RPCs

- Create manual transaction.
- Update transaction with expected revision.
- Soft-delete transaction.
- Restore transaction.
- Resolve review item.
- Link refund.
- Confirm duplicate merge.

Use `expected_revision` to detect concurrent edits.

---

# 14. Parsing pipeline

## 14.1 Processing stages

1. Authenticate device token.
2. Validate payload and timestamp formats.
3. Enforce limits.
4. Generate request ID.
5. Calculate retry identity.
6. Sanitize financial identifiers.
7. Reject credential and OTP patterns.
8. Normalize text.
9. Select candidate parser.
10. Extract amount, direction, date, reference, merchant, and account.
11. Apply financial-event classification.
12. Evaluate confidence.
13. Detect transaction duplicates.
14. Commit event, delivery receipt, and resulting state atomically.
15. Return receipt.

Message text is untrusted input. Never execute it or interpret it as instructions.

## 14.2 Sanitization

- Retain at most the last four account/card digits when needed.
- Remove unnecessary balances from stored text.
- Do not persist OTPs.
- Avoid logging message bodies.
- Store reference hashes rather than full references where feasible.
- Preserve original text only in transient request memory.

Hashing a reference is pseudonymization, not proof that sensitive data has become harmless.

Sanitized message retention is a user-visible setting.

## 14.3 Parser output

Each parser returns:

- `parser_id`.
- `parser_version`.
- `event_kind`.
- `payment_state`: confirmed, pending, failed, unknown.
- `amount_minor`.
- `currency`.
- `merchant_candidates`.
- `account_candidates`.
- `occurred_at`.
- `date_precision`.
- `reference_hash`.
- `confidence_level`.
- `review_reasons`.
- `ignored_reason`.
- `evidence_flags`.

Do not return a guessed numeric amount when several plausible amounts exist.

## 14.4 Confidence rules

### High

- Tested template.
- Explicit successful debit/credit language.
- Unambiguous transaction amount.
- No contradictory state.
- Currency determined.
- Sufficient event-kind evidence.

Can create a confirmed transaction.

### Medium

- Clear debit but ambiguous merchant or event purpose.
- Several amount candidates.
- Missing context affecting classification.
- Possible duplicate.
- Ambiguous date.

Create review state as appropriate.

### Low

- Unknown template.
- Order-only message.
- Generic credit without clear type.
- Contradictory or malformed message.

Save review evidence; do not add confirmed spending.

Confidence is a rule-based label, not a statistical probability.

## 14.5 Date handling

Priority:

1. Explicit message transaction timestamp.
2. Explicit transaction date.
3. Actual message timestamp, if available.
4. Capture timestamp as a marked fallback.

Requirements:

- Store timestamp with timezone.
- Do not invent an exact time for date-only input.
- Keep server receipt time separate.
- Flag materially future transaction dates.
- Allow old events without assigning them to today's spending.
- User correction overrides the display/report date while preserving provenance.

## 14.6 Merchant rules

- Prefer tested exact and normalized alias matches.
- Treat regex rules as version-controlled code.
- Preserve unresolved merchant descriptors.
- Allow user-approved exact mappings.
- Never classify a payment gateway descriptor as a merchant without evidence.

---

# 15. Idempotency and duplicate detection

## 15.1 Layer 1: Exact request retries

Identity:

- Verified device.
- Stable client event ID.

Behavior:

- Same identity and same payload hash: return previous receipt.
- Same identity and different payload hash: return 409.
- Preserve event ID across retry attempts.
- Do not regenerate timestamps or body fields during a retry.

## 15.2 Layer 2: Strong transaction identity

Where reliable evidence exists, derive a dedupe key from:

- User.
- Institution or payment rail.
- Account context.
- Transaction reference.
- Event type.
- Relevant date context.

Do not assume references are globally unique forever.

A second source with the same strong identity attaches provenance to the canonical transaction.

Conflicting amounts or directions produce review, not silent merging.

## 15.3 Layer 3: Heuristic candidates

Candidate signals:

- Same amount and currency.
- Same account.
- Same merchant.
- Close transaction time.
- Similar message.
- Bank and merchant confirmation for one purchase.

Heuristic matches alone must not automatically delete or merge transactions.

Two identical-value Zepto purchases can be legitimate separate expenses.

## 15.4 Exact-message fingerprints

Use normalized-message fingerprints as supporting evidence.

If actual stable message time is available, identical message body, sender context, and message time can provide a stronger duplicate signal.

If it is unavailable, identical text within a time window is only a duplicate candidate. Do not collapse repeated genuine spending solely on message similarity.

## 15.5 Atomicity

The ingestion database operation must commit together:

- Delivery identity.
- Ingestion event.
- Canonical transaction or review item.
- Provenance links.
- Stored response.
- Token usage metadata.

Concurrent requests must not create two canonical records with the same strong dedupe identity.

If commit succeeds but the HTTP response is lost, the retry returns the committed result.

---

# 16. Apple Shortcuts implementation

## 16.1 Separate automation from transport

Create:

1. One reusable “Capture Finance Message” Shortcut.
2. One or more Message automations selecting relevant financial senders/content.
3. An optional “Retry Finance Captures” Shortcut.

This keeps endpoint and token configuration in one shared transport Shortcut.

Apple documents sender and content-based message triggers. Use narrow automation conditions rather than forwarding all messages. [S1]

## 16.2 Capture sequence

The shared Shortcut must:

1. Receive the automation input.
2. Extract message text.
3. Stop if text is empty.
4. Apply a defensive OTP/credential exclusion.
5. Get sender or configured rule label.
6. Get message time if available.
7. Generate one client event UUID.
8. Capture one timestamp.
9. Construct a JSON dictionary using native dictionary actions.
10. Send POST using Get Contents of URL.
11. Read the structured receipt.
12. Confirm the receipt event ID matches the submitted event ID.
13. Record success or make failure visible.

Do not interpolate raw SMS directly into a manually assembled JSON string.

The request mechanism is supported by Shortcuts' web API actions; integration behavior still requires device testing. [S2]

## 16.3 Reliability tiers

### MVP: Best-effort online capture

- Submit directly.
- Display understandable setup and failure status.
- Provide a manual resubmit path.
- Do not claim offline guarantees.

### Optional: Queue-first capture

Before sending:

- Persist an immutable envelope to a dedicated queue location.
- Preserve client event ID.
- Send that envelope.
- Remove or mark delivered only after matching success receipt.

A retry Shortcut processes pending envelopes.

**Release gate:** Queue storage, concurrent automation writes, locked-device access, and network-failure behavior must be demonstrated on the actual device.

If the available Shortcuts actions cannot implement this safely, defer the queue. Do not document unsupported try/catch or guaranteed retry behavior.

## 16.4 Security and privacy

- Never embed a privileged project key.
- Never include the token in the URL.
- Never show the token in failure notifications.
- Do not log complete messages.
- Do not share configured shortcuts with live credentials.
- Explain that forwarded financial text reaches Supabase.
- If using a local queue, explain where queued financial text is stored.

## 16.5 Setup wizard

The PWA provides:

1. Create device token.
2. Copy endpoint and token.
3. Configure shared Shortcut.
4. Configure sender/content automations.
5. Run synthetic test.
6. Confirm receipt in PWA.
7. Verify a real supported message.
8. Explain unknown-message review behavior.
9. Explain offline limitations.
10. Show revoke/rotate instructions.

---

# 17. PWA behavior

## 17.1 Installation and shell

Provide:

- Web app manifest.
- App name and short name.
- Standalone display mode.
- App icons.
- iPhone touch icon.
- Theme/background colors.
- Base-path-aware start URL and scope.
- Service-worker registration restricted to the application path.

## 17.2 Routing

Use hash routes:

- Dashboard.
- Transactions.
- Transaction detail.
- Review.
- Budgets.
- Accounts.
- Integration settings.
- Application settings.

Keep password recovery/callback processing separate from route parsing where required.

Test Auth callbacks on both the repository subpath and Home Screen installation.

## 17.3 Caching

Default:

- Precache static shell and versioned assets.
- Do not cache Supabase Auth responses in the service worker.
- Do not cache ingestion requests.
- Do not cache token-management responses.
- Do not cache raw financial messages.
- Financial data stays in memory unless persistent caching is explicitly enabled.

Optional recent-data cache:

- IndexedDB.
- Namespaced by environment, project, and user.
- Sanitized normalized records only.
- Purged on logout.
- Labeled with last-sync time.
- Not described as encrypted secure storage.

## 17.4 Offline behavior

MVP:

- App shell opens offline.
- Offline status is visible.
- Cached summaries are explicitly stale.
- User can draft a manual expense offline.
- Draft is stored with a stable UUID.
- Sync is attempted while the application is foregrounded and authenticated.
- Server confirmation replaces pending state.

Do not rely on background synchronization for correctness.

The PWA's manual-entry queue is separate from any Apple Shortcuts queue.

## 17.5 Service-worker updates

- Notify when an application update is available.
- Do not reload while an expense form has unsaved changes.
- Version static caches.
- Remove obsolete app caches.
- Never use a root-wide service-worker scope for a repository-path deployment.
- Ensure backend changes remain compatible with the previously deployed frontend.

---

# 18. UI specification

## 18.1 Dashboard

Components:

- Selected reporting month.
- Net spending.
- Gross expense and refund totals.
- Income total.
- Category breakdown.
- Top merchants.
- Budget progress.
- Review-item count.
- Last accepted capture.
- Coverage reminder: “Based on captured transactions.”

## 18.2 Transactions

- Mobile-first list.
- Amount, merchant, category, date.
- Expense/income/refund/transfer badge.
- Review and pending indicators.
- Filters.
- Cursor pagination.
- Search over sanitized merchant labels and notes.

## 18.3 Transaction detail

- Editable financial fields.
- Source evidence.
- Parser/version.
- Date precision.
- Refund links.
- Duplicate candidates.
- Correction history.
- Exclude/delete actions.

## 18.4 Review screen

Actions:

- Confirm expense.
- Confirm income.
- Confirm transfer.
- Link refund.
- Choose amount/date/account.
- Mark duplicate.
- Ignore.
- Add exact merchant mapping.

Review resolution and transaction mutation must be atomic.

## 18.5 Integration settings

- Device list.
- Token expiry.
- Last successful delivery.
- Last processing status.
- Local/production label.
- Synthetic test instructions.
- Revocation.
- Shortcut setup guide.

“Last successful delivery” must not be labeled as evidence that every SMS was captured.

## 18.6 Accessibility

- Comfortable touch targets.
- Visible keyboard focus.
- Screen-reader labels.
- Sufficient contrast.
- No color-only meaning.
- Clear form errors.
- Respect iPhone safe areas.
- Support system text scaling.

---

# 19. Reporting rules

## 19.1 Included records

Reports include only:

- Confirmed transactions.
- Non-deleted transactions.
- Transactions not explicitly excluded.

Review items and pending manual drafts do not enter confirmed totals.

## 19.2 Net spending

For a reporting period:

    Net spending = confirmed expenses - confirmed refunds

Transfers are excluded.

## 19.3 Refund attribution

Default:

- Refund reduces spending in the period the refund occurred.
- A linked refund uses the original expense's category.
- An unlinked refund remains unallocated until resolved.

Historical restatement of the purchase month is not the default.

## 19.4 Time boundaries

- Convert reporting-month boundaries from the user's timezone to UTC.
- Query using half-open ranges: start inclusive, next-month start exclusive.
- Do not assume all timezones have fixed offsets.
- Display date precision where fallback dates affect interpretation.

## 19.5 Currency

MVP supports INR primarily.

If other currencies are entered:

- Show separate totals per currency.
- Do not sum currencies together.
- Do not perform exchange-rate conversion.

## 19.6 Aggregation security

Prefer authenticated SQL aggregation RPCs under user authorization.

If using views, ensure they do not bypass intended per-user access controls.

Avoid downloading the entire transaction history to calculate each dashboard.

---

# 20. Deployment and CI/CD

## 20.1 Repository layout

    finance-tracker/
      app/
        src/
          components/
          features/
          services/
          storage/
          config/
          styles/
        public/
        tests/
      packages/
        domain/
        message-parser/
      supabase/
        config.toml
        migrations/
        functions/
          ingest-message/
          manage-ingestion-token/
          reprocess-message/
        tests/
        seed.sql
      fixtures/
        synthetic-messages/
      docs/
        local-development.md
        shortcut-setup.md
        operations.md
        parser-authoring.md
      .github/
        workflows/

Parser and domain packages must contain no privileged credentials and no dependency on browser-only APIs.

## 20.2 Pull-request pipeline

Run:

1. Dependency installation from lockfile.
2. Type checking.
3. Linting.
4. Parser unit tests.
5. Domain calculation tests.
6. Local Supabase startup.
7. Migration application.
8. RLS and database integration tests.
9. Edge Function integration tests.
10. Frontend production build.
11. Browser smoke tests.
12. Secret scanning.
13. Check that production artifacts contain no local backend configuration.

Pull requests must not receive production credentials.

## 20.3 Production deployment

Require manual approval for backend-changing releases.

Sequence:

1. Complete CI.
2. Apply backward-compatible database migrations.
3. Deploy compatible Edge Functions.
4. Run backend smoke tests.
5. Build frontend with hosted public configuration.
6. Publish static build artifact to GitHub Pages.
7. Verify frontend and synthetic ingestion.
8. Monitor errors.

Database changes are separate from GitHub Pages deployment.

## 20.4 Deployment credentials

GitHub Actions may require:

- Supabase management access token.
- Hosted project identifier.
- Database credential for approved migration tooling.
- GitHub Pages deployment permissions.

Keep all privileged values in protected CI secrets.

Never expose them through `VITE_` variables.

## 20.5 GitHub Pages base path

For a repository project site:

- Base path is the repository path.
- All app assets use that base.
- Manifest scope/start URL use that base.
- Service worker lives within that base.
- Auth return path points to that deployment.

For a root user site, use `/`.

Vite documents the GitHub Pages base-path distinction. [S9]

## 20.6 Rollback

Frontend:

- Redeploy the previous known-good static artifact.

Edge Functions:

- Redeploy previous function version if database-compatible.

Database:

- Prefer forward corrective migrations.
- Do not assume destructive migrations can be rolled back without restoring data.
- Export before destructive operations.
- Use expand-and-contract schema changes.

---

# 21. Testing strategy

## 21.1 Parser fixtures

Only sanitized or synthetic fixtures may be committed.

Each fixture includes:

- Sender context.
- Message text.
- Expected event kind.
- Expected amount.
- Expected currency.
- Expected merchant/account evidence.
- Expected date precision.
- Expected status.
- Expected review reasons.

Required cases:

- Successful debit.
- Successful credit.
- Failed payment.
- Pending payment.
- Order without confirmed payment.
- Credit-card repayment.
- Cashback.
- Partial refund.
- Repeated delivery.
- Two legitimate same-value purchases.
- Several amounts in one message.
- Balance amount larger than transaction amount.
- OTP message.
- Unknown merchant.
- Unknown account.
- Currency ambiguity.
- Missing sender.
- Missing message timestamp.
- Malformed Unicode.
- Oversized payload.
- Future or ambiguous date.

## 21.2 API tests

- Valid token.
- Missing token.
- Revoked token.
- Expired token.
- Device mismatch.
- Missing/invalid idempotency key.
- Same request retry.
- Same event ID with changed body.
- Rate limit.
- Database timeout.
- Commit followed by simulated lost response.
- Concurrent submissions.
- Invalid JSON.
- Excessive payload size.
- No secret/body logging.

## 21.3 Database security tests

- User A cannot read User B's records.
- User A cannot mutate User B's records.
- Cross-user account/category/refund links fail.
- Anonymous reads fail.
- Browser cannot read token hashes.
- Browser cannot call privileged ingestion RPC.
- Browser cannot rewrite ingestion evidence.
- Transaction ownership cannot be changed.
- Dashboard RPC returns only the current user's aggregates.

## 21.4 Environment tests

- Local frontend writes only to local Supabase.
- Production build rejects localhost.
- Invalid configuration fails closed.
- Production key is not used by CI.
- Local test shortcut does not touch production.
- GitHub Pages subpath assets load correctly.
- Auth recovery works on deployed path.

## 21.5 Actual iPhone acceptance tests

Test and record device model and iOS version:

- Automation input includes message text.
- Sender behavior is understood.
- Message-time availability is understood.
- Run-without-confirmation behavior works where configured.
- First-run network permissions are completed.
- Locked-device behavior.
- Wi-Fi and mobile-data behavior.
- Offline and timeout behavior.
- Two captures arriving close together.
- Revoked token behavior.
- Home Screen installation.
- PWA update behavior.
- Queue storage/retry behavior if that feature ships.

Desktop browser tests do not replace these tests.

---

# 22. Observability and operations

## 22.1 Structured logs

Log:

- Request ID.
- Function name.
- Parser ID/version.
- Status and reason code.
- Duration.
- Database outcome.
- Non-sensitive error category.

Never log:

- Ingestion token.
- Auth JWT.
- Full message body.
- Full bank/card identifier.
- Password or OTP.

## 22.2 Operational metrics

Track:

- Accepted deliveries.
- Confirmed events.
- Review events.
- Ignored events.
- Duplicate receipts.
- Parse failures.
- Database failures.
- Rate-limit events.
- Open review count.
- Last accepted capture per device.

## 22.3 Diagnostic screen

Show:

- Application environment.
- Build ID.
- Backend availability.
- Last frontend synchronization.
- Last ingestion receipt.
- Token expiry.
- Unresolved review count.

Do not reveal privileged runtime configuration.

## 22.4 Retention

Proposed defaults:

- Normalized transactions: retained until user deletion.
- Sanitized message text: 30 days.
- Delivery receipts: 90 days.
- Sanitized parse metadata: retained with transaction provenance.
- Audit metadata: retained while transaction exists.
- Failed queue envelopes: user-managed and deleted after successful receipt.

When sanitized message text is deleted, reprocessing may no longer be possible. The UI must explain this.

Retention maintenance should use an approved scheduled job or documented operator action, not depend on the PWA being open.

## 22.5 Backup and restoration

MVP:

- Regular manual JSON export.
- Export before destructive migration.
- Document restoration from application JSON.
- Test import into local Supabase using a sanitized backup.

Application export is not a full Supabase disaster-recovery backup. It does not restore Auth credentials, privileged keys, or all backend operational state.

## 22.6 Free-tier operations

- Monitor database and function usage.
- Keep payloads small.
- Do not store receipt attachments in MVP.
- Review unknown-parser growth.
- Expect backend unavailability if a free project is paused.
- Do not promise service availability equivalent to a paid production platform. [S11]

---

# 23. Non-functional requirements

| Area | Proposed requirement |
|---|---|
| Integrity | No duplicate canonical transaction for the same strong identity |
| Security | Every exposed user-data table protected by RLS and reviewed grants |
| Durability | Successful ingestion receipt only after commit |
| Performance | Warm ingestion p95 target below 3 seconds under personal-use load |
| UI | Dashboard usable within 3 seconds on a normal mobile connection, measured after implementation |
| Scale | Support at least 50,000 transactions for one user with pagination |
| Privacy | No sensitive messages or credentials in public artifacts/logs |
| Availability | Best effort within chosen free-tier constraints |
| Compatibility | Current supported iPhone Safari target recorded at release |
| Portability | Transactions exportable without vendor-specific application code |
| Maintainability | Parser versions and migrations committed to source control |
| Cost | No paid dependency required for MVP |

Performance values are engineering targets, not platform guarantees.

---

# 24. Release acceptance criteria

The MVP is ready only when:

1. A synthetic SMS forwarded from the actual iPhone creates the expected record.
2. A supported real message is parsed correctly.
3. A retry returns the same committed receipt.
4. Concurrent duplicate submissions create one canonical transaction.
5. Two legitimate same-value purchases remain distinct.
6. Credit-card repayment does not enter expense totals.
7. Partial refunds affect the correct totals.
8. Unknown templates create review items.
9. OTP messages are rejected without persisted OTP text.
10. Token revocation stops ingestion.
11. User A cannot access User B's test data.
12. Local development cannot silently write to production.
13. Production GitHub Pages assets work under the repository path.
14. Auth and password recovery work in deployed and Home Screen contexts.
15. Logout clears financial caches.
16. Offline behavior is accurately labeled.
17. Export and restore are demonstrated.
18. No privileged key or real SMS appears in repository/build artifacts.
19. Automation limitations are documented.
20. Free-tier outage behavior is visible and understandable.

---

# 25. Implementation sequence

## Milestone 0: Validate the iPhone integration

Deliver:

- Minimal ingestion function.
- Device-token validation.
- Synthetic receipt storage.
- Working shared Shortcut.
- Real-device behavior report.

**Gate:** Confirm that Message automation supplies usable text and can call the endpoint under the desired operating conditions.

Do this before building the complete dashboard.

## Milestone 1: Backend foundation

Deliver:

- Migrations.
- Accounts/categories/transactions.
- Auth setup.
- RLS and mutation RPCs.
- Token management.
- Local developer workflow.

## Milestone 2: Parsing and ingestion

Deliver:

- Bank/payment-template parsers based on sanitized examples.
- Merchant mappings.
- Financial-event classification.
- Retry idempotency.
- Strong deduplication.
- Review queue.
- Parser fixtures.

## Milestone 3: PWA core

Deliver:

- Login.
- Dashboard.
- Transaction list/detail.
- Manual entry.
- Review resolution.
- Integration settings.
- Installable shell.

## Milestone 4: Reliability and deployment

Deliver:

- GitHub Pages workflow.
- Hosted migrations/function deployment.
- Subpath/Auth testing.
- Export/restore.
- Logging and diagnostics.
- Actual iPhone acceptance tests.

## Milestone 5: Optional improvements

Only after the capture path is proven:

- Shortcut local retry queue.
- CSV import.
- Budgets.
- Additional message templates.
- User-approved merchant mappings.
- Optional persistent recent-data cache.

---

# 26. Key risks and mitigations

| Risk | Consequence | Mitigation |
|---|---|---|
| Merchant sends no usable SMS | Missing expenses | Manual/CSV fallback; honest coverage label |
| Bank message omits merchant | Unknown categorization | Review and user-approved mapping |
| Automation misses or fails | Missing capture | Diagnostic receipts; tested retry path |
| Shortcut token leaks | Unauthorized submissions | Scoped token, expiry, revocation, limits |
| Parser chooses balance instead of amount | Incorrect spending | Template fixtures and ambiguity review |
| CRED repayment counted as expense | Double counting | Transfer classification |
| Bank and merchant messages overlap | Duplicate spending | Strong identity plus review candidates |
| Same-value genuine purchases | Lost spending if over-deduplicated | No heuristic-only automatic merge |
| Free backend pauses | Capture unavailable | Visible failure; recovery documentation |
| Local build points to production | Test-data contamination | Fail-closed environment validation |
| Public repository exposes financial data | Privacy breach | Synthetic fixtures and secret scanning |
| Browser storage is cleared | Pending local data lost | Server as source of truth; backup/export |
| Destructive migration | Data loss | Approved migrations and pre-change export |

---

# 27. Decisions to confirm before implementation

Defaults below allow work to start without redesign:

1. **Currency:** INR.
2. **Reporting timezone:** Asia/Kolkata.
3. **Auth:** One administratively provisioned email/password user.
4. **MVP offline capture:** Best-effort online SMS forwarding.
5. **Shortcut queue:** Optional, gated by real-device proof.
6. **Message retention:** Sanitized text for 30 days.
7. **Transfer model:** One transfer record; no account-balance claims.
8. **Refund reporting:** Refund occurrence month.
9. **Production hosting:** GitHub Pages public repository if using GitHub Free.
10. **Parser development:** Begin with one bank template, then expand.
11. **Unknown merchant:** Review or Uncategorized, never guessed.
12. **Persistent financial cache:** Off by default.

---

# 28. Source register

Platform references used by this specification:

- **S1:** Apple Shortcuts — Communication triggers.
- **S2:** Apple Shortcuts — Web API requests / Get Contents of URL.
- **S3:** Supabase — Local development and CLI.
- **S4:** Supabase — Row Level Security.
- **S5:** Supabase — API keys.
- **S6:** Supabase — Edge Function authorization headers and JWT configuration.
- **S7:** GitHub — GitHub Pages availability and hosting.
- **S8:** Vite — Environment variables and modes.
- **S9:** Vite — Static deployment and GitHub Pages base path.
- **S10:** Service-worker secure-context documentation.
- **S11:** Supabase — Free project pausing.

The requirements, schemas, limits, milestones, and performance targets in this document are proposed application design decisions unless explicitly identified as platform facts.
