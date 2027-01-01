/**
 * Why a login stopped on our side: no password to give (`password-missing`), a method PostuiSQL
 * does not have (`unsupported`), an answer that breaks the protocol (`protocol`), a server that does
 * not know the password it asks for (`server-signature`), or a login that is not bound to the
 * certificate of the server as it must be (`channel-binding`).
 */
export type AuthenticationProblem =
  "password-missing" | "unsupported" | "protocol" | "server-signature" | "channel-binding"

/**
 * A login that PostuiSQL gave up: close the connection. A login the server refuses, for example
 * because the password is wrong, is a `PgError` instead.
 */
export class AuthenticationError extends Error {
  readonly problem: AuthenticationProblem

  constructor(problem: AuthenticationProblem, message: string) {
    super(message)
    this.name = "AuthenticationError"
    this.problem = problem
  }
}
