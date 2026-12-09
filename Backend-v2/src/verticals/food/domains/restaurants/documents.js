/**
 * A restaurant's compliance documents (PAN, GST, FSSAI) and the review of changes to them.
 *
 * An owner's edit does not touch the documents on file: it is held as `documentReview` = { status: 'pending', changes,
 * submittedAt } and the restaurant keeps trading. The admin approves (the changes go on file) or rejects (with a reason the
 * owner sees). Shared by the partner side (which writes the request) and the admin side (which reviews it).
 */
export const DOC_FIELDS = ['panNumber', 'nameOnPan', 'panImage', 'gstRegistered', 'gstNumber', 'gstLegalName', 'gstAddress', 'gstImage', 'fssaiNumber', 'fssaiExpiry', 'fssaiImage'];
export const DOC_LABELS = {
    panNumber: 'PAN number', nameOnPan: 'Name on PAN', panImage: 'PAN photo', gstRegistered: 'GST registered', gstNumber: 'GST number',
    gstLegalName: 'GST legal name', gstAddress: 'GST address', gstImage: 'GST certificate', fssaiNumber: 'FSSAI number',
    fssaiExpiry: 'FSSAI expiry', fssaiImage: 'FSSAI certificate',
};
export const DOC_IMAGES = new Set(['panImage', 'gstImage', 'fssaiImage']);
