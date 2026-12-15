export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

const PLACEHOLDER_PATTERN =
  /placeholder|example|your[-_ ]?(?:project|supabase|anon|key)|replace[-_ ]?me|<[^>]*>/i;

export function getSupabasePublicConfig(
  urlValue: string | undefined,
  anonKeyValue: string | undefined,
  options: { production?: boolean } = {},
): SupabasePublicConfig {
  const url = urlValue?.trim() || "";
  const anonKey = anonKeyValue?.trim() || "";
  const errors: string[] = [];

  if (!url) {
    errors.push("VITE_SUPABASE_URL is missing");
  } else {
    let parsedUrl: URL | undefined;
    try {
      parsedUrl = new URL(url);
    } catch {
      errors.push("VITE_SUPABASE_URL must be an absolute URL");
    }

    if (parsedUrl) {
      const isLocalhost =
        parsedUrl.hostname === "localhost" ||
        parsedUrl.hostname === "127.0.0.1" ||
        parsedUrl.hostname === "[::1]";
      if (
        parsedUrl.protocol !== "https:" &&
        !(parsedUrl.protocol === "http:" && isLocalhost && !options.production)
      ) {
        errors.push("VITE_SUPABASE_URL must use HTTPS outside local development");
      }
    }

    if (PLACEHOLDER_PATTERN.test(url)) {
      errors.push("VITE_SUPABASE_URL contains a placeholder value");
    }
  }

  if (!anonKey) {
    errors.push("VITE_SUPABASE_ANON_KEY is missing");
  } else if (PLACEHOLDER_PATTERN.test(anonKey)) {
    errors.push("VITE_SUPABASE_ANON_KEY contains a placeholder value");
  }

  if (errors.length > 0) {
    const location = options.production
      ? "Cloudflare Workers Builds > Settings > Build > Build variables and secrets"
      : "your local .env file";
    throw new Error(
      `Invalid Supabase public configuration: ${errors.join("; ")}. Set real ` +
        `VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY values in ${location}. ` +
        "Server-only secrets must never use a VITE_ variable.",
    );
  }

  return { url, anonKey };
}
