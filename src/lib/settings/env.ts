/**
 * Reads an environment variable at call time.
 *
 * Next.js replaces `process.env.NEXT_PUBLIC_X` with its build-time value
 * everywhere it appears literally, even in server code. A lookup by a
 * variable name is never replaced, so values saved in Admin → Settings
 * (which are applied to process.env at runtime) take effect.
 */
export function readEnv(name: string): string {
  const env = process.env;
  return env[name]?.trim() ?? "";
}
