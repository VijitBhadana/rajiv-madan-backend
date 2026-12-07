export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (msg, code = "bad_request") => new HttpError(400, msg, code);
export const unauthorized = (msg = "Please sign in again.") => new HttpError(401, msg, "unauthorized");
export const notFound = (msg = "Not found.") => new HttpError(404, msg, "not_found");
export const conflict = (msg, code = "conflict") => new HttpError(409, msg, code);
export const gone = (msg, code = "expired") => new HttpError(410, msg, code);

// Wraps an async route so thrown errors reach the error middleware
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
