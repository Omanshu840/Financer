#!/usr/bin/env node
// Copies the pure-TS domain + parser packages into supabase/functions/_shared so
// Edge Functions (Deno) bundle exactly the same parser the tests exercise.
// `--check` fails if the copy is stale (used in CI).
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pairs = [
  ['packages/domain/src', 'supabase/functions/_shared/domain/src'],
  ['packages/message-parser/src', 'supabase/functions/_shared/message-parser/src'],
];
const check = process.argv.includes('--check');

function list(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? list(p) : [p];
  });
}

let stale = false;
for (const [src, dst] of pairs) {
  const s = join(root, src);
  const d = join(root, dst);
  if (check) {
    const a = list(s).map((f) => relative(s, f)).sort();
    const b = list(d).map((f) => relative(d, f)).sort();
    if (a.join() !== b.join() || a.some((f) => readFileSync(join(s, f), 'utf8') !== readFileSync(join(d, f), 'utf8'))) {
      console.error(`stale: ${dst} differs from ${src}. Run "pnpm sync:shared".`);
      stale = true;
    }
  } else {
    rmSync(d, { recursive: true, force: true });
    cpSync(s, d, { recursive: true });
    console.log(`synced ${src} -> ${dst}`);
  }
}
if (stale) process.exit(1);
