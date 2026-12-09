import { logger } from '../../platform/logger/logger.js';
import { PlatformSetting } from './setting.model.js';
import { pickWinner, explain, candidateScopes, SCOPE_LEVELS } from './scope.js';
import { definitionOf, isKnownKey, coerce, assertScopeAllowed, SETTINGS } from './registry.js';

/**
 * Read a setting once, wherever it was set. Precedence lives in scope.js, validity in
 * registry.js; this joins them to the database and caches the result.
 *
 * THE CACHE. Settings are read on hot paths (pricing, dispatch, potentially once per
 * candidate), so values are cached in process for 30 s. The hazard is a config change that does
 * not take effect until the cache expires, which during an incident is the difference between a
 * fix and a fix that seems not to work. Mitigated two ways: the TTL is short, and every write
 * through `set()` invalidates immediately in the process that made it (the admin who changed it
 * is the one who checks). NOT solved: other processes wait out the TTL; a pub/sub invalidation
 * belongs with the Redis work, and 30 s is the stated interim.
 *
 * A READ THAT FAILS OR HANGS falls back to the registered default after 1.5 s. Mongoose buffers
 * for 10 s with no connection, which on a hot path would stall every lookup for ten seconds to
 * discover something it already has a safe answer for.
 *
 * A key no level has set returns its REGISTERED DEFAULT, not undefined and not zero: reading a
 * missing cash limit as 0 is how "no row" becomes "no ceiling".
 */

