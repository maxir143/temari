/**
 * The zone the assistant reads and writes hours in for one chat: the chat's own,
 * else the agent's, else its calendar's, else the account's. The lead is never asked.
 */
export function resolveResponseTimezone(zones: {
  chat: string | null;
  agent: string | null;
  calendar: string | null;
  account: string;
}): string {
  return zones.chat ?? zones.agent ?? zones.calendar ?? zones.account;
}
