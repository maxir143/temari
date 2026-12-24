/** First fresh contact of each kind still missing from the lead is primary. */
export function pickPrimaryContacts<T extends { kind: string }>(
  stored: readonly { kind: string }[],
  fresh: readonly T[],
): Set<T> {
  const held = new Set(stored.map((contact) => contact.kind));
  const primary = new Set<T>();
  for (const kind of ['phone', 'email']) {
    if (held.has(kind)) continue;
    const first = fresh.find((contact) => contact.kind === kind);
    if (first !== undefined) primary.add(first);
  }
  return primary;
}
