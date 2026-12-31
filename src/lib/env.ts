import { z } from "zod";

// Server-side environment variables, checked once with clear errors.
// These are the ones every page needs. A feature's own keys get their own
// group below, so a missing one breaks that feature with a clear error, not
// the whole site (login included).
const serverEnvSchema = z.object({
  SUPABASE_URL: z.url(),
  // Catches pasting the publishable key (or a legacy JWT) by mistake.
  SUPABASE_SECRET_KEY: z.string().startsWith("sb_secret_"),
  // Used only by our server for staff login (Supabase Auth). Not a secret,
  // but Mihak never sends it to the browser either.
  SUPABASE_PUBLISHABLE_KEY: z.string().startsWith("sb_publishable_"),
});

// ID upload: encrypting the photo.
const idUploadEnvSchema = z.object({
  // 32 random bytes as base64 (see .env.example for the command). Losing it
  // means the stored ID photos can never be opened again.
  ID_IMAGE_KEY: z
    .base64()
    .transform((v) => Buffer.from(v, "base64"))
    .refine((b) => b.length === 32),
});

// AI watcher (Napster). Optional: without it every check still works and the
// AI review is recorded as failed "not_configured".
const aiEnvSchema = z.object({
  NAPSTER_API_KEY: z.string().min(20),
  NAPSTER_AGENT_ID: z.string().min(3),
});

// Alerts to the compliance officer. Optional, like the AI. The email holds a
// link only, never customer details.
const alertEnvSchema = z.object({
  RESEND_API_KEY: z.string().startsWith("re_"),
  ALERT_EMAIL: z.email(),
  APP_URL: z.url(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type IdUploadEnv = z.infer<typeof idUploadEnvSchema>;

type EnvSource = Record<string, string | undefined>;

// Pure so tests can pass fake values. Error text names variables only:
// secrets must never end up in logs, even when they are wrong.
export const parseServerEnv = (source: EnvSource) => parseEnv(serverEnvSchema, source);
export const parseIdUploadEnv = (source: EnvSource) => parseEnv(idUploadEnvSchema, source);
export const parseAiEnv = (source: EnvSource) => parseEnv(aiEnvSchema, source);
export const parseAlertEnv = (source: EnvSource) => parseEnv(alertEnvSchema, source);

function parseEnv<S extends z.ZodType>(schema: S, source: EnvSource): z.output<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((i) => i.path.join(".")))];
    throw new Error(
      `Missing or invalid environment variables: ${names.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return result.data;
}

let cached: ServerEnv | undefined;

// Parsed on first use, not at import, so `next build` and tests don't need
// real secrets just to load a module.
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

let cachedIdUpload: IdUploadEnv | undefined;

export function idUploadEnv(): IdUploadEnv {
  cachedIdUpload ??= parseIdUploadEnv(process.env);
  return cachedIdUpload;
}

// Null when not set up, so callers can carry on without the AI or alerts.
export function aiEnv(): z.infer<typeof aiEnvSchema> | null {
  return optional(() => parseAiEnv(process.env));
}

export function alertEnv(): z.infer<typeof alertEnvSchema> | null {
  return optional(() => parseAlertEnv(process.env));
}

function optional<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}
