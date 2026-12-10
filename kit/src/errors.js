// Errors a CLI command ends with, and the exit code each one gives. Agents
// branch on the exit code and on `code`; people read `message` and `next`.

/** Exit codes, the same in every CLI built on this kit. */
export const EXIT = Object.freeze({
  ok: 0,
  error: 1, // the API refused or failed (see code)
  usage: 2, // the command line was wrong: unknown command, flag or missing argument
  auth: 3, // not signed in, or the key or token was refused
  plan: 4, // the plan, role or scope doesn't allow it, or credits ran out
  rateLimited: 5, // too many requests: wait retry_after seconds
  network: 6, // the service couldn't be reached
});

export class CliError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, exit?: number, next?: string, docsUrl?: string, status?: number, retryAfter?: number, details?: any }} [o]
   */
  constructor(message, { code = "error", exit = EXIT.error, next, docsUrl, status, retryAfter, details } = {}) {
    super(message);
    this.code = code;
    this.exit = exit;
    this.next = next;
    this.docsUrl = docsUrl;
    this.status = status;
    this.retryAfter = retryAfter;
    this.details = details;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.status ? { status: this.status } : {}),
        ...(this.retryAfter != null ? { retry_after: this.retryAfter } : {}),
        ...(this.next ? { next: this.next } : {}),
        ...(this.docsUrl ? { docs_url: this.docsUrl } : {}),
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}

export const usageError = (message, next) => new CliError(message, { code: "usage", exit: EXIT.usage, next });

/** The exit code for an HTTP status. */
export function exitForStatus(status) {
  if (status === 401) return EXIT.auth;
  if (status === 402 || status === 403) return EXIT.plan;
  if (status === 429) return EXIT.rateLimited;
  return EXIT.error;
}
