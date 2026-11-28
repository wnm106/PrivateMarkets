/**
 * When the app asks for Face ID. Kept apart from the screen so it can be tested.
 *
 * - The app opens locked.
 * - Going to the background starts the clock. Coming back after lockAfterMs locks it.
 * - "inactive" (the app switcher, Control Center, the Face ID prompt itself)
 *   only covers the screen. It does not start the clock, or the prompt would
 *   lock the app again as soon as it closed.
 */
export type AppPhase = 'active' | 'inactive' | 'background';

export type LockState = {
  locked: boolean;
  /** Hides the page in the app switcher's snapshot. */
  covered: boolean;
  backgroundedAt: number | null;
};

export const OPENING: LockState = { locked: true, covered: true, backgroundedAt: null };

export function nextLockState(state: LockState, phase: AppPhase, now: number, lockAfterMs: number): LockState {
  if (phase === 'inactive') return { ...state, covered: true };
  if (phase === 'background') return { ...state, covered: true, backgroundedAt: state.backgroundedAt ?? now };
  const expired = state.backgroundedAt !== null && now - state.backgroundedAt >= lockAfterMs;
  const locked = state.locked || expired;
  return { locked, covered: locked, backgroundedAt: null };
}

export function unlocked(state: LockState): LockState {
  return { ...state, locked: false, covered: false };
}

/** What to tell the person when Face ID did not unlock the app. Null means try again quietly. */
export function unlockProblem(error: string): string | null {
  switch (error) {
    case 'user_cancel':
    case 'system_cancel':
    case 'app_cancel':
      return null;
    case 'not_enrolled':
    case 'passcode_not_set':
    case 'not_available':
      return 'Set up Face ID or a passcode in Settings to use tapestr.ai.';
    case 'lockout':
      return 'Face ID is locked after too many tries. Unlock your iPhone with its passcode, then try again.';
    default:
      return 'tapestr.ai could not be unlocked. Try again.';
  }
}
