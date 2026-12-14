# Parser authoring

The parser (`packages/message-parser`) is deterministic TypeScript with Web Crypto only, so the same code runs in Vitest, the browser and Deno.

## Pipeline
`sanitizeMessage` (Unicode repair, mask long IDs to last 4, redact balances) → `isCredentialMessage` (OTP rejection — requires a presented code, so "never share your OTP" warnings don't reject real alerts) → extract amounts (balance/limit roles excluded), date (tz-aware), accounts, reference, merchant descriptors → classify → confidence.

Only **high** confidence (tested template + confirmed state + single amount + known kind + no review reasons) becomes a confirmed transaction. Everything else is review or ignored.

## Adding a template
1. Collect a **real message, sanitize it by hand** (fake names, numbers, references), and add it to `fixtures/synthetic-messages/messages.json` with expectations. Never commit real SMS.
2. Add a `Template` in `src/parse.ts` (`TEMPLATES`, ordered most specific first).
3. If behaviour changes for existing messages, bump `PARSER_VERSION` and add it to `SUPPORTED_PARSER_VERSIONS`.
4. `pnpm --filter @ft/message-parser test`, then `pnpm sync:shared`.

## Merchant aliases
Global aliases are added by migration from sanitized evidence (`normalized_exact` preferred; `regex` is developer-only). Users add exact mappings from the Review screen. Payment-gateway descriptors are never treated as merchants without a mapping. CRED is a platform: an unexplained debit to it goes to review.

## Never
Guess between several amounts · treat every credit as income or refund · store OTPs or full card/account numbers · log message bodies.
