import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config/env';

let client: SupabaseClient | null = null;

/** Browser client using the publishable key only. RLS is the authorization boundary. */
export function supabase(): SupabaseClient {
  if (!config) throw new Error('Configuration invalid');
  if (!client) {
    client = createClient(config.supabaseUrl, config.supabaseKey, {
      auth: {
        // PKCE puts the auth code in the query string (?code=), keeping it
        // separate from our hash-based routes.
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true,
        storageKey: `ft-auth:${config.appEnv}:${new URL(config.supabaseUrl).host}`,
      },
    });
  }
  return client;
}
