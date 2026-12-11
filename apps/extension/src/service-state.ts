/**
 * Tells "never set up" apart from "set up, but the local service is not running".
 * The background worker records the first valid health reply in chrome.storage.local;
 * the popup reads it only when the service cannot be reached.
 */
export const SERVICE_REACHED_KEY = 'serviceReachedAt';
export const START_COMMAND = 'npm start';

export type ServiceState = 'ready' | 'needs-provider' | 'stopped' | 'not-set-up';
export interface Health { ok?: boolean; provider?: { configured?: boolean; kind?: string; name?: string; model?: string } }

type Area = Pick<chrome.storage.StorageArea, 'get' | 'set'>;

/** `health` is undefined when the service could not be reached at all; any reply means it is running. */
export function serviceState(health: Health | undefined, reachedBefore: boolean): ServiceState {
  if (health) return health.ok === true && health.provider?.configured === true ? 'ready' : 'needs-provider';
  return reachedBefore ? 'stopped' : 'not-set-up';
}

export async function hasReachedService(area: Area | undefined): Promise<boolean> {
  if (!area) return false;
  try { return typeof (await area.get(SERVICE_REACHED_KEY))[SERVICE_REACHED_KEY] === 'number'; }
  catch { return false; }
}

export async function rememberServiceReached(area: Area | undefined, now = Date.now()): Promise<void> {
  await area?.set({ [SERVICE_REACHED_KEY]: now });
}

/** `http://127.0.0.1:8787` → `127.0.0.1:8787`, for messages. */
export function serviceHost(backendUrl: string): string {
  try { return new URL(backendUrl).host || backendUrl; }
  catch { return backendUrl; }
}
