/**
 * Freeze a value and everything inside it.
 *
 * Object.freeze is SHALLOW: freezing a table of rules freezes only the outer object, leaving
 * every entry and every list inside it editable at run time, so one stray assignment anywhere
 * could quietly change a business rule (let a restaurant mark an order delivered, or change a
 * setting's default). Rule tables are frozen with this instead.
 *
 * Functions are left as they are (a validator is data the table points at, not part of it).
 */
export const deepFreeze = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
};
