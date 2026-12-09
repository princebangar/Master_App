import React from 'react';
import { registerRestaurant } from '../../api/auth';
import PartnerRegisterForm from './PartnerRegisterForm';
import { appendPhoto } from '../../utils/registerDraft';
import { pushTokenForSignIn } from '../../utils/push';
import { DEFAULT_DOCS } from '../../api/partnerDocs';
import { docRule, extraDocParts, extraDocs } from './PartnerDocs';

/** Restaurant sign-up: the shared partner form, sent as one multipart request. */
export default function RegisterScreen({ phone, initial, draftToken, draft, onBack, onSubmitted }) {
  const submit = async (f, docs = DEFAULT_DOCS) => {
    const on = key => !!docRule(docs, key); // a document the admin switched off is not sent
    const fd = new FormData();
    const add = (k, v) => fd.append(k, String(v));
    add('ownerPhone', phone);
    add('restaurantName', f.restaurantName.trim());
    if (f.description.trim()) add('description', f.description.trim());
    add('ownerName', f.ownerName.trim());
    add('ownerEmail', f.ownerEmail.trim());
    add('primaryContactNumber', f.primaryContactNumber.trim());
    if (on('pan') && f.panNumber.trim()) {
      add('panNumber', f.panNumber.trim().toUpperCase());
      add('nameOnPan', f.nameOnPan.trim());
    }
    const gstOn = on('gst') && (docRule(docs, 'gst').required || f.gstRegistered);
    add('gstRegistered', gstOn);
    if (gstOn) {
      add('gstNumber', f.gstNumber.trim().toUpperCase());
      add('gstLegalName', f.restaurantName.trim());
    }
    if (on('fssai') && f.fssaiNumber.trim()) {
      add('fssaiNumber', f.fssaiNumber.trim());
      if (f.fssaiExpiry.trim()) add('fssaiExpiry', f.fssaiExpiry.trim());
    }
    add('bankName', f.bankName.trim());
    add('accountNumber', f.accountNumber.replace(/[\s-]/g, ''));
    add('ifscCode', f.ifscCode.trim().toUpperCase());
    add('accountType', f.accountType);
    if (f.upiId.trim()) add('upiId', f.upiId.trim());
    if (f.referralCode?.trim()) add('referralCode', f.referralCode.trim().toUpperCase());
    const extra = extraDocParts(extraDocs(docs), f); // the documents the admin added
    extra.texts.forEach(([k, v]) => add(k, v));
    [['panImage', on('pan') ? f.panImage : null], ['fssaiImage', on('fssai') ? f.fssaiImage : null], ['gstImage', gstOn ? f.gstImage : null], ['profileImage', f.profileImage], ...extra.photos].forEach(
      ([k, a]) => {
        appendPhoto(fd, k, a); // a photo already saved on the server goes as its reference, not the file again
      },
    );
    // this phone's push address goes with the application, so the decision (approved / not approved) reaches it
    const fcmToken = await pushTokenForSignIn();
    if (fcmToken) add('fcmToken', fcmToken);
    const d = await registerRestaurant(fd);
    return d?.restaurant || { restaurantName: f.restaurantName.trim() };
  };

  return <PartnerRegisterForm noun="restaurant" phone={phone} initial={initial} draftToken={draftToken} draft={draft} onBack={onBack} onSubmit={submit} onSubmitted={onSubmitted} />;
}
