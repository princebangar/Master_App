// Bulk prices for one unit (or one product sold without units): "from 12 units, each costs 18". Pure helpers, no React, so they can be tested alone.
// The form holds rows of text ({ qty, price }); the server wants numbers ({ minQty, unitPrice }).

export const blankSlab = () => ({ qty: '', price: '' });

/** The rows to show for what the server has (a plain list of { minQty, unitPrice }). */
export const slabsToRows = list => (Array.isArray(list) ? list : []).map(s => ({ qty: String(s.minQty ?? ''), price: String(s.unitPrice ?? '') }));

/** The list to send: rows with something typed, as numbers. */
export const rowsToSlabs = rows => (rows || []).filter(r => r.qty !== '' || r.price !== '').map(r => ({ minQty: Number(r.qty), unitPrice: Number(r.price) }));

/** A key to tell whether the rows differ from what was loaded (so an untouched list is not sent back and cannot wipe or re-review anything). */
export const slabsKey = rows => JSON.stringify(rowsToSlabs(rows));

const r2 = n => Math.round(n * 100) / 100;

/**
 * The first thing wrong with the rows, or '' when they are fine. `price` is what one unit costs now; `maxDiscount` is the admin's ceiling in
 * percent (null = no ceiling known). The server checks the same rules again, so this only saves the seller a round trip.
 */
export const slabProblem = (rows, price, maxDiscount) => {
  const typed = (rows || []).filter(r => r.qty !== '' || r.price !== '');
  const unit = Number(price);
  let prevQty = 1;
  let prevPrice = unit;
  for (let i = 0; i < typed.length; i += 1) {
    const minQty = Number(typed[i].qty);
    const unitPrice = Number(typed[i].price);
    const n = i + 1;
    if (typed[i].qty === '' || !Number.isInteger(minQty) || minQty < 2) return `Row ${n}: the quantity must be a whole number of 2 or more.`;
    if (typed[i].price === '' || !(unitPrice >= 0)) return `Row ${n}: enter the price per unit.`;
    if (i > 0 && minQty <= prevQty) return `Row ${n}: the quantity must be more than the row above.`;
    if (unit > 0 && unitPrice >= prevPrice) return `Row ${n}: the price must be lower than ${prevPrice}.`;
    if (unit > 0 && maxDiscount != null && unitPrice < r2(unit * (1 - maxDiscount / 100))) {
      return `Row ${n}: that is more than ${maxDiscount}% off. The lowest price allowed is ${r2(unit * (1 - maxDiscount / 100))}.`;
    }
    prevQty = minQty;
    prevPrice = unitPrice;
  }
  return '';
};

/** "12% off" for the row, or '' when the price is not below the unit price. */
export const percentOff = (price, unit) => {
  const p = Number(price);
  const u = Number(unit);
  if (!(u > 0) || !(p >= 0) || p >= u || price === '') return '';
  return `${Math.round((1 - p / u) * 1000) / 10}% off`;
};
