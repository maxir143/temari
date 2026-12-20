import type { commands, queries, CommandName, QueryName } from '@temari/contracts';
import type { z } from 'zod';
import { ApiError, type ApiIssue } from './api-error';

export { ApiError } from './api-error';

export const ACCOUNT_STORAGE_KEY = 'temari.account';

export function getStoredAccount(): string | null {
  return localStorage.getItem(ACCOUNT_STORAGE_KEY);
}

export function setStoredAccount(email: string): void {
  localStorage.setItem(ACCOUNT_STORAGE_KEY, email);
}

export function clearStoredAccount(): void {
  localStorage.removeItem(ACCOUNT_STORAGE_KEY);
}

let accountMissingHandler: (() => void) | undefined;

/** The router installs this so a missing account becomes an in-app navigation, not a reload. */
export function setAccountMissingHandler(handler: () => void): () => void {
  accountMissingHandler = handler;
  return () => {
    if (accountMissingHandler === handler) accountMissingHandler = undefined;
  };
}

function accountMissing(): void {
  if (window.location.pathname === '/cuenta') return;
  if (accountMissingHandler) accountMissingHandler();
  else window.location.replace('/cuenta');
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

async function post(path: string, input: unknown, sendAccount: boolean): Promise<unknown> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (sendAccount) {
    const account = getStoredAccount();
    if (!account) {
      accountMissing();
      throw new ApiError(404, 'account_not_found');
    }
    headers['X-Account'] = account;
  }

  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = parseError(response.status, body);
    if (response.status === 404 && error.code === 'account_not_found') accountMissing();
    throw error;
  }
  return response.json();
}

/** Write path: every mutation goes through a contract command. */
export function command<N extends CommandName>(
  name: N,
  input: z.input<(typeof commands)[N]['input']>,
): Promise<z.output<(typeof commands)[N]['output']>> {
  return post(`/v1/commands/${name}`, input, name !== 'account.create') as Promise<
    z.output<(typeof commands)[N]['output']>
  >;
}

/** Read path: account-scoped queries, never a direct database call. */
export function query<N extends QueryName>(
  name: N,
  input: z.input<(typeof queries)[N]['input']>,
): Promise<z.output<(typeof queries)[N]['output']>> {
  return post(`/v1/queries/${name}`, input, true) as Promise<
    z.output<(typeof queries)[N]['output']>
  >;
}
