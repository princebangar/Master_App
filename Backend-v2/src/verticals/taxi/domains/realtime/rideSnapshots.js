import { Customer } from '../../../../core/customers/customer.model.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { passengerView, driverView, DRIVER_CARD_FIELDS } from '../rides/ride.views.js';

const idOf = (v) => (v ? String(v._id || v) : null);

/**
 * What a socket sends about a ride, per audience. The stored ride carries the trip PIN, so a raw ride is NEVER sent: every
 * payload is built here from the views the REST API already uses (passenger: PIN until the trip starts, driver card; driver: the
 * passenger once assigned, never the PIN; admin: a small feed row, no PIN, no phones).
 */
export const createSnapshots = ({ Driver = TaxiDriver, Passenger = Customer } = {}) => {
    const driverDoc = (id) => (id ? Driver.findById(id).select(DRIVER_CARD_FIELDS).lean() : null);
    const passengerDoc = (id) => (id ? Passenger.findById(id).select('name phone').lean() : null);

    const forPassenger = async (ride) => passengerView(ride, await driverDoc(ride.driverId));
    const forDriver = async (ride) => driverView(ride, ride.liveStatus === 'searching' || !ride.driverId ? null : await passengerDoc(ride.userId));
    const forAdmin = (ride) => ({
        rideId: idOf(ride._id), request_id: ride.request_id, status: ride.status, liveStatus: ride.liveStatus,
        userId: idOf(ride.userId), driverId: idOf(ride.driverId), fare: Number(ride.fare || 0), paymentMethod: ride.paymentMethod,
        pickupLocation: ride.pickupLocation, dropLocation: ride.dropLocation, vehicleTypeId: idOf(ride.vehicleTypeId), updatedAt: ride.updatedAt,
    });
    const byAudience = (audience, ride) => (audience === 'passenger' ? forPassenger(ride) : audience === 'driver' ? forDriver(ride) : forAdmin(ride));

    return { forPassenger, forDriver, forAdmin, byAudience };
};
