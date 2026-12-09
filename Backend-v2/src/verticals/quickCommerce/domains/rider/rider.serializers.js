import { privateLink } from '../../../../core/files/storage.js';
import { RIDER_DOCS } from '../../../../core/riders/riderDocs.js';

/**
 * How a rider looks to the rider's own app (login, /auth/me, profile). The shape is the one the rider screens read:
 *   documents.{aadhar,pan,drivingLicense} = { number, document }, documents.bankDetails, documents.photo,
 *   vehicle = { type, brand, number }, profileImage = { url }.
 * Identity documents come out as short-lived signed links (they are stored as private keys). The bank account number is
 * included because the owner edits it on the profile screen.
 */
export const toRiderProfile = (p) => {
    const photo = p.profilePhoto || '';
    return {
        _id: p._id,
        id: p._id,
        deliveryId: `DEL${String(p._id).slice(-6).toUpperCase()}`,
        name: p.name || '',
        phone: p.phone,
        countryCode: p.countryCode || '+91',
        email: p.email || '',
        status: p.status,
        rejectionReason: p.rejectionReason || '',
        isOnline: Boolean(p.isOnline),
        profileImage: photo ? { url: photo, publicId: '' } : null,
        location: { address: p.address || '', city: p.city || '', state: p.state || '' },
        vehicle: { type: p.vehicleType || 'bike', brand: p.vehicleBrand || '', number: p.vehicleNumber || '' },
        documents: {
            photo: photo || null,
            aadhar: { number: p.aadharNumber || '', document: p.aadharPhoto ? privateLink(p.aadharPhoto) : null },
            pan: { number: p.panNumber || '', document: p.panPhoto ? privateLink(p.panPhoto) : null },
            drivingLicense: { number: p.drivingLicenseNumber || '', document: p.drivingLicensePhoto ? privateLink(p.drivingLicensePhoto) : null },
            bankDetails: {
                accountHolderName: p.bank?.accountHolderName || '',
                accountNumber: p.bank?.accountNumber || '',
                ifscCode: p.bank?.ifscCode || '',
                bankName: p.bank?.bankName || '',
                upiId: p.bank?.upiId || '',
                upiQrCode: p.bank?.upiQrKey ? privateLink(p.bank.upiQrKey) : null,
            },
        },
        referralCode: p.referralCode || '',
        dob: p.dob || null, gender: p.gender || '', deliveryType: p.deliveryType || 'both',
        emergencyContact: { name: p.emergencyContact?.name || '', phone: p.emergencyContact?.phone || '' },
        vehicleExtra: {
            color: p.vehicleColor || '', rc: p.rcPhoto ? privateLink(p.rcPhoto) : null,
            frontPhoto: p.vehicleFrontPhoto ? privateLink(p.vehicleFrontPhoto) : null, backPhoto: p.vehicleBackPhoto ? privateLink(p.vehicleBackPhoto) : null,
        },
        licenceExpiry: p.drivingLicenseExpiry || null,
        rejectedDocs: (p.rejectedDocs || []).map((d) => ({ key: d.key, reason: d.reason || '' })),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
    };
};

/** What an applicant who was turned away gets back so the form can be filled in again (no identity numbers except the ones they typed). */
export const toRejectedApplicant = (p) => ({
    name: p.name, phone: p.phone, countryCode: p.countryCode, email: p.email, address: p.address, city: p.city, state: p.state,
    vehicleType: p.vehicleType, vehicleName: p.vehicleBrand, vehicleNumber: p.vehicleNumber,
    drivingLicenseNumber: p.drivingLicenseNumber, panNumber: p.panNumber, aadharNumber: p.aadharNumber,
    vehicleColor: p.vehicleColor || '', deliveryType: p.deliveryType || 'both', dob: p.dob || null, gender: p.gender || '',
    drivingLicenseExpiry: p.drivingLicenseExpiry || null, emergencyName: p.emergencyContact?.name || '', emergencyPhone: p.emergencyContact?.phone || '',
    // Which photos were turned away (with the reason for each) and where every photo on file can be seen. Empty rejectedDocs = any may be replaced.
    rejectedDocs: (p.rejectedDocs || []).map((d) => ({ key: d.key, reason: d.reason || '' })),
    docs: Object.fromEntries(RIDER_DOCS.map((d) => [d.key, p[d.key] ? (d.visibility === 'public' ? p[d.key] : privateLink(p[d.key])) : null])),
    profilePhoto: p.profilePhoto || null, aadharPhoto: p.aadharPhoto ? privateLink(p.aadharPhoto) : null,
    panPhoto: p.panPhoto ? privateLink(p.panPhoto) : null, drivingLicensePhoto: p.drivingLicensePhoto ? privateLink(p.drivingLicensePhoto) : null,
});
