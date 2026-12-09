import { config as defaultConfig } from '../config/env.js';
import { logger } from '../logger/logger.js';

/**
 * Turns anything thrown into the one error shape every client already reads:
 * { success: false, message, error, requestId }. `message` and `error` carry the same
 * text on purpose: older clients read `error`, the web app reads `message`.
 *
 * Several library errors carry no statusCode and would otherwise be masked as a
 * generic 500, telling someone whose photo was simply too big that the server broke.
 * They are mapped to the 4xx they actually are.
 */
const classify = (err, config) => {
    let statusCode = err.statusCode || err.status || 500;
    let message = err.message || 'Server Error';

    if (err.name === 'MulterError') {
        statusCode = 400;
        if (err.code === 'LIMIT_FILE_SIZE') {
            statusCode = 413;
            message = `That file is too large. The limit is ${config.upload.maxMb}MB per file.`;
        } else if (err.code === 'LIMIT_FILE_COUNT') {
            message = `Too many files. Please upload at most ${config.upload.maxFiles} at a time.`;
        } else if (err.code === 'LIMIT_UNEXPECTED_FILE') {
            message = `Unexpected file field "${err.field}".`;
        } else {
            message = err.message || 'Invalid upload';
        }
    } else if (err.type === 'entity.too.large' || err.name === 'PayloadTooLargeError') {
        statusCode = 413;
        message = `That upload is too large for one request. The limit is ${config.http.jsonLimit} of encoded data, and images sent this way grow by about a third. Try fewer or smaller images at once.`;
    } else if (err.type === 'entity.parse.failed') {
        statusCode = 400;
        message = 'The request body is not valid JSON.';
    } else if (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported') {
        statusCode = 415;
        message = 'Unsupported request encoding.';
    } else if (!err.statusCode && err.name === 'ValidationError' && err.errors && typeof err.errors === 'object') {
        statusCode = 400;
        const fields = [...new Set(Object.keys(err.errors).map((k) => k.split('.').pop()))];
        message = `Some details are missing or invalid: ${fields.join(', ')}`;
    } else if (!err.statusCode && err.name === 'CastError') {
        statusCode = 400;
        message = `Invalid ${err.path || 'value'}.`;
    } else if (!err.statusCode && (err.code === 11000 || err.code === 11001)) {
        statusCode = 409;
        const keys = Object.keys(err.keyPattern || err.keyValue || {});
        message = keys.length ? `That ${keys.join(', ')} is already in use.` : 'That record already exists.';
    }
    return { statusCode, message };
};

export const notFoundHandler = (req, res) => {
    res.status(404).json({
        success: false,
        message: 'Route not found',
        error: 'Route not found',
        requestId: req.requestId || '-',
    });
};

// eslint-disable-next-line no-unused-vars
export const createErrorHandler = (config = defaultConfig) => (err, req, res, next) => {
    // Headers already flushed (a streamed response failing midway): the only safe
    // move is to let Express close the connection.
    if (res.headersSent) return next(err);

    const { statusCode, message } = classify(err, config);
    const requestId = req.requestId || '-';
    const isClientError = statusCode >= 400 && statusCode < 500;

    const log = req.log || logger;
    if (isClientError) {
        log.warn(`${req.method} ${req.originalUrl} ${statusCode} ${message}`, { requestId });
    } else {
        // 5xx stacks are logged in every environment: production is where the failure
        // cannot be reproduced and the stack is the only way to find it.
        log.error(`${req.method} ${req.originalUrl} ${statusCode} ${err.name}: ${message}`, { requestId, stack: err.stack });
    }

    // A 5xx message is whatever threw, so it is masked unless the code that threw it
    // marked it `expose` (text written for the user). Development keeps the real text.
    const publicMessage = isClientError || err.expose === true || !config.isProd
        ? message
        : 'Internal server error';

    const body = { success: false, message: publicMessage, error: publicMessage, requestId };
    if (err.code && typeof err.code === 'string' && isClientError) body.code = err.code;
    if (err.details && isClientError) body.details = err.details;

    if ((err.statusCode === 429 || err.status === 429) && err.retryAfter) {
        res.set('Retry-After', String(err.retryAfter));
    }
    res.status(statusCode).json(body);
};
