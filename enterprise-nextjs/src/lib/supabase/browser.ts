"use client";

import { createBrowserClient } from "@supabase/ssr";

/**
 * The browser never decides which Supabase project to use. A server component resolves it (see
 * src/lib/supabase/project.ts) and passes this public config down as a prop. Contains no secrets.
 */
export interface BrowserSupabaseConfig { url: string; publishableKey: string }

export function createSupabaseBrowserClient(config: BrowserSupabaseConfig) {
  return createBrowserClient(config.url, config.publishableKey);
}
