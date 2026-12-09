import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles, requireApprovedDriver } from '../../../../core/auth/guards.js';
import { ok, parse, qs, isId } from '../catalog/lib.js';
import { offerView } from './ride.views.js';
import { createRideRoute } from './rideRoute.js';
import { readOfferPass } from './offerToken.js';
import { issueLocationToken } from '../../../../core/tracking/locationSharing.js';

/**
 * /api/v1/taxi/rides: one mount for both the passenger (USER token) and the driver (DRIVER token). Routes that exist for
 * one side say so with a guard; the shared ones (list, active, one ride, cancel) look at the role. A driver who is not
 * approved yet cannot reach any driver ride route.
 *
 * Request bodies are whitelisted by their schema (unknown keys are dropped): fares, distances and charges the app sends
 * are never read. The booking accepts the fields the passenger app already sends and refuses, by name, the ones that
 * belong to features not built yet (scheduled, bidding, intercity, parcel ...).
 */
const point = z.union([z.array(z.union([z.number(), z.string()])).min(2).max(3), z.object({ lat: z.any().optional(), lng: z.any().optional(), latitude: z.any().optional(), longitude: z.any().optional() }).passthrough()]);
const text = (max) => z.string().max(max);
const idLike = z.string().trim().refine(isId, 'Invalid id');
const stops = z.array(z.union([point, z.object({}).passthrough()])).max(10).optional();
// A parcel: what is sent (an id; the weight band's price is read from the database, never from here) and who is involved.
const goods = z.object({ goodsTypeId: idLike, weightSlotId: z.union([idLike, z.literal(''), z.null()]).optional() });
const parcel = z.object({ senderName: text(80).optional(), senderMobile: text(20).optional(), receiverName: text(80), receiverMobile: text(20), goodsTypeId: idLike, weightSlotId: z.union([idLike, z.literal(''), z.null()]).optional(), payer: text(12).optional(), description: text(300).optional(), instructions: text(400).optional() });

// An outstation trip: one way, or a round trip with the time to come back. Everything else (fare, days) is worked out on the server.
const outstationBody = z.object({ tripType: text(20).optional(), returnAt: z.string().max(40).optional(), passengers: z.coerce.number().int().min(1).max(12).optional() });

const schemas = {
    locations: z.object({ pickupCoords: point.optional(), dropCoords: point.optional(), pickup: point.optional(), drop: point.optional(), stops, rideType: text(30).optional(), service_location_id: z.string().optional() }),
    quote: z.object({ pickup: point, drop: point, stops, vehicleTypeIds: z.array(idLike).max(20).optional(), vehicleTypeId: idLike.optional(), transport_type: text(20).optional(), service_location_id: z.union([idLike, z.literal(''), z.null()]).optional(), promo_code: text(40).optional(), paymentMethod: text(20).optional(), goods: goods.optional(), serviceType: text(20).optional(), outstation: outstationBody.optional(), scheduledAt: z.string().max(40).optional() }),
    book: z.object({
        pickup: point, drop: point, stops, pickupAddress: text(300).optional(), dropAddress: text(300).optional(),
        vehicleTypeId: idLike.optional(), vehicleTypeIds: z.array(idLike).max(20).optional(), paymentMethod: text(20).optional(), insurancePlanId: z.union([idLike, z.literal(''), z.null()]).optional(),
        service_location_id: z.union([idLike, z.literal(''), z.null()]).optional(), transport_type: text(20).optional(), serviceType: text(20).optional(), outstation: outstationBody.optional(), intercity: z.any().optional(), bookingMode: text(20).optional(), scheduledAt: z.any().optional(),
        promo_code: text(40).optional(), clientRequestId: text(100).optional(), parcel: parcel.optional(), offeredFare: z.coerce.number().positive().max(1000000).optional(),
    }),
    status: z.object({ status: text(20), otp: z.union([z.string(), z.number()]).transform(String).optional() }),
    cancel: z.object({ reason: text(300).optional() }),
    feedback: z.object({ rating: z.coerce.number().int().min(1).max(5), comment: text(500).optional() }),
    location: z.object({ coordinates: point.optional(), lng: z.any().optional(), lat: z.any().optional(), latitude: z.any().optional(), longitude: z.any().optional(), heading: z.coerce.number().min(0).max(360).optional(), accuracy: z.coerce.number().min(0).max(100000).optional(), ageMs: z.coerce.number().min(0).max(86400000).optional() }),
};

