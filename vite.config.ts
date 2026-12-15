import { defineConfig } from "@lovable.dev/vite-tanstack-config";

const nitro = {
  preset: "cloudflare_module",
  compatibilityDate: "2025-07-13",
  cloudflare: {
    deployConfig: true,
    nodeCompat: true,
  },
};

export default defineConfig({
  nitro,
});
