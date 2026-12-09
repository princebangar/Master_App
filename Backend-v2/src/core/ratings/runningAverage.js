import { logger } from '../../platform/logger/logger.js';

/**
 * Adds one star rating to a store's or rider's average, in a single atomic update. `ratingSum` keeps the exact total so the
 * one-decimal average does not drift; a document that has only an average (older data) starts from average x count.
 * Never throws: the rating is already saved on the order, and a failed average must not fail the request.
 */
export const addRating = (Model, id, stars) => (id ? Model.collection.updateOne({ _id: id }, [
    { $set: {
        ratingSum: { $add: [{ $ifNull: ['$ratingSum', { $multiply: [{ $ifNull: ['$rating', 0] }, { $ifNull: ['$totalRatings', 0] }] }] }, stars] },
        totalRatings: { $add: [{ $ifNull: ['$totalRatings', 0] }, 1] },
    } },
    // half up (4.25 shows as 4.3); $round would round the half to even
    { $set: { rating: { $divide: [{ $floor: { $add: [{ $multiply: [{ $divide: ['$ratingSum', '$totalRatings'] }, 10] }, 0.5] } }, 10] } } },
]).catch((e) => logger.warn(`rating average not updated for ${id}: ${e.message}`)) : Promise.resolve());
