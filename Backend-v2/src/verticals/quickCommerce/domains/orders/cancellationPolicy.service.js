import { settings as defaultSettings } from '../../../../core/settings/resolver.js';
import { PlatformSetting } from '../../../../core/settings/setting.model.js';
import {
    LEGACY_KEYS, DEFAULT_POLICY, mergeOverrides, normalizeStored, normalizePolicy, policyHash, snapshotOf, toEdge,
} from '../../../../core/settings/cancellationPolicy.js';

/**
 * Reads the cancellation policy in force. It is the `orders.cancellationPolicy` setting (versioned, validated, audited)
 * with the three keys the Master > Cancellation Policy page sets laid over it when they are set:
 *
 *     effective = policy  <-  orders.cancelAfterAccept / cancelWindowMinutes / cancelStopWhenPreparing (when not unset)
 *
 * Resolved at the order's own scope (vertical food, its zone), so a zone or vertical override applies. Orders snapshot the
 * result when they are placed; nothing later re-reads it for that order.
 */
export const POLICY_KEY = 'orders.cancellationPolicy';
export const QC_CONTEXT = Object.freeze({ vertical: 'quickCommerce' });

export const createCancellationPolicyService = ({ settings = defaultSettings, Setting = PlatformSetting } = {}) => {
    /** @returns {{ policy, version, hash, overriddenByMaster: string[], source: string }} */
    const resolve = async (context = QC_CONTEXT) => {
        const keys = [POLICY_KEY, ...Object.keys(LEGACY_KEYS)];
        const got = await settings.getMany(keys, { vertical: 'quickCommerce', ...context });
        const stored = normalizeStored(got[POLICY_KEY]?.value ?? DEFAULT_POLICY);
        const legacy = Object.fromEntries(Object.keys(LEGACY_KEYS).map((k) => [k, got[k]?.value ?? null]));
        const policy = mergeOverrides(stored, legacy);
        const overriddenByMaster = Object.keys(LEGACY_KEYS).filter((k) => legacy[k] !== null && legacy[k] !== undefined).map((k) => LEGACY_KEYS[k]);
        return { policy, version: stored.version, hash: policyHash(policy), overriddenByMaster, source: got[POLICY_KEY]?.source || 'Registered default' };
    };

    /** The platform-wide policy row itself (without the Master keys laid over it), for the admin page. */
    const readStored = async () => {
        const cur = await Setting.findOne({ key: POLICY_KEY, level: 'global', scopeId: '*' }).lean();
        return { policy: normalizeStored(cur?.value ?? DEFAULT_POLICY), updatedAt: cur?.updatedAt ?? null, updatedBy: cur?.updatedBy ?? '' };
    };

    /** The block stored on a new order. */
    const snapshot = async (context) => snapshotOf((await resolve(context)).policy);

    /** A partial update merged over the global policy, validated, written (version + 1). Returns { before, after }. */
    const update = async (patch, { updatedBy = '', reason = '', ifVersion = undefined } = {}) => {
        const cur = await Setting.findOne({ key: POLICY_KEY, level: 'global', scopeId: '*' }).lean();
        const before = normalizeStored(cur?.value ?? DEFAULT_POLICY);
        // Throws a plain Error (statusCode 400) with a message the panel can show.
        let merged;
        try { merged = normalizePolicy(patch, before); } catch (e) { throw Object.assign(new Error(e.message), { statusCode: 400 }); }
        const saved = await settings.set(POLICY_KEY, { level: 'global', value: { ...merged, version: undefined }, updatedBy, reason, ifVersion: ifVersion ?? before.version });
        return { before, after: normalizeStored(saved.value) };
    };

    return { resolve, readStored, snapshot, update, toEdge };
};

export const cancellationPolicy = createCancellationPolicyService();
