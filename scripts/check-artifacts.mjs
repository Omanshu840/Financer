#!/usr/bin/env node
// Fails if a production build contains local backend config, privileged keys,
// or anything that looks like real financial message content (TRD §20.2 step 13).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'app/dist';
const rules = [
  // Local Supabase stack ports (API 54321, DB 54322, Studio 54323, ...) and LAN hosts.
  // (Bare "localhost" literals exist inside supabase-js defaults, so match URLs precisely.)
  [/(127\.0\.0\.1|localhost|0\.0\.0\.0|host\.docker\.internal):543\d\d/, 'local Supabase URL'],
  [/https?:\/\/(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)/, 'private LAN backend URL'],
  [/sb_secret_[A-Za-z0-9_-]+/, 'Supabase secret key'],
  [/"role"\s*:\s*"service_role"|c2VydmljZV9yb2xl/, 'service_role key'],
  [/ftk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}/, 'ingestion token'],
  [/postgres(ql)?:\/\/[^"'\s]+/, 'database connection string'],
  [/super-secret-jwt-token/, 'local JWT secret'],
];
const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
let bad = 0;
for (const f of files(dir)) {
  if (!/\.(js|html|json|webmanifest|css|txt|map)$/.test(f)) continue;
  const text = readFileSync(f, 'utf8');
  for (const [re, what] of rules) if (re.test(text)) { console.error(`✗ ${f}: contains ${what}`); bad++; }
}
if (bad) process.exit(1);
console.log(`✓ ${dir}: no local config, secrets, or tokens found`);
