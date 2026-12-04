import type { commands, queries, CommandName, QueryName } from '@temari/contracts';
import type { z } from 'zod';
import { API_URL } from '../config';
import { ApiError, type ApiIssue } from './api-error';
import { queryClient } from './query';

export { ApiError } from './api-error';

let unauthorizedHandler: (() => void) | undefined;

/** The router installs this so a 401 becomes an in-app navigation, not a reload. */
export function setUnauthorizedHandler(handler: () => void): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = undefined;
  };
}

function unauthorized(): void {
  void queryClient.clear();
  if (unauthorizedHandler) unauthorizedHandler();
  else window.location.replace('/login');
}

function parseError(status: number, body: unknown): ApiError {
  let code = 'http_error';
  let reason: string | undefined;
  let issues: readonly ApiIssue[] | undefined;
  if (body && typeof body === 'object') {
    const payload = body as { error?: unknown; reason?: unknown; issues?: unknown };
    if (typeof payload.error === 'string') code = payload.error;
    if (typeof payload.reason === 'string') reason = payload.reason;
    if (Array.isArray(payload.issues)) issues = payload.issues;
  }
  return new ApiError(status, code, reason, issues);
}

async function post(
  path: string,
  input: unknown,
  authCall: boolean,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = parseError(response.status, body);
    if (response.status === 401 && !authCall) unauthorized();
    throw error;
  }
  return response.json();
}

export type ConnectKind = 'meta' | 'gmail' | 'outlook';

/** OAuth start routes are plain endpoints, not commands: cookie auth, never a bearer contract. */
export async function connectStart(kind: ConnectKind): Promise<{ url: string }> {
  const result = await post(`/v1/connect/${kind}/start`, {}, false);
  if (
    result && typeof result === 'object' && 'url' in result
    && typeof (result as { url?: unknown }).url === 'string'
  ) {
    return { url: (result as { url: string }).url };
  }
  throw new ApiError(500, 'invalid_response');
}

/** Write path: every mutation goes through a contract command. */
export function command<N extends CommandName>(
  name: N,
  input: z.input<(typeof commands)[N]['input']>,
  headers?: Record<string, string>,
): Promise<z.output<(typeof commands)[N]['output']>> {
  return post(`/v1/commands/${name}`, input, name.startsWith('auth.'), headers) as Promise<
    z.output<(typeof commands)[N]['output']>
  >;
}

/** Read path: account-scoped queries, never a direct database call. */
export function query<N extends QueryName>(
  name: N,
  input: z.input<(typeof queries)[N]['input']>,
): Promise<z.output<(typeof queries)[N]['output']>> {
  return post(`/v1/queries/${name}`, input, false) as Promise<
    z.output<(typeof queries)[N]['output']>
  >;
}
