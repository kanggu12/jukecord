/**
 * Where a link jukecord makes (a listening link, a friend's login link) can be opened. Kept apart from the Invite dialog
 * (which needs a browser) so that tests/unit/panel-links.test.ts can run it as it is.
 *
 * jukecord makes its links for its public address, and for this machine's own address when none is set
 * (http://localhost:8795). A link at this machine's own address opens on this computer only: a phone's camera, or a
 * friend's browser, reaches nothing there. The dialog says so, and where the host sets a public address, instead of
 * showing a QR code a phone cannot use.
 */

// The names every computer gives itself: a link at one of them opens on the computer that opens it, nowhere else.
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|\[0:0:0:0:0:0:0:1\])$/i;

/**
 * The link as the person can use it: made for this machine's own address (no public address set) while the panel was
 * opened at another one (a LAN address), it is given at the panel's address, which reaches the same jukecord.
 */
export function reachableLink(url: string, here: string): string {
  try {
    const link = new URL(url);
    const page = new URL(here);
    return LOOPBACK.test(link.hostname) && !LOOPBACK.test(page.hostname)
      ? `${page.origin}${link.pathname}${link.search}${link.hash}`
      : url;
  } catch {
    return url;
  }
}

/** Whether a link opens on this computer alone: its address is one every computer gives itself (localhost). */
export function opensHereOnly(url: string): boolean {
  try {
    return LOOPBACK.test(new URL(url).hostname);
  } catch {
    return false;
  }
}
