import { validateMounts } from './defineModule.js';

/**
 * Combines every module's manifest into what the platform needs, and refuses to boot on
 * a conflict. Two modules claiming the same name or mount path is a deploy-time error,
 * not something to discover when one module's traffic lands in another's handler (the
 * old quick-commerce fork reused food's paths and had to be kept apart by hand).
 *
 * `ctx` is handed to any module whose `mounts` is a function.
 */
export const buildRegistry = (modules, ctx = {}) => {
    const names = new Set();
    const mountOwners = new Map();
    const mountsByModule = new Map();

    for (const mod of modules) {
        if (names.has(mod.name)) throw new Error(`Duplicate module name: ${mod.name}`);
        names.add(mod.name);

        const mounts = typeof mod.mounts === 'function'
            ? validateMounts(mod.name, mod.mounts(ctx))
            : mod.mounts;
        mountsByModule.set(mod.name, mounts);

        for (const { path } of mounts) {
            const key = path.replace(/\/+$/, '') || '/';
            const owner = mountOwners.get(key);
            if (owner) throw new Error(`Mount path ${key} is claimed by both "${owner}" and "${mod.name}"`);
            mountOwners.set(key, mod.name);
        }
    }

    const flat = (pick) => modules.flatMap(pick);

    return {
        modules,
        mounts: flat((m) => mountsByModule.get(m.name).map((mt) => ({ ...mt, module: m.name }))),
        pathAliases: flat((m) => m.pathAliases),
        stripNullPrefixes: flat((m) => m.http.stripNullPrefixes),
        xssExempt: flat((m) => m.http.xssExempt),
        rawBodyPaths: flat((m) => m.http.rawBodyPaths),
        jobs: flat((m) => m.jobs),
    };
};

/**
 * Merge the modules' account resolvers into one resolver per role. Modules are tried in
 * order and the first non-null answer wins, so a store is found whichever vertical it
 * belongs to.
 */
export const mergeAccountResolvers = (modules) => {
    const byRole = new Map();
    for (const mod of modules) {
        for (const [role, fn] of Object.entries(mod.accountResolvers || {})) {
            if (!byRole.has(role)) byRole.set(role, []);
            byRole.get(role).push(fn);
        }
    }
    const merged = {};
    for (const [role, fns] of byRole) {
        merged[role] = async (id) => {
            for (const fn of fns) {
                const found = await fn(id);
                if (found) return found;
            }
            return null;
        };
    }
    return merged;
};
