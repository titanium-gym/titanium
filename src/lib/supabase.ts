import "server-only";
import { createClient } from "@supabase/supabase-js";
import { createMockSupabaseClient } from "./supabase-mock";

export function getSupabaseClient() {
  // Test-only: never serve mock data in production.
  if (
    process.env.SUPABASE_MOCK === "true" &&
    process.env.NODE_ENV !== "production"
  ) {
    return createMockSupabaseClient();
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error("Missing SUPABASE_URL");
  if (!key) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export type Member = {
  id: number;
  full_name: string;
  fee_amount: number;
  paid_at: string;
  /** NULL for a bono, which never expires. */
  expires_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type Payment = {
  id: number;
  member_id: number | null;
  fee_amount: number;
  paid_at: string;
  /** NULL for a bono, which never expires. */
  expires_at: string | null;
  created_at: string;
};

