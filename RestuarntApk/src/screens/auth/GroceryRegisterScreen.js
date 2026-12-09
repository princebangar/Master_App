import React, { useMemo } from 'react';
import { submitApplication, uploadFile } from '../../api/grocery';
import SellerRegisterForm from './SellerRegisterForm';
import { pushTokenForSignIn } from '../../utils/push';
import { DEFAULT_DOCS } from '../../api/partnerDocs';
import { docRule, extraDocParts, extraDocs } from './PartnerDocs';

// Text fields of a saved application that prefill a resubmission. Photos are not prefilled: the partner picks them again.
const PREFILL = [
  'restaurantName', 'storeType', 'description', 'ownerName', 'ownerEmail', 'primaryContactNumber',
  'addressLine1', 'area', 'landmark', 'city', 'state', 'pincode', 'latitude', 'longitude', 'formattedAddress',
  'panNumber', 'nameOnPan', 'gstRegistered', 'gstNumber', 'fssaiNumber', 'fssaiExpiry',
  'bankName', 'accountHolderName', 'accountNumber', 'ifscCode', 'accountType', 'upiId',
];

/**
 * Quick Commerce seller sign-up (the Material seller form). Photos are sent first, then one JSON application.
 * `token` is the onboarding token from the OTP step.
 */
export default function GroceryRegisterScreen({ phone, token, initial, draftToken, draft, onBack, onSubmitted }) {
  const prefill = useMemo(() => {
    if (!initial) return undefined;
    const out = {};
    PREFILL.forEach(k => { if (initial[k] !== undefined && initial[k] !== null && initial[k] !== '') out[k] = initial[k]; });
    return out;
  }, [initial]);

  const submit = async (f, docs = DEFAULT_DOCS) => {
    const food = ['grocery', 'kirana', 'supermarket'].includes(f.storeType);
    const on = key => { const d = docRule(docs, key); return !!d && (food || !d.foodOnly); }; // a document the admin switched off is not sent
    const gstOn = on('gst') && (docRule(docs, 'gst').required || f.gstRegistered);
    const extra = extraDocParts(extraDocs(docs, { sellsFood: food }), f); // the documents the admin added
    // Photos first: a failed upload stops here, before the application is sent.
    // a photo already saved on the server (draft) is sent as its reference; a new one is uploaded now
    const up = async (kind, a) => (a?.ref ? a.ref : a?.uri ? uploadFile(token, kind, a) : undefined);
    const [panImage, fssaiImage, gstImage, profileImage, storeFrontImage, storeInsideImage, storeSignboardImage, ownerImage, coverImage, ...gallery] = await Promise.all([
      on('pan') ? up('pan', f.panImage) : undefined, on('fssai') ? up('fssai', f.fssaiImage) : undefined, gstOn ? up('gst', f.gstImage) : undefined, up('store', f.profileImage),
      up('store', f.storeFrontImage), up('store', f.storeInsideImage), up('store', f.storeSignboardImage),
      up('owner', f.ownerImage), up('store', f.coverImage), ...f.galleryImages.map(g => up('store', g)),
    ]);
    const extraFiles = await Promise.all(extra.photos.map(([, a]) => up('documents', a)));
    const t = v => String(v || '').trim();
    const body = {
      restaurantName: t(f.restaurantName), storeType: f.storeType, description: t(f.description), ownerName: t(f.ownerName), ownerEmail: t(f.ownerEmail),
      primaryContactNumber: t(f.primaryContactNumber), referralCode: t(f.referralCode),
      addressLine1: t(f.addressLine1), area: t(f.area), landmark: t(f.landmark), city: t(f.city), state: t(f.state), pincode: t(f.pincode),
      formattedAddress: t(f.formattedAddress), latitude: f.latitude ?? undefined, longitude: f.longitude ?? undefined,
      panNumber: on('pan') ? t(f.panNumber).toUpperCase() : '', nameOnPan: on('pan') ? t(f.nameOnPan) : '',
      gstRegistered: gstOn, gstNumber: gstOn ? t(f.gstNumber).toUpperCase() : '',
      fssaiNumber: on('fssai') ? t(f.fssaiNumber) : '', fssaiExpiry: on('fssai') && docRule(docs, 'fssai').askExpiry !== false ? t(f.fssaiExpiry) : '',
      bankName: t(f.bankName), accountHolderName: t(f.accountHolderName), accountNumber: f.accountNumber.replace(/[\s-]/g, ''), ifscCode: t(f.ifscCode).toUpperCase(),
      accountType: f.accountType, upiId: t(f.upiId),
      openingTime: f.openingTime, closingTime: f.closingTime, estimatedDeliveryTime: `${f.deliveryMinutes} mins`, pureVegRestaurant: food ? f.pureVegRestaurant : false,
      ownerImage, coverImage, galleryImages: gallery.filter(Boolean), termsAccepted: true, // the Terms box is ticked before the code is sent
      panImage, fssaiImage, gstImage, profileImage, storeFrontImage, storeInsideImage, storeSignboardImage,
    };
    extra.texts.forEach(([k, v]) => { body[k] = v; });
    extra.photos.forEach(([k], i) => { body[k] = extraFiles[i]; });
    body.fcmToken = await pushTokenForSignIn(); // the decision on the application reaches this phone
    Object.keys(body).forEach(k => (body[k] === undefined || body[k] === '') && delete body[k]);
    const d = await submitApplication(token, body);
    return d?.application || { restaurantName: body.restaurantName };
  };

  return <SellerRegisterForm phone={phone} initial={prefill} draftToken={draftToken} draft={draft} onBack={onBack} onSubmit={submit} onSubmitted={onSubmitted} />;
}
