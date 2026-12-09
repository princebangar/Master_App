import mongoose from 'mongoose';

/**
 * Gap-free-ish, collision-free sequences (order numbers, invoice numbers).
 *
 * The old backend built an order number from the last four digits of the clock plus three
 * random digits. That is about nine million values with a unique index on top, so around
 * ten thousand orders it starts producing duplicates, and the order whose number collided
 * simply fails to be created. A counter cannot collide: MongoDB applies the increment as one
 * atomic operation per key.
 *
 * Gaps can still appear (a number is taken, then the write that wanted it fails); that is
 * fine for an order number, which only has to be unique, not consecutive.
 */
const counterSchema = new mongoose.Schema(
    { _id: { type: String }, seq: { type: Number, required: true } },
    { collection: 'counters', versionKey: false },
);

export const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);

/**
 * The next number for `key`, starting at `start` the first time.
 * A pipeline update, so "start there if it does not exist, else add one" is one step and
 * two simultaneous first calls cannot both get `start`.
 */
export const nextSequence = async (key, { start = 1 } = {}) => {
    if (!key || typeof key !== 'string') throw new Error('nextSequence needs a key');
    if (!Number.isSafeInteger(start) || start < 1) throw new Error('start must be a positive integer');
    const doc = await Counter.findOneAndUpdate(
        { _id: key },
        [{ $set: { seq: { $add: [{ $ifNull: ['$seq', start - 1] }, 1] } } }],
        { upsert: true, new: true },
    ).lean();
    return doc.seq;
};
