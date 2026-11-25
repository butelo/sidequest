export class AiError extends Error {
  constructor(message, { cause, status } = {}) {
    super(message)
    this.name = "AiError"
    this.cause = cause
    this.status = status
  }
}

export class AiAbortError extends Error {
  constructor() {
    super("The response was stopped.")
    this.name = "AbortError"
  }
}
