import mongoose from 'mongoose';

/**
 * Home-services settings: ONE document (`key: 'main'`, collection `sv_settings`), edited from the admin panel. Nothing in here is
 * hard-coded in the services code; every rule below is read from this document when it is needed.
 *
 *   commissionPercent        platform's cut of a completed job
 *   waveSeconds              how long one wave of workers has to accept before the next wave is asked
 *   maxSearchMinutes         after this the booking becomes `no_worker` and prepaid money is refunded
 *   slotBufferMinutes        gap kept after a job (on top of the service's own duration) before the same worker can take another
 *   cashLimitPaise           cash a worker may owe the platform before new jobs stop (0 = no limit)
 *   cancelCharges            what a customer pays for cancelling, per stage; { type: 'flat' (paise) | 'percent', value }
 *   workerDocuments          the documents a worker must / may upload when signing up
 *   bookingDaysAhead         how many days (today included) a customer can pick from when scheduling
 *   timeWindows              the arrival windows a customer picks from ("1:00 pm - 3:00 pm"), as 'HH:MM' in India time
 *
 * There is deliberately no tax or platform fee here: this version has none.
 */
const chargeSchema = new mongoose.Schema(
    { type: { type: String, enum: ['flat', 'percent'], default: 'flat' }, value: { type: Number, default: 0, min: 0 } },
    { _id: false },
);

const documentSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, trim: true, lowercase: true },
        label: { type: String, required: true, trim: true },
        required: { type: Boolean, default: false },
        active: { type: Boolean, default: true },
    },
    { _id: false },
);

const windowSchema = new mongoose.Schema(
    {
        start: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
        end: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/ },
        active: { type: Boolean, default: true },
    },
    { _id: false },
);
export const DEFAULT_TIME_WINDOWS = Object.freeze(['08:00', '10:00', '12:00', '14:00', '16:00', '18:00'].map((start) => ({ start, end: `${String(Number(start.slice(0, 2)) + 2).padStart(2, '0')}:00`, active: true })));

const settingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'main', unique: true },
        commissionPercent: { type: Number, default: 15, min: 0, max: 100 },
        waveSeconds: { type: Number, default: 60, min: 10, max: 600 },
        maxSearchMinutes: { type: Number, default: 5, min: 1, max: 60 },
        slotBufferMinutes: { type: Number, default: 30, min: 0, max: 480 },
        cashLimitPaise: { type: Number, default: 0, min: 0 },
        cancelCharges: {
            accepted: { type: chargeSchema, default: () => ({ type: 'flat', value: 0 }) },
            onTheWay: { type: chargeSchema, default: () => ({ type: 'flat', value: 0 }) },
            // Default: charge only once the worker has arrived
            arrived: { type: chargeSchema, default: () => ({ type: 'percent', value: 20 }) },
        },
        workerDocuments: { type: [documentSchema], default: () => [{ key: 'id_proof', label: 'ID proof', required: true, active: true }] },
        bookingDaysAhead: { type: Number, default: 10, min: 1, max: 30 },
        timeWindows: { type: [windowSchema], default: () => DEFAULT_TIME_WINDOWS.map((w) => ({ ...w })) },
    },
    { collection: 'sv_settings', timestamps: true },
);

export const SVSettings = mongoose.models.SVSettings || mongoose.model('SVSettings', settingsSchema);

/** The settings document, created with the defaults on first use. Safe to call from two requests at once. */
export const getSettings = async () => {
    const existing = await SVSettings.findOne({ key: 'main' }).lean();
    if (existing) return existing;
    try { await SVSettings.create({ key: 'main' }); } catch (err) { if (err?.code !== 11000) throw err; }
    return SVSettings.findOne({ key: 'main' }).lean();
};
