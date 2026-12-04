/**
 * Fork switch for the phone app built from this repo.
 *
 * When true, the phone does not ask Expo for a push token and does not
 * rely on Expo's push service. The desktop QUIC session still works on
 * LAN or Tailscale. Return false to restore Expo push registration.
 */
export function localOnly(): boolean {
  return true;
}
