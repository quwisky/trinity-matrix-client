/** Also of an ID typed in part. A server name may hold a `:` of its own, before a port. */
export function splitUserId(userId: string): {
  localpart: string;
  server: string;
} {
  const [localpart, ...server] = userId.slice(1).split(':');
  return { localpart, server: server.join(':') };
}