const withTimeout = (promise, ms, what) => {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
        timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const unknownKey = (key) => Object.assign(new Error(`Unknown setting "${key}"`), { statusCode: 400 });

export const createResolver = ({ ttlMs = 30_000, readTimeoutMs = 1500, now = Date.now, log = logger } = {}) => {
    const cache = new Map();
    const cacheKey = (key, ctx) => `${key}|${ctx?.partnerId || ''}|${ctx?.zoneId || ''}|${ctx?.vertical || ''}`;
    const invalidateCache = () => cache.clear();

    const resolvedFrom = (key, winner) => (winner.found
        ? { value: winner.value, level: winner.level, source: winner.source, isDefault: false }
        : { value: definitionOf(key).default, level: null, source: 'Registered default', isDefault: true });

    const remember = (key, ctx, resolved) => cache.set(cacheKey(key, ctx), { value: resolved, expiresAt: now() + ttlMs });

    const get = async (key, context = {}) => {
        if (!isKnownKey(key)) throw unknownKey(key);
        const hit = cache.get(cacheKey(key, context));
        if (hit && hit.expiresAt > now()) return hit.value;

        let resolved;
        try {
            const scopes = candidateScopes(context);
            const rows = await withTimeout(
                PlatformSetting.find({ key, $or: scopes.map(({ level, scopeId }) => ({ level, scopeId })) }).lean(),
                readTimeoutMs,
                `config read "${key}"`,
            );
            resolved = resolvedFrom(key, pickWinner(rows, context));
        } catch (err) {
            // A settings read that fails must not take pricing or dispatch with it. Defaults are
            // chosen to be the permissive-but-sane value, so a database blip degrades to "the
            // platform behaves as shipped". NOT cached: the next call should try again.
            log.error(`config: resolve failed for "${key}", using default: ${err.message}`);
            return { value: definitionOf(key).default, level: null, source: 'Registered default (read failed)', isDefault: true };
        }
        remember(key, context, resolved);
        return resolved;
    };

    /** Resolve several keys in ONE query. What callers on a hot path should use. */
    const getMany = async (keys, context = {}) => {
        const unknown = keys.filter((k) => !isKnownKey(k));
        if (unknown.length) throw Object.assign(new Error(`Unknown setting(s): ${unknown.join(', ')}`), { statusCode: 400 });

        const out = {};
        const missing = [];
        for (const key of keys) {
            const hit = cache.get(cacheKey(key, context));
            if (hit && hit.expiresAt > now()) out[key] = hit.value;
            else missing.push(key);
        }
        if (!missing.length) return out;

        let rows = [];
        let failed = false;
        try {
            const scopes = candidateScopes(context);
            rows = await withTimeout(
                PlatformSetting.find({ key: { $in: missing }, $or: scopes.map(({ level, scopeId }) => ({ level, scopeId })) }).lean(),
                readTimeoutMs,
                'config bulk read',
            );
        } catch (err) {
            failed = true;
            log.error(`config: bulk resolve failed, using defaults: ${err.message}`);
        }

        const byKey = new Map();
        for (const row of rows) {
            if (!byKey.has(row.key)) byKey.set(row.key, []);
            byKey.get(row.key).push(row);
        }
        for (const key of missing) {
            const resolved = resolvedFrom(key, pickWinner(byKey.get(key) || [], context));
            // A failed read is not remembered: caching a default for 30 s would keep a real
            // override hidden long after the database came back.
            if (!failed) remember(key, context, resolved);
            out[key] = failed ? { ...resolved, source: 'Registered default (read failed)' } : resolved;
        }
        return out;
    };

    const values = async (keys, context = {}) => {
        const resolved = await getMany(keys, context);
        return Object.fromEntries(Object.entries(resolved).map(([k, v]) => [k, v.value]));
    };

    /** The whole override chain for one key, for the admin panel. */
    const explainKey = async (key, context = {}) => {
        if (!isKnownKey(key)) throw unknownKey(key);
        const scopes = candidateScopes(context);
        const rows = await PlatformSetting.find({ key, $or: scopes.map(({ level, scopeId }) => ({ level, scopeId })) }).lean();
        const detail = explain(rows, context);
        const def = definitionOf(key);
        return {
            key,
            label: def.label || key,
            help: def.help || '',
            registeredDefault: def.default,
            ...detail,
            effective: detail.effective === undefined ? def.default : detail.effective,
            source: detail.source || 'Registered default',
        };
    };

    /**
     * Write one override, validated against the registry first. `value: null` CLEARS the
     * override at that level so the setting falls through to the next; storing a null would be a
     * row that exists, wins nothing, and confuses the chain display.
     */
    const set = async (key, { level, scopeId, value, updatedBy = '', reason = '', ifVersion = undefined }) => {
        if (!SCOPE_LEVELS.includes(level)) throw Object.assign(new Error(`Unknown scope level "${level}"`), { statusCode: 400 });
        assertScopeAllowed(key, level);
        const coerced = coerce(key, value);
        const id = level === 'global' ? '*' : String(scopeId || '');
        if (level !== 'global' && !id) throw Object.assign(new Error(`A ${level} override needs a ${level} id`), { statusCode: 400 });

        if (coerced === null) {
            await PlatformSetting.deleteOne({ level, scopeId: id, key });
            invalidateCache();
            return { key, level, scopeId: id, cleared: true };
        }
        if (definitionOf(key).versioned) {
            // Version = previous + 1, written ONLY if nobody changed the row since we read it: two admins saving at once
            // cannot both claim the same version, the second is told to reload.
            const prev = await PlatformSetting.findOne({ level, scopeId: id, key }).lean();
            const prevVersion = Number.isInteger(prev?.value?.version) ? prev.value.version : 0;
            const stamped = { ...coerced, version: prevVersion + 1 };
            const conflict = () =>Object.assign(new Error(`"${key}" was changed by someone else while you were saving. Reload and try again.`), { statusCode: 409 });
            if (ifVersion !== undefined && ifVersion !== prevVersion) throw conflict();
            if (prev) {
                const guard = Number.isInteger(prev.value?.version) ? { 'value.version': prevVersion } : { 'value.version': { $exists: false } };
                const r = await PlatformSetting.updateOne({ _id: prev._id, ...guard }, { $set: { value: stamped, updatedBy, reason } });
                if (!r.matchedCount) throw conflict();
            } else {
                try { await PlatformSetting.create({ level, scopeId: id, key, value: stamped, updatedBy, reason }); } catch (err) { if (err?.code === 11000) throw conflict(); throw err; }
            }
            invalidateCache();
            return { key, level, scopeId: id, value: stamped };
        }
        await PlatformSetting.findOneAndUpdate(
            { level, scopeId: id, key },
            { $set: { value: coerced, updatedBy, reason } },
            { upsert: true, new: true },
        );
        invalidateCache();
        return { key, level, scopeId: id, value: coerced };
    };

    return { get, getMany, values, explainKey, set, invalidateCache };
};

/** The catalogue, for building the settings screen. */
export const catalogue = () =>
    Object.entries(SETTINGS).map(([key, def]) => ({
        key,
        area: key.split('.')[0],
        label: def.label || key,
        help: def.help || '',
        type: def.type,
        default: def.default,
        scopes: def.scopes,
    }));

// The shared instance the rest of the app uses.
export const settings = createResolver();
export const { get, getMany, values, explainKey, set, invalidateCache } = settings;
