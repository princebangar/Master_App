/** The cart line a server line belongs to: the dish and its size. */
export const bogoKey = l => `${l?.itemId || ''}|${l?.variantId || ''}`;

/**
 * What a buy-one-get-one offer gave on this price: `savings` (item price of the free units) and `notes`, one line of text per
 * dish and size that has free units. `lines` are the server's priced lines; a free unit comes back as its own line (isBogoFree).
 */
export function bogoSummary(lines, bogo) {
  const free = {};
  (lines || []).forEach(l => {
    if (!l?.isBogoFree) return;
    const k = bogoKey(l);
    free[k] = { units: (free[k]?.units || 0) + (Number(l.quantity) || 0), rule: l.bogo };
  });
  const notes = {};
  Object.keys(free).forEach(k => {
    const { units, rule } = free[k];
    if (units > 0) notes[k] = rule ? `${units} free (Buy ${rule.buyQty} Get ${rule.getQty})` : `${units} free with offer`;
  });
  return { savings: Math.round((Number(bogo?.savings) || 0) * 100) / 100, notes };
}

/** The note for each cart line, by cart line id. Two lines of one dish and size (other add-ons) share one note, on the first. */
export function bogoLineNotes(items, notes) {
  const out = {};
  const used = new Set();
  (items || []).forEach(i => {
    const k = bogoKey(i);
    if (notes?.[k] && !used.has(k)) {
      used.add(k);
      out[i.id] = notes[k];
    }
  });
  return out;
}
