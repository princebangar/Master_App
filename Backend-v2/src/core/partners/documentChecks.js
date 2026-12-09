/**
 * The documents of an application, checked ONE BY ONE by the admin.
 *
 * A partner's identity papers come in three groups: the PAN card, the GST certificate and the FSSAI licence. For an application that is not
 * approved yet, the admin marks each group `approved` or `rejected` (with its own reason). The rest of the application cannot be approved while
 * any group is rejected, and a partner who is sent back only has to fix the groups that were rejected, not upload everything again.
 *
 * Stored on the restaurant as `documentChecks = { pan: { status, reason, reviewedAt, reviewedBy }, gst: {...}, fssai: {...} }`.
 * A group with no entry has not been checked yet (`pending`). Shared by Food and Quick Commerce.
 */
export const DOC_GROUPS = {
    pan: { label: 'PAN card', fields: ['panNumber', 'nameOnPan', 'panImage'] },
    gst: { label: 'GST certificate', fields: ['gstRegistered', 'gstNumber', 'gstLegalName', 'gstAddress', 'gstImage'] },
    fssai: { label: 'FSSAI licence', fields: ['fssaiNumber', 'fssaiExpiry', 'fssaiImage'] },
};
export const GROUPS = Object.keys(DOC_GROUPS);
export const isGroup = (g) => typeof g === 'string' && Object.hasOwn(DOC_GROUPS, g);
export const groupOfField = (field) => GROUPS.find((g) => DOC_GROUPS[g].fields.includes(field)) || null;

const statusOf = (checks, g) => checks?.[g]?.status || 'pending';

/** The groups the admin turned down, in the fixed order. */
export const rejectedGroups = (checks) => GROUPS.filter((g) => statusOf(checks, g) === 'rejected');

/** What a client is shown: every group with its status and (for a rejected one) the admin's reason. */
export const checksView = (checks) => Object.fromEntries(GROUPS.map((g) => [g, {
    label: DOC_GROUPS[g].label, status: statusOf(checks, g), reason: statusOf(checks, g) === 'rejected' ? checks[g].reason || '' : '',
}]));

/** One line for the places that show a single reason ("PAN card: photo is blurry; FSSAI licence: expired"). */
export const reasonSummary = (checks) => rejectedGroups(checks).map((g) => `${DOC_GROUPS[g].label}: ${checks[g].reason || 'not approved'}`).join('; ');

/**
 * The groups the partner has to fix: the rejected ones. An application turned down as a whole (no group flagged) has all of them to look at.
 * `explicit` says the admin named the groups, which is what lets the server insist that each of them really changed.
 */
export const groupsToFix = (checks) => {
    const rejected = rejectedGroups(checks);
    return rejected.length ? { groups: rejected, explicit: true } : { groups: [...GROUPS], explicit: false };
};

/** `checks` after the given groups were sent again: they wait for the admin once more; the others keep what the admin said. */
export const resetGroups = (checks, groups) => {
    const next = { ...(checks || {}) };
    for (const g of groups) next[g] = { status: 'pending', reason: '' };
    return next;
};

/** Everything approved (when the admin approves the application as a whole). */
export const approveAll = (checks, { at = new Date(), by } = {}) => {
    const next = { ...(checks || {}) };
    for (const g of GROUPS) next[g] = { status: 'approved', reason: '', reviewedAt: at, ...(by ? { reviewedBy: by } : {}) };
    return next;
};
