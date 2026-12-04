export type CommandErrorCode =
  | 'unknown_command'
  | 'invalid_input'
  | 'forbidden'
  | 'send_blocked'
  | 'idempotency_conflict'
  | 'invalid_code'
  | 'account_required'
  | 'signup_not_approved'
  | 'account_choice_required'
  | 'not_found';

export class CommandError extends Error {
  readonly code: CommandErrorCode;
  readonly issues?: unknown;

  constructor(code: CommandErrorCode, message: string = code, issues?: unknown) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
    this.issues = issues;
  }
}
