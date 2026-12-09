/**
 * The customer as the apps see it. Push tokens, internal flags and the address book never leave through here.
 * `id` and `_id` are both given: the older screens read one, the newer the other.
 */
export const toCustomerProfile = (c) => ({
    id: String(c._id),
    _id: String(c._id),
    phone: c.phone,
    countryCode: c.countryCode || '+91',
    name: c.name || '',
    email: c.email || '',
    profileImage: c.profileImage || '',
    dateOfBirth: c.dateOfBirth || null,
    anniversary: c.anniversary || null,
    gender: c.gender || '',
    referralCode: c.referralCode || '',
    isVerified: Boolean(c.isVerified),
    isActive: c.isActive !== false,
    role: 'USER',
    createdAt: c.createdAt,
});
