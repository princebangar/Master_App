import crypto from 'node:crypto';
import { logger } from '../logger/logger.js';

const HEADER = 'x-request-id';

// A caller-supplied id is echoed into logs and a response header. Accepting any string
// lets a client inject newlines (forged log lines) or an oversized header, so only a
// short token of safe characters is trusted; anything else is replaced.
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Gives every request an id, a request-scoped logger (`req.log`) and one access-log
 * line with its duration when the response finishes. Replaces the old requestId,
 * morgan and responseTimeLogger middleware.
 */
export const requestContext = ({ log = logger, skipPaths = ['/health', '/ready'] } = {}) =>
    (req, res, next) => {
        const incoming = req.headers[HEADER];
        const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : crypto.randomUUID();
        req.requestId = id;
        req.log = log.child({ requestId: id });
        res.setHeader(HEADER, id);

        if (skipPaths.includes(req.path)) return next();

        const start = process.hrtime.bigint();
        res.on('finish', () => {
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            const lvl = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
            req.log[lvl](`${req.method} ${req.originalUrl} ${res.statusCode}`, { ms: Math.round(ms * 10) / 10 });
        });
        next();
    };
