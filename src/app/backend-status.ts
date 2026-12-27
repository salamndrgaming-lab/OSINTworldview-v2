/**
 * Tells the user when the data backend is down, so empty panels are not read
 * as "nothing is happening".
 */
const CHECK_EVERY_MS = 5 * 60_000;
const BANNER_ID = 'backendStatusBanner';

export function isBackendDown(status: number, body: unknown): boolean {
  if ((body as { status?: string } | null)?.status === 'REDIS_DOWN') return true;
  // /api/health answers 503 with a JSON status when some feeds are merely empty.
  return status >= 500 && !(body as { status?: string } | null)?.status;
}

function setBanner(visible: boolean): void {
  const existing = document.getElementById(BANNER_ID);
  if (!visible) { existing?.remove(); return; }
  if (existing) return;
  const el = document.createElement('div');
  el.id = BANNER_ID;
  el.setAttribute('role', 'status');
  el.textContent = 'Live data is unavailable right now. Panels may be empty or out of date, and quiet panels do not mean all is calm.';
  el.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9000;max-width:min(640px,calc(100vw - 32px));padding:10px 16px;border-radius:6px;background:#5c1a1a;color:#fff;font-size:13px;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4)';
  document.body.appendChild(el);
}

async function check(): Promise<void> {
  try {
    const resp = await fetch('/api/health?compact=1', { signal: AbortSignal.timeout(12_000) });
    setBanner(isBackendDown(resp.status, await resp.json().catch(() => null)));
  } catch {
    // Offline or blocked by the browser: the app has its own offline handling.
  }
}

export function startBackendStatus(): () => void {
  void check();
  const timer = setInterval(() => void check(), CHECK_EVERY_MS);
  return () => clearInterval(timer);
}
