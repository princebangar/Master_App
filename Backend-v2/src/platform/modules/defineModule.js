/**
 * A module (food, quickCommerce, taxi, serviceProvider, and any addon later) describes
 * everything it plugs into the platform in ONE manifest. The platform reads manifests;
 * it never imports a module's internals, and adding an addon means adding a folder and
 * one line in src/registry.js, with no edits to app.js or server.js.
 *
 *   name         unique id, also the kill-switch key
 *   mounts       [{ path, handlers }] mounted under /api, or a function (ctx) => that list.
 *                `handlers` is middleware and/or a router, in order (auth guards first,
 *                router last). The function form is for mounts that need something built at
 *                startup, e.g. ctx.auth.authenticate.
 *   accountResolvers  { ROLE: async (id) => account | null } how this module looks up the
 *                accounts of a role, so the auth middleware can re-check them on every
 *                request without core importing any vertical. Several modules may resolve
 *                the same role (food and quick-commerce stores are both RESTAURANT); they are
 *                tried in module order and the first non-null answer wins.
 *   pathAliases  [[alias, real]] ad-blocker-safe path rewrites (see http/pathAliases.js)
 *   http         { stripNullPrefixes, xssExempt, rawBodyPaths } request rules that only
 *                this module needs
 *   jobs         [{ name, everyMs, run, runOnStart }] recurring work
 *   attachSockets(io)  register socket handlers/namespaces
 *   onStart(ctx) / onStop(ctx)  setup and teardown with the process
 *   health()     optional extra readiness probe, returns { ok, ...detail }
 */

/** Throws a readable error when a mount list is malformed. Used at define time and again
 *  when a mounts function is resolved. */
export const validateMounts = (name, mounts) => {
    if (!Array.isArray(mounts)) throw new Error(`Module ${name}: mounts must be an array`);
    for (const m of mounts) {
        if (!m.path || !m.path.startsWith('/')) {
            throw new Error(`Module ${name}: mount path must start with "/", got ${JSON.stringify(m.path)}`);
        }
        if (!Array.isArray(m.handlers) || m.handlers.length === 0) {
            throw new Error(`Module ${name}: mount ${m.path} has no handlers`);
        }
    }
    return mounts;
};

export const defineModule = (manifest) => {
    const { name, mounts = [], pathAliases = [], http = {}, jobs = [], accountResolvers = {} } = manifest;

    if (!name || typeof name !== 'string') throw new Error('Module manifest needs a string `name`');

    if (typeof mounts !== 'function') validateMounts(name, mounts);
    for (const j of jobs) {
        if (!j.name || typeof j.run !== 'function' || !(j.everyMs > 0)) {
            throw new Error(`Module ${name}: invalid job ${JSON.stringify(j.name)}`);
        }
    }
    for (const [role, fn] of Object.entries(accountResolvers)) {
        if (typeof fn !== 'function') throw new Error(`Module ${name}: accountResolvers.${role} must be a function`);
    }

    return Object.freeze({
        name,
        mounts,
        pathAliases,
        accountResolvers,
        http: {
            stripNullPrefixes: http.stripNullPrefixes ?? [],
            xssExempt: http.xssExempt ?? [],
            rawBodyPaths: http.rawBodyPaths ?? [],
        },
        // Job names are namespaced so two modules can both have an "expire" job.
        jobs: jobs.map((j) => ({ ...j, name: `${name}:${j.name}` })),
        attachSockets: manifest.attachSockets ?? null,
        onStart: manifest.onStart ?? null,
        onStop: manifest.onStop ?? null,
        health: manifest.health ?? null,
    });
};
