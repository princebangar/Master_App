/**
 * An error whose message was written for the caller.
 *
 * 4xx messages are returned as-is. A 5xx message is masked to "Internal server error"
 * by the error handler unless `expose` is set, because the text of an unplanned 5xx is
 * whatever a library threw (a driver error, sometimes a connection string).
 */
export class ApiError extends Error {
    constructor(statusCode, message, { details = null, code = null, expose = false } = {}) {
        super(message);
        this.name = 'ApiError';
        this.statusCode = statusCode;
        this.details = details;
        this.code = code;
        this.expose = expose;
    }

    static badRequest(message = 'Bad request', opts) { return new ApiError(400, message, opts); }
    static unauthorized(message = 'Authentication required', opts) { return new ApiError(401, message, opts); }
    static forbidden(message = 'You do not have access to this', opts) { return new ApiError(403, message, opts); }
    static notFound(message = 'Not found', opts) { return new ApiError(404, message, opts); }
    static conflict(message = 'Conflict', opts) { return new ApiError(409, message, opts); }
    static unprocessable(message = 'Unprocessable', opts) { return new ApiError(422, message, opts); }
    static tooMany(message = 'Too many requests', opts) { return new ApiError(429, message, opts); }
    static unavailable(message = 'Temporarily unavailable', opts) { return new ApiError(503, message, { expose: true, ...opts }); }
}
