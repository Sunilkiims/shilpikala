/**
 * Runs once when a server process starts (Next.js instrumentation hook).
 * Lays the settings saved in Admin → Settings over process.env before the
 * first request is handled, then keeps them refreshed.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { loadSettingsIntoEnv, startSettingsRefresh } = await import("@/lib/settings/store");
  try {
    await loadSettingsIntoEnv();
  } catch (error) {
    // Never stop the store from starting: the .env values still apply.
    console.warn("[settings] Could not load admin settings at start-up:", (error as Error).message);
  }
  startSettingsRefresh();
}
