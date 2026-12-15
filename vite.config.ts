import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { Plugin } from "vite";
import { getSupabasePublicConfig } from "./src/lib/supabase-config.ts";

const validateSupabaseBuildConfig: Plugin = {
  name: "validate-supabase-public-build-config",
  configResolved(config) {
    if (config.command === "build" && config.mode === "production") {
      getSupabasePublicConfig(
        config.env["VITE_SUPABASE_URL"],
        config.env["VITE_SUPABASE_ANON_KEY"],
        { production: true },
      );
    }
  },
};

const nitro = {
  preset: "cloudflare_module",
  compatibilityDate: "2025-07-13",
  cloudflare: {
    deployConfig: true,
    nodeCompat: true,
  },
};

export default defineConfig({
  vite: {
    plugins: [validateSupabaseBuildConfig],
  },
  nitro,
});
