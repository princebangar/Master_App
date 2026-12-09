/** Wraps an async route handler so a rejection reaches the error handler. */
export const asyncHandler = (handler) => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
};