const paging = (query) => ({ page: Math.max(1, parseInt(qs(query, 'page'), 10) || 1), limit: Math.min(100, Math.max(1, parseInt(qs(query, 'limit'), 10) || 20)) });
const paginator = (total, page, limit) => ({ total, current_page: page, last_page: Math.max(1, Math.ceil(total / limit)), per_page: limit });

/**
 * POST /offers/refuse: refuse an offer from the driver app's floating request card while the app is closed. No sign-in: the signed pass in the
 * offer push is the proof (it can refuse that one offer for that one driver, nothing else). Mounted ahead of every router that asks for a token.
 */
export const createOfferRefuseRouter = ({ limiters, dispatch }) => {
    const r = express.Router();
    r.post('/offers/refuse', limiters?.apiRateLimiter || ((_q, _s, n) => n()), asyncHandler(async (req, res) => {
        const pass = readOfferPass(parse(z.object({ pass: z.string().max(600) }), req.body).pass);
        if (!pass) throw ApiError.badRequest('This request is no longer valid.');
        ok(res, await dispatch.rejectRide({ rideId: pass.rideId, driverId: pass.driverId }));
    }));
    return r;
};

export const createRidesRouter = ({ auth, limiters, rides, lifecycle, dispatch, fare, settings, alternatives = null }) => {
    const r = express.Router();
    const passenger = requireRoles(ROLES.USER);
    const driver = [requireRoles(ROLES.DRIVER), requireApprovedDriver];
    const either = requireRoles(ROLES.USER, ROLES.DRIVER);
    const isDriver = (req) => req.user.role === ROLES.DRIVER;
    const rideId = (req) => { if (!isId(req.params.id)) throw ApiError.notFound('Ride not found'); return req.params.id; };
    const needApprovedDriver = (req) => { if (req.user.accountStatus !== 'approved') throw ApiError.forbidden('Your driver account is not approved yet.'); };

    r.use(auth.authenticate, limiters.apiRateLimiter);

    r.get('/app-settings/tip', either, asyncHandler(async (_req, res) => ok(res, await settings.tip())));

    const quoteHandler = asyncHandler(async (req, res) => {
        const b = parse(schemas.quote, req.body);
        ok(res, await rides.quote({ userId: req.user.userId, pickup: b.pickup, drop: b.drop, stops: b.stops, vehicleTypeIds: b.vehicleTypeIds || (b.vehicleTypeId ? [b.vehicleTypeId] : []), transport_type: b.transport_type, service_location_id: b.service_location_id || null, promo_code: b.promo_code, paymentMethod: b.paymentMethod, goods: b.goods, serviceType: b.serviceType, outstation: b.outstation, scheduledAt: b.scheduledAt }));
    });
    // The road between pickup and drop for the booking map (cosmetic: the fare is measured by the quote, not by this).
    const rideRoute = createRideRoute();
    r.post('/route', passenger, asyncHandler(async (req, res) => {
        const b = parse(z.object({ pickup: point, drop: point, stops }), req.body);
        ok(res, await rideRoute.routeFor({ pickup: b.pickup, drop: b.drop, stops: b.stops }));
    }));
    r.post('/quote', passenger, quoteHandler);
    r.post('/estimate', passenger, quoteHandler);

    r.post('/validate-location', passenger, asyncHandler(async (req, res) => {
        const b = parse(schemas.locations, req.body);
        const pickup = b.pickupCoords || b.pickup; const drop = b.dropCoords || b.drop;
        const { zone } = await fare.locate({ pickup, drop, stops: b.stops, serviceLocationId: b.service_location_id && isId(b.service_location_id) ? b.service_location_id : null });
        ok(res, { valid: true, zone: { id: String(zone._id), name: zone.name } });
    }));

    r.get('/available-drivers', passenger, asyncHandler(async (req, res) => {
        const vehicleTypeId = qs(req.query, 'vehicleTypeId');
        if (vehicleTypeId && !isId(vehicleTypeId)) throw ApiError.badRequest('Invalid vehicle type');
        const slId = qs(req.query, 'service_location_id');
        ok(res, await rides.availableDrivers({ vehicleTypeId: vehicleTypeId || null, lng: qs(req.query, 'lng'), lat: qs(req.query, 'lat'), serviceLocationId: slId && isId(slId) ? slId : null }));
    }));

    // ------------------------------------------------------------------------------------------------- driver-only
    r.get('/offers/pending', ...driver, asyncHandler(async (req, res) => {
        const pending = await dispatch.pendingOffersFor(req.user.userId);
        ok(res, { results: await Promise.all(pending.map(async ({ offer, ride }) => ({ ...offerView(ride, offer), counterChoices: await rides.counterChoicesForOffer(ride) }))) });
    }));

    r.get('/location-token', ...driver, asyncHandler(async (req, res) => ok(res, issueLocationToken('driver:taxi', req.user.userId))));
    r.patch('/location', ...driver, limiters.realtimeRateLimiter, asyncHandler(async (req, res) => {
        const b = parse(schemas.location, req.body);
        ok(res, await lifecycle.updateLocation({ driverId: req.user.userId, coordinates: b.coordinates ?? { lat: b.lat ?? b.latitude, lng: b.lng ?? b.longitude }, heading: b.heading ?? null, accuracy: b.accuracy ?? null, ageMs: b.ageMs ?? 0 }));
    }));

    // ----------------------------------------------------------------------------------------------- list / active
    r.get('/active/me', either, asyncHandler(async (req, res) => {
        const ride = isDriver(req) ? (needApprovedDriver(req), await lifecycle.activeRideForDriver(req.user.userId)) : await rides.activeRideForPassenger(req.user.userId);
        if (!ride) throw ApiError.notFound('No active ride');
        ok(res, ride);
    }));

    r.get('/', either, asyncHandler(async (req, res) => {
        const { page, limit } = paging(req.query);
        const category = ['ongoing', 'scheduled', 'completed', 'cancelled'].includes(qs(req.query, 'category')) ? qs(req.query, 'category') : 'all';
        const out = isDriver(req) ? (needApprovedDriver(req), await lifecycle.listForDriver(req.user.userId, { page, limit, category })) : await rides.listForPassenger(req.user.userId, { page, limit, category });
        ok(res, { results: out.results, paginator: paginator(out.total, page, limit), pagination: { page, limit, total: out.total } });
    }));

    // ------------------------------------------------------------------------------------------------- booking
    r.post('/', passenger, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const b = parse(schemas.book, req.body);
        const out = await rides.createRide({ userId: req.user.userId, body: b, idempotencyKey: req.get('Idempotency-Key') || '' });
        ok(res, { ride: out.ride, realtime: { rideId: out.ride.id } }, out.replayed ? 'Ride already booked' : 'Ride requested', out.replayed ? 200 : 201);
    }));

    r.post('/:id/accept', ...driver, asyncHandler(async (req, res) => {
        const out = await dispatch.acceptRide({ rideId: rideId(req), driverId: req.user.userId });
        ok(res, { ride: await lifecycle.viewFor(out.ride) }, out.replayed ? 'Already accepted' : 'Ride accepted');
    }));
    r.post('/:id/reject', ...driver, asyncHandler(async (req, res) => ok(res, await dispatch.rejectRide({ rideId: rideId(req), driverId: req.user.userId }))));

    r.patch('/:id/status', ...driver, asyncHandler(async (req, res) => {
        const b = parse(schemas.status, req.body); // fare, baseFare, waiting/time/distance/additional charges in the body are deliberately not part of the schema
        const out = await lifecycle.updateStatus({ rideId: rideId(req), driverId: req.user.userId, status: b.status, otp: b.otp });
        ok(res, out.ride, 'Ride updated');
    }));

    r.patch('/:id/cancel', either, asyncHandler(async (req, res) => {
        const b = parse(schemas.cancel, req.body);
        if (isDriver(req)) {
            needApprovedDriver(req);
            const ride = await dispatch.driverCancelRide({ rideId: rideId(req), driverId: req.user.userId, reason: b.reason || 'Driver cancelled' });
            return ok(res, { ride: await lifecycle.viewFor(ride) }, 'Ride cancelled; it has been offered to other drivers');
        }
        const out = await rides.cancelByPassenger({ rideId: rideId(req), userId: req.user.userId, reason: b.reason || 'User cancelled' });
        return ok(res, { ride: out.ride, cancellationBill: { cancellationFee: out.fee } }, 'Ride cancelled');
    }));

    // bidding: a driver counters an offer; the passenger sees the counters and takes one
    r.post('/:id/counter', ...driver, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const out = await rides.counterOffer({ rideId: rideId(req), driverId: req.user.userId, amount: Number(req.body?.amount) });
        ok(res, out, 'Offer sent');
    }));
    r.get('/:id/bids', passenger, asyncHandler(async (req, res) => ok(res, await rides.listBids({ rideId: rideId(req), userId: req.user.userId }))));
    r.post('/:id/bids/:bidId/accept', passenger, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const out = await rides.acceptBid({ rideId: rideId(req), userId: req.user.userId, bidId: req.params.bidId });
        ok(res, out, 'Driver confirmed');
    }));
    r.post('/:id/bids/:bidId/reject', passenger, asyncHandler(async (req, res) => ok(res, await rides.rejectBid({ rideId: rideId(req), userId: req.user.userId, bidId: req.params.bidId }), 'Offer declined')));
    r.post('/:id/boost', passenger, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        const b = parse(z.object({ amount: z.coerce.number().int().positive().max(1000) }), req.body);
        const out = await rides.boostFare({ rideId: rideId(req), userId: req.user.userId, amount: b.amount });
        ok(res, { ride: out.ride, added: out.added }, `Fare raised by ₹${out.added}`);
    }));

    // Another ride type, only with the passenger's say-so: take one of the options the ride shows, or keep waiting for the chosen type.
    r.post('/:id/alternatives/switch', passenger, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        if (!alternatives) throw ApiError.notFound('Not available');
        const b = parse(z.object({ vehicleTypeId: idLike }), req.body);
        const out = await alternatives.switchVehicle({ rideId: rideId(req), userId: req.user.userId, vehicleTypeId: b.vehicleTypeId });
        ok(res, { ride: await rides.getRideForPassenger(out.rideId, req.user.userId), fare: out.fare, name: out.name, promoDropped: out.promoDropped }, `Now looking for a ${out.name || 'ride'}`);
    }));
    r.post('/:id/alternatives/dismiss', passenger, limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => {
        if (!alternatives) throw ApiError.notFound('Not available');
        const out = await alternatives.dismiss({ rideId: rideId(req), userId: req.user.userId });
        ok(res, { ride: await rides.getRideForPassenger(out.rideId, req.user.userId) }, 'We will keep looking');
    }));

    r.patch('/:id/feedback', passenger, asyncHandler(async (req, res) => {
        const b = parse(schemas.feedback, req.body);
        ok(res, await rides.giveFeedback({ rideId: rideId(req), userId: req.user.userId, rating: b.rating, comment: b.comment }), 'Thanks for your feedback');
    }));

    r.get('/:id', either, asyncHandler(async (req, res) => {
        ok(res, isDriver(req) ? (needApprovedDriver(req), await lifecycle.getRideForDriver(rideId(req), req.user.userId)) : await rides.getRideForPassenger(rideId(req), req.user.userId));
    }));

    return r;
};
