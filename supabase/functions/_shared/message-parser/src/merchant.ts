import { normalizeDescriptor } from './extract.ts';

export interface MerchantAlias {
  id: string;
  merchant_id: string;
  user_id: string | null;
  match_type: 'exact' | 'normalized_exact' | 'regex';
  pattern: string;
  priority: number;
}

export interface MerchantMatch {
  merchant_id: string;
  alias_id: string;
  descriptor: string;
  match_type: MerchantAlias['match_type'];
}

/**
 * Resolve descriptors against aliases (TRD §14.6).
 * Order: user aliases before global, then priority (desc), then exact > normalized > regex.
 * Regex aliases are developer-maintained only; user aliases are normalized-exact.
 */
export function matchMerchant(descriptors: string[], aliases: MerchantAlias[]): MerchantMatch | null {
  const typeRank = { exact: 0, normalized_exact: 1, regex: 2 } as const;
  const sorted = [...aliases].sort(
    (a, b) =>
      Number(b.user_id !== null) - Number(a.user_id !== null) ||
      b.priority - a.priority ||
      typeRank[a.match_type] - typeRank[b.match_type],
  );
  for (const alias of sorted) {
    for (const d of descriptors) {
      let ok = false;
      if (alias.match_type === 'exact') ok = d === alias.pattern;
      else if (alias.match_type === 'normalized_exact') {
        const n = normalizeDescriptor(d);
        ok = n.length > 0 && n === normalizeDescriptor(alias.pattern);
      } else if (alias.user_id === null) {
        try {
          ok = new RegExp(alias.pattern, 'i').test(d);
        } catch {
          ok = false;
        }
      }
      if (ok) return { merchant_id: alias.merchant_id, alias_id: alias.id, descriptor: d, match_type: alias.match_type };
    }
  }
  return null;
}
