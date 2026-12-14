import { validateBuildEnv, type AppConfig } from './validate';

declare const __BUILD_ID__: string;

const result = validateBuildEnv(import.meta.env as unknown as Record<string, string>);
export const configErrors: string[] = result.ok ? [] : result.errors;
export const config: AppConfig | null = result.ok ? { ...result.config, buildId: result.config.buildId ?? __BUILD_ID__ } : null;

/** Stable namespace for any local storage: environment + project + user (TRD FR-AUTH-06). */
export function cacheNamespace(userId: string): string {
  if (!config) throw new Error('invalid config');
  const project = new URL(config.supabaseUrl).host;
  return `ft:${config.appEnv}:${project}:${userId}`;
}
