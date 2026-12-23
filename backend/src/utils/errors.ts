export class AppError extends Error {
  public readonly statusCode: number
  public readonly isOperational: boolean
  /** Machine-readable reason the UI can react to (e.g. "NEEDS_PASSWORD") */
  public code?: string

  constructor(message: string, statusCode: number, isOperational = true, code?: string) {
    super(message)
    this.statusCode = statusCode
    this.isOperational = isOperational
    this.code = code
    Error.captureStackTrace(this, this.constructor)
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(`${resource} not found`, 404)
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401)
  }
}

/** The password typed inside a session is wrong: the session itself is fine */
export class WrongPasswordError extends AppError {
  constructor() {
    super('Current password is incorrect', 401, true, 'WRONG_PASSWORD')
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden', code?: string) {
    super(message, 403, true, code)
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, 422)
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409)
  }
}
