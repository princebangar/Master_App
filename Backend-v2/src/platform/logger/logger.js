const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Structured logger: one JSON line per event in production (what log shippers
 * parse), readable text in development.
 *
 * Reads process.env directly instead of config so that config/env.js can log its own
 * problems without a circular import.
 *
 * Takes (message, meta) and also accepts a bare string, so code moved over from the old
 * logger.info(`text`) calls works unchanged.
 */
export const createLogger = ({ level = 'info', json = false, write = null, bindings = {} } = {}) => {
    const threshold = LEVELS[level] ?? LEVELS.info;

    const emit = (lvl, message, meta) => {
        if (LEVELS[lvl] < threshold) return;
        const extra = meta instanceof Error ? { err: meta.message, stack: meta.stack } : (meta || {});
        const entry = { time: new Date().toISOString(), level: lvl, msg: String(message), ...bindings, ...extra };
        const line = json
            ? JSON.stringify(entry)
            : `${entry.time} ${lvl.toUpperCase().padEnd(5)} ${entry.msg}${
                Object.keys({ ...bindings, ...extra }).length
                    ? ' ' + JSON.stringify({ ...bindings, ...extra })
                    : ''}`;
        if (write) return write(lvl, line, entry);
        (lvl === 'error' ? process.stderr : process.stdout).write(line + '\n');
    };

    return {
        debug: (m, meta) => emit('debug', m, meta),
        info: (m, meta) => emit('info', m, meta),
        warn: (m, meta) => emit('warn', m, meta),
        error: (m, meta) => emit('error', m, meta),
        child: (more) => createLogger({ level, json, write, bindings: { ...bindings, ...more } }),
    };
};

const fromEnv = () => {
    const env = process.env.NODE_ENV || 'development';
    return createLogger({
        level: process.env.LOG_LEVEL || (env === 'test' ? 'error' : 'info'),
        json: env === 'production',
    });
};

export const logger = fromEnv();
