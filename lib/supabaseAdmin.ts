import { createClient } from "@supabase/supabase-js";

// Reading the module during a Next.js build must not construct an admin
// client. Preview may intentionally have no production credentials.
function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url?.trim() || !serviceRoleKey?.trim()) {
    throw new Error("Supabase admin configuration is unavailable.");
  }

  return createClient(url, serviceRoleKey);
}

type AdminClient = ReturnType<typeof createAdminClient>;

let adminClient: AdminClient | undefined;

export function hasSupabaseAdminConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

export function getSupabaseAdmin(): AdminClient {
  if (!adminClient) {
    adminClient = createAdminClient();
  }
  return adminClient;
}

// Compatibility with existing server routes that import supabaseAdmin and
// call .from(), .rpc(), .auth, .storage, etc. Client methods must retain
// their original receiver (this). Missing credentials fail closed.
export const supabaseAdmin: AdminClient = new Proxy({} as AdminClient, {
  get(_target, property) {
    const client = getSupabaseAdmin();
    const value = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
