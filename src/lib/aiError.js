/** Error returned by the AI services with a stable, UI-friendly code. */
export class AIError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'AIError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}
