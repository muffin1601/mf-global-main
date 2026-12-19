import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { resolveSupabaseProject } from "@/lib/supabase/project";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  // Same project selection as every other server path. A misconfigured Mumbai selection throws (fail loudly)
  // instead of quietly serving sessions from the wrong project.
  const { url, publishableKey: key } = resolveSupabaseProject();
  if (!url || !key) return response;
  // Anonymous traffic (public site APIs: careers, blogs, contact) carries no Supabase session cookie, so there
  // is nothing to refresh. Skipping avoids a network round trip to Supabase on every public request.
  if (!request.cookies.getAll().some((cookie) => cookie.name.startsWith("sb-"))) return response;
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (values) => {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  await supabase.auth.getUser();
  return response;
}

export const config = { matcher: ["/crm/:path*", "/auth/:path*", "/api/:path*"] };
