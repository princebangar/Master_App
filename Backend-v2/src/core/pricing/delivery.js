import { round2 } from './money.js';

/**
 * Delivery pricing: what the customer pays for the trip and what the rider earns.
 * Pure; the settings lookup that decides WHICH table or formula applies lives with the
 * caller (core/settings), so this file can be tested with plain numbers.
 *
 * Two models, newest first:
 *
 * FORMULA (Master > Delivery earnings)
 *     customer pays  = base fee for the first N km  + per km after that
 *     rider earns    = base pay for the first N km  + per km after that
 *     platform keeps = the difference
 *   Both sides are set directly. Optional min/max clamp the customer fee. Distance
 *   bands (mode 'bands') repeat the same two lines per band, measured from its start.
 *
 * SLAB TABLE (the older distance-band table)
 *   A band charges a flat customer fee, or a per-km rate over the whole trip when the
 *   flat fee is 0, plus `extraPerKm` for every km above the band's start. Rider pay is
 *   decided by the caller (fee less an admin commission %, or a base payout).
 */

const km0 = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

const num = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
};

function money(v, label) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be 0 or more`);
    return round2(n);
}

function optionalMoney(v, label) {
    if (v === null || v === undefined || v === '') return null;
    return money(v, label);
}

function side(raw = {}, who) {
    return {
        base: money(raw.base, `${who}: base`),
        includedKm: money(raw.includedKm, `${who}: km covered by the base`),
        perKm: money(raw.perKm, `${who}: per km`),
    };
}

/** Validates and cleans a formula; used when an admin saves one. Throws a readable reason. */
export function normalizeFormula(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('The delivery formula is missing');
    const mode = raw.mode === 'bands' ? 'bands' : 'simple';
    const out = {
        mode,
        customer: side(raw.customer, 'Customer'),
        rider: side(raw.rider, 'Rider'),
        minFee: optionalMoney(raw.minFee, 'Minimum delivery fee'),
        maxFee: optionalMoney(raw.maxFee, 'Maximum delivery fee'),
        bands: [],
    };
    if (out.minFee !== null && out.maxFee !== null && out.maxFee < out.minFee) {
        throw new Error('The maximum delivery fee must be at least the minimum');
    }
    if (mode === 'bands') {
        const rows = Array.isArray(raw.bands) ? raw.bands : [];
        if (!rows.length) throw new Error('Add at least one distance band');
        out.bands = rows
            .map((r, i) => {
                const at = `Band ${i + 1}`;
                const fromKm = money(r?.fromKm, `${at}: from`);
                const toKm = r?.toKm === null || r?.toKm === undefined || r?.toKm === '' ? null : money(r.toKm, `${at}: to`);
                if (toKm !== null && toKm <= fromKm) throw new Error(`${at}: "to" must be more than "from"`);
                return {
                    fromKm,
                    toKm,
                    customerFee: money(r?.customerFee, `${at}: customer fee`),
                    customerPerKm: money(r?.customerPerKm, `${at}: customer per km`),
                    riderPay: money(r?.riderPay, `${at}: rider pay`),
                    riderPerKm: money(r?.riderPerKm, `${at}: rider per km`),
                };
            })
            .sort((a, b) => a.fromKm - b.fromKm);
        if (out.bands[0].fromKm !== 0) throw new Error('The first band must start at 0 km');
        for (let i = 1; i < out.bands.length; i += 1) {
            const prev = out.bands[i - 1];
            if (prev.toKm === null) throw new Error(`Band ${i}: only the last band can be open ended`);
            if (out.bands[i].fromKm !== prev.toKm) {
                throw new Error(`Band ${i + 1} must start where band ${i} ends (${prev.toKm} km)`);
            }
        }
    }
    return out;
}

/** The band a trip falls in: the one containing it, else the last one. */
function bandFor(bands, km) {
    return bands.find((b) => km >= b.fromKm && (b.toKm === null || km < b.toKm)) || bands[bands.length - 1];
}

/**
 * What a trip of `distanceKm` costs the customer and pays the rider, under a formula.
 * @returns {{customerFee:number, riderPay:number, platformKeeps:number, distanceKm:number, band:object|null}}
 */
export function priceDelivery(formula, distanceKm) {
    const km = round2(km0(distanceKm));
    let fee;
    let pay;
    let band = null;
    if (formula?.mode === 'bands' && Array.isArray(formula.bands) && formula.bands.length) {
        band = bandFor(formula.bands, km);
        const past = Math.max(0, km - band.fromKm);
        fee = band.customerFee + band.customerPerKm * past;
        pay = band.riderPay + band.riderPerKm * past;
    } else {
        const c = formula?.customer || {};
        const r = formula?.rider || {};
        fee = num(c.base) + num(c.perKm) * Math.max(0, km - num(c.includedKm));
        pay = num(r.base) + num(r.perKm) * Math.max(0, km - num(r.includedKm));
    }
    if (formula?.minFee != null) fee = Math.max(fee, Number(formula.minFee));
    if (formula?.maxFee != null) fee = Math.min(fee, Number(formula.maxFee));
    fee = round2(fee);
    pay = round2(pay);
    return { customerFee: fee, riderPay: pay, platformKeeps: round2(fee - pay), distanceKm: km, band };
}

/**
 * Which slab a distance falls in. An exact match, else the highest slab whose floor the
 * distance clears, else the lowest slab. Those fallbacks are what stop a trip beyond the
 * last slab pricing at zero.
 */
export function pickSlab(slabs, distanceKm) {
    const d = Number(distanceKm);
    if (!Number.isFinite(d) || d < 0) return null;
    const list = Array.isArray(slabs) ? slabs : [];
    if (!list.length) return null;

    const sorted = [...list].sort((a, b) => num(a.minDistance) - num(b.minDistance));
    const matched = sorted.find((r) => {
        const min = num(r.minDistance, 0);
        const max = r.maxDistance == null ? null : num(r.maxDistance, null);
        return d >= min && (max == null || d < max);
    });
    if (matched) return matched;

    const lower = [...sorted].reverse().find((r) => d >= num(r.minDistance, 0));
    return lower || sorted[0] || null;
}

/**
 * What a slab charges for a trip of this length: its flat customer fee (or its per-km
 * rate over the whole trip when the flat fee is 0), plus `extraPerKm` for every km above
 * the slab's start. The extra is what makes an open-ended last slab work: without it a
 * 45 km delivery pays the same as a 5.5 km one. extraPerKm 0 leaves a slab exactly flat.
 */
export function bandFee(band, distanceKm) {
    const d = Number(distanceKm);
    const km = Number.isFinite(d) && d > 0 ? d : 0;
    if (!band) return { fee: 0, base: 0, extraKm: 0, extra: 0 };

    const flat = num(band.userDeliveryFee, 0);
    const perKm = num(band.commissionPerKm, 0);
    const base = flat > 0 ? flat : Math.max(0, perKm * km);

    const extraRate = num(band.extraPerKm, 0);
    const extraKm = extraRate > 0 ? Math.max(0, km - num(band.minDistance, 0)) : 0;
    const extra = round2(extraRate * extraKm);

    return {
        fee: round2(base + extra),
        base: round2(base),
        extraKm: round2(extraKm),
        extra,
    };
}

/**
 * Rider pay under the slab table: the customer's fee less the admin's commission % for
 * that slab. Returns both halves so the order can record what the platform kept.
 */
export function slabRiderEarning(fee, commissionPercent = 0) {
    const percent = Math.min(100, Math.max(0, num(commissionPercent)));
    const adminAmount = round2(fee * (percent / 100));
    return {
        adminDeliveryCommissionPercent: round2(percent),
        adminDeliveryCommissionAmount: adminAmount,
        riderEarning: round2(Math.max(0, fee - adminAmount)),
    };
}

/**
 * The rider's incentive on top of the trip, when the order is big enough:
 * `incentivePercent` of the item subtotal once it reaches `minOrderAmount`.
 */
export function riderIncentive({ isEnabled, minOrderAmount, incentivePercent }, subtotal) {
    const percent = round2(Math.min(100, Math.max(0, num(incentivePercent))));
    const threshold = round2(Math.max(0, num(minOrderAmount)));
    const eligible = isEnabled === true
        && Number.isFinite(subtotal)
        && subtotal >= threshold
        && percent > 0;
    return {
        enabled: isEnabled === true,
        percent,
        eligible,
        amount: eligible ? round2(subtotal * (percent / 100)) : 0,
    };
}
