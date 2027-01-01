/**
 * Browser features that make a web game behave on a phone. Each one is missing
 * somewhere (an iPhone has no page full screen), so every call may do nothing.
 */
export const isTouchDevice = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

/** Hide the browser bars and turn to landscape. Needs a tap to be allowed. */
export async function enterFullScreen(): Promise<void> {
  if (!isTouchDevice() || document.fullscreenElement) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (to: "landscape") => Promise<void>;
    };
    await orientation.lock?.("landscape");
  } catch {
    // Refused or unsupported: the game runs in the page as it is.
  }
}

export function leaveFullScreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

/** Keep the screen on. Returns the release. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let over = false;
  navigator.wakeLock
    ?.request("screen")
    .then((l) => {
      if (over) void l.release();
      else lock = l;
    })
    .catch(() => undefined);
  return () => {
    over = true;
    void lock?.release().catch(() => undefined);
  };
}
