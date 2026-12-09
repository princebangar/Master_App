import mongoose from 'mongoose';
import { can } from '../../../../core/identity/permissions.js';
import { TaxiRide } from '../rides/ride.model.js';

const isRideId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v) && mongoose.Types.ObjectId.isValid(v);

/**
 * Who may be in a ride's room: its own passenger, the driver it is assigned to, and an admin who may read taxi rides.
 * Everyone else (another passenger, a driver the ride is not assigned to, a food rider or restaurant, a malformed or unknown
 * id) gets `null`, and the caller answers all of those the same way, so a refusal never says whether the ride exists.
 *
 *   authorize(identity, rideId) -> { rideId, as: 'passenger' | 'driver' | 'admin', ride } | null
 */
export const createRideAccess = ({ Ride = TaxiRide } = {}) => ({
    isRideId,
    authorize: async (identity, rawId) => {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!identity || !isRideId(id)) return null;
        const ride = await Ride.findById(id).select('userId driverId status liveStatus').lean();
        if (!ride) return null;
        let as = null;
        if (identity.role === 'USER') as = String(ride.userId) === identity.userId ? 'passenger' : null;
        else if (identity.role === 'DRIVER') as = ride.driverId && String(ride.driverId) === identity.userId ? 'driver' : null;
        else if (identity.admin && can(identity.admin, 'taxi_rides', 'read')) as = 'admin';
        return as ? { rideId: String(ride._id), as, ride } : null;
    },
});
