export type ApiIssue = { path?: readonly (string | number)[]; message?: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
    readonly issues?: readonly ApiIssue[],
  ) {
    super(code);
    this.name = 'ApiError';
  }
}
