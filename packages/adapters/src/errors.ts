/** A transient upstream failure: the outbox retries it instead of failing the record. */
export class RetryableError extends Error {
  constructor(message: string, readonly definiteNonAcceptance = false) {
    super(message);
    this.name = 'RetryableError';
  }
}
