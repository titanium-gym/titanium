// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const { createClient } = vi.hoisted(() => ({
  createClient: vi.fn(() => ({ real: true })),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/supabase-mock", () => ({
  createMockSupabaseClient: () => ({ mock: true }),
}));

import { getSupabaseClient } from "@/lib/supabase";

describe("getSupabaseClient", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    createClient.mockClear();
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
  });

  it("serves the mock client outside production when SUPABASE_MOCK=true", () => {
    vi.stubEnv("SUPABASE_MOCK", "true");
    vi.stubEnv("NODE_ENV", "test");

    expect(getSupabaseClient()).toEqual({ mock: true });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("ignores SUPABASE_MOCK in production", () => {
    vi.stubEnv("SUPABASE_MOCK", "true");
    vi.stubEnv("NODE_ENV", "production");

    expect(getSupabaseClient()).toEqual({ real: true });
    expect(createClient).toHaveBeenCalledOnce();
  });
});
