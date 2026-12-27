/** Names of this device: what is sent there never crosses a network. */
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/**
 * Whether passwords and access tokens may be sent to `address`: over https, or over plain http
 * to this device, as a server in development is reached.
 */
export function isSecureAddress(address: string): boolean {
  try {
    const { protocol, hostname } = new URL(address);
    return (
      protocol === 'https:' || (protocol === 'http:' && LOOPBACK.test(hostname))
    );
  } catch {
    return false;
  }
}
