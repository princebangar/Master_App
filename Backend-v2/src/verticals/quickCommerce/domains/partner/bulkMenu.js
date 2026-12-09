import ExcelJS from 'exceljs';
import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * The bulk menu sheet: the old "Menu Template" columns, in the old order, so a file filled in for the old backend still
 * imports. Read as .xlsx (what the panel downloads and uploads) or as CSV with the same columns (row 1 is the header).
 * Parsing only: turning a row into a dish (and every approval/price rule) is the menu service's job.
 */
export const BULK_COLUMNS = [
    ['category', 'Category*'], ['name', 'Item Name*'], ['description', 'Description'], ['price', 'Base Price*'],
    ['foodType', 'Food Type (Veg/Non-Veg)*'], ['isRecommended', 'Recommended (Yes/No)'], ['prepTime', 'Preparation Time*'], ['imageUrl', 'Image URL'],
    ['v1Name', 'Variant 1 Name'], ['v1Price', 'Variant 1 Price'], ['v2Name', 'Variant 2 Name'], ['v2Price', 'Variant 2 Price'], ['v3Name', 'Variant 3 Name'], ['v3Price', 'Variant 3 Price'],
    ['discountPercent', 'Discount %'], ['mrp', 'MRP'], ['isAvailable', 'Available (Yes/No)'], ['minOrderQuantity', 'Min Order Qty'], ['maxOrderQuantity', 'Max Order Qty'],
    ['packagingCharge', 'Packaging Charge'], ['approvalStatus', 'Approval Status (read-only)'],
];
export const MAX_BULK_ROWS = 500;
const KEYS = BULK_COLUMNS.map(([k]) => k);
const normHeader = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9%]/g, '');
const HEADER_TO_KEY = new Map(BULK_COLUMNS.flatMap(([k, h]) => [[normHeader(h), k], [normHeader(k), k]]));

/** A value a spreadsheet would run as a formula is defused with a leading quote (CSV export of existing dishes). */
const csvCell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A size's price as the owner entered it (before the dish's discount), which is what an upload reads back. */
const listed = (size) => size?.basePrice ?? size?.price ?? '';

const rowOfItem = (item) => {
    const v = Array.isArray(item.variants) && item.variantsEnabled !== false ? item.variants.slice(0, 3) : [];
    return {
        category: item.categoryName || '', name: item.name || '', description: item.description || '',
        price: Number(item.basePrice ?? item.price ?? 0), foodType: item.foodType === 'Veg' ? 'Veg' : 'Non-Veg',
        isRecommended: item.isRecommended === true ? 'Yes' : 'No', prepTime: item.preparationTime || '', imageUrl: item.image || '',
        v1Name: v[0]?.name || '', v1Price: listed(v[0]), v2Name: v[1]?.name || '', v2Price: listed(v[1]), v3Name: v[2]?.name || '', v3Price: listed(v[2]),
        discountPercent: Number(item.discountPercent ?? 0), mrp: item.mrp ?? '', isAvailable: item.isAvailable === false ? 'No' : 'Yes',
        minOrderQuantity: item.minOrderQuantity ?? '', maxOrderQuantity: item.maxOrderQuantity ?? '',
        packagingCharge: item.packagingCharge?.isEnabled ? (item.packagingCharge?.amount ?? 0) : '', approvalStatus: item.approvalStatus || '',
    };
};

/**
 * The sheet names its sizes but carries no ids, add-ons or limits. A size with the same name as one of the dish's keeps that identity
 * (so combos, add-ons and stock still point at it), and sizes beyond the sheet's three columns are left as they are.
 */
export const keepSizes = (dish, sheet) => {
    const waiting = dish.pendingEdit?.status === 'pending' ? dish.pendingEdit.changes?.variants : null;
    const current = JSON.parse(JSON.stringify(waiting ?? (dish.variants || []).map((v) => v.toObject?.() || v)));
    const key = (v) => String(v.name || '').trim().toLowerCase();
    const identity = (v) => ({
        ...(v._id ? { _id: String(v._id) } : {}),
        addons: (v.addons || []).map((a) => ({ addonId: String(a.addonId), price: a.price ?? null })), addonIds: (v.addonIds || []).map(String),
        ...(v.minOrderQuantity != null ? { minOrderQuantity: v.minOrderQuantity } : {}), ...(v.maxOrderQuantity != null ? { maxOrderQuantity: v.maxOrderQuantity } : {}),
    });
    const byName = new Map(current.map((v) => [key(v), v]));
    const out = sheet.map((v) => (byName.has(key(v)) ? { ...identity(byName.get(key(v))), name: byName.get(key(v)).name, price: v.price, basePrice: v.price } : v));
    const named = new Set(sheet.map(key));
    for (const v of current.slice(3)) if (!named.has(key(v))) out.push({ ...identity(v), name: v.name, price: v.basePrice ?? v.price, basePrice: v.basePrice ?? v.price });
    return out;
};

/** The template, pre-filled with the restaurant's existing dishes (combos excluded: they have their own screen). */
export const buildTemplate = async (items = [], format = 'xlsx') => {
    const dishes = items.filter((i) => i.isCombo !== true);
    if (format === 'csv') {
        const lines = [BULK_COLUMNS.map(([, h]) => h).join(',')];
        for (const it of dishes) { const r = rowOfItem(it); lines.push(KEYS.map((k) => csvCell(r[k])).join(',')); }
        if (!dishes.length) lines.push(['Starters', 'Paneer Tikka', 'Spicy marinated paneer', 250, 'Veg', 'Yes', '20-25 mins', '', 'Half', 150, 'Full', 280].map(csvCell).join(','));
        return { body: Buffer.from(`﻿${lines.join('\n')}\n`, 'utf8'), type: 'text/csv; charset=utf-8', filename: 'Bulk_Menu_Template.csv' };
    }
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Menu Template');
    sheet.columns = BULK_COLUMNS.map(([key, header]) => ({ header, key, width: Math.max(14, header.length + 2) }));
    sheet.getRow(1).font = { bold: true };
    for (const it of dishes) sheet.addRow(rowOfItem(it));
    // The bound is computed ONCE: touching a cell creates its row, so `sheet.rowCount` grows inside this loop.
    const lastRow = Math.max(sheet.rowCount, 1) + 200;
    for (let i = 2; i <= lastRow; i += 1) {
        sheet.getCell(`E${i}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Veg,Non-Veg"'] };
        sheet.getCell(`F${i}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
        sheet.getCell(`Q${i}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
    }
    const example = wb.addWorksheet('Example (not imported)');
    example.columns = BULK_COLUMNS.map(([key, header]) => ({ header, key, width: Math.max(14, header.length + 2) }));
    example.addRow({ category: 'Starters', name: 'Paneer Tikka', description: 'Spicy marinated paneer grilled to perfection', price: 250, foodType: 'Veg', isRecommended: 'Yes', prepTime: '20-25 mins', v1Name: 'Half', v1Price: 150, v2Name: 'Full', v2Price: 280 });
    return { body: Buffer.from(await wb.xlsx.writeBuffer()), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: 'Bulk_Menu_Template.xlsx' };
};

// ------------------------------------------------------------------------------------------------ reading a file
const cellText = (v) => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'object') {
        if (v.richText) return v.richText.map((t) => t.text).join('').trim();
        if (v.hyperlink) return String(v.text ?? v.hyperlink).trim();
        if (v.result !== undefined) return String(v.result).trim();
        if (v.text !== undefined) return String(v.text).trim();
        return '';
    }
    return String(v).trim();
};

/** RFC 4180-ish: quoted fields, doubled quotes, commas and newlines inside quotes. */
export const parseCsv = (text) => {
    const rows = []; let row = []; let cell = ''; let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else cell += ch;
        } else if (ch === '"' && cell === '') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i += 1;
            row.push(cell); rows.push(row); row = []; cell = '';
        } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
};

const unreadable = (buf) => {
    if (buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
        return 'This is an old-format .xls file, which cannot be read. Save it as "Excel Workbook (.xlsx)" or as CSV and upload that.';
    }
    return 'That file is not an .xlsx workbook or a CSV file. Download the template, fill it in, and upload it without changing the format.';
};

/**
 * File bytes -> [{ row, values: { category, name, ... } }] (row = the sheet's own row number). Row 1 is the header; when it
 * names the template's columns they are matched by name, otherwise by position. Blank rows are skipped.
 */
export const readSheet = async (buffer) => {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    if (!buf.length) throw ApiError.badRequest('The file is empty');
    let grid;
    if (buf.subarray(0, 2).toString('latin1') === 'PK') {
        const wb = new ExcelJS.Workbook();
        try { await wb.xlsx.load(buf); } catch { throw ApiError.badRequest(unreadable(buf), { code: 'BAD_FILE' }); }
        const sheet = wb.worksheets[0];
        if (!sheet) throw ApiError.badRequest(unreadable(buf), { code: 'BAD_FILE' });
        grid = [];
        sheet.eachRow({ includeEmpty: false }, (r, n) => {
            if (grid.length > MAX_BULK_ROWS + 1) return;
            const vals = []; for (let c = 1; c <= Math.max(r.cellCount, KEYS.length); c += 1) vals.push(cellText(r.getCell(c).value));
            grid.push({ n, vals });
        });
    } else {
        if (buf.includes(0)) throw ApiError.badRequest(unreadable(buf), { code: 'BAD_FILE' });
        const text = buf.toString('utf8').replace(/^﻿/, '');
        grid = parseCsv(text).map((vals, i) => ({ n: i + 1, vals: vals.map((v) => String(v).trim().replace(/^'(?=[=+\-@])/, '')) }));
    }
    if (!grid.length) throw ApiError.badRequest('The file has no rows');
    const header = grid[0].n === 1 ? grid[0].vals : null;
    const named = header ? header.map((h) => HEADER_TO_KEY.get(normHeader(h)) || null) : [];
    const byName = named.filter(Boolean).length >= 3 && named.includes('name');
    const rows = [];
    for (const { n, vals } of grid) {
        if (n === 1) continue;
        if (!vals.some((v) => v !== '')) continue;
        const values = {};
        if (byName) named.forEach((k, i) => { if (k) values[k] = vals[i] ?? ''; });
        else KEYS.forEach((k, i) => { values[k] = vals[i] ?? ''; });
        rows.push({ row: n, values });
    }
    if (rows.length > MAX_BULK_ROWS) throw ApiError.badRequest(`At most ${MAX_BULK_ROWS} dishes per upload. Split the file and upload the parts.`, { code: 'TOO_MANY_ROWS' });
    if (!rows.length) throw ApiError.badRequest('No dishes found in the file', { code: 'NO_ROWS' });
    return rows;
};

const yesNo = (v) => { const s = String(v ?? '').trim().toLowerCase(); return ['yes', 'y', 'true', '1'].includes(s) ? true : ['no', 'n', 'false', '0'].includes(s) ? false : null; };
const num = (v) => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s.replace(/[₹,\s]/g, '')); return Number.isFinite(n) ? n : NaN; };

/**
 * One sheet row -> the dish body the menu service validates, or a reason it cannot be. Mirrors the old reader: Veg/Non-Veg
 * spelled loosely, up to three sizes (name AND price > 0), optional columns only when filled.
 */
export const rowToDish = (values) => {
    const out = { category: values.category || '', body: {}, warnings: [] };
    if (!values.category || !values.name) return { error: 'Category and Item Name are required' };
    const b = out.body;
    b.name = values.name.slice(0, 200); b.description = (values.description || '').slice(0, 1000);
    const ft = String(values.foodType || '').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (ft) {
        if (['veg', 'vegetarian', 'v'].includes(ft)) b.foodType = 'Veg';
        else if (['nonveg', 'nonvegetarian', 'nv'].includes(ft)) b.foodType = 'Non-Veg';
        else return { error: `Food Type "${values.foodType}" is not recognised. Use Veg or Non-Veg.` };
    }
    const rec = yesNo(values.isRecommended); if (rec !== null) b.isRecommended = rec;
    if (values.prepTime) b.preparationTime = values.prepTime.slice(0, 40);
    const variants = [];
    for (const i of [1, 2, 3]) {
        const name = String(values[`v${i}Name`] || '').trim();
        const p = num(values[`v${i}Price`]);
        if (Number.isNaN(p)) return { error: `Variant ${i} Price is not a number` };
        if (name && p > 0) variants.push({ name: name.slice(0, 60), price: p });
        else if (name || p) return { error: `Variant ${i} needs both a name and a price above zero` };
    }
    const price = num(values.price);
    if (Number.isNaN(price)) return { error: 'Base Price is not a number' };
    if (variants.length) { b.variantsEnabled = true; b.variants = variants; } else {
        if (!(price > 0)) return { error: 'Base Price must be greater than zero' };
        b.variantsEnabled = false; b.basePrice = price;
    }
    const d = num(values.discountPercent); if (Number.isNaN(d) || (d !== null && (d < 0 || d > 100))) return { error: 'Discount % must be from 0 to 100' }; if (d !== null) b.discountPercent = d;
    const av = yesNo(values.isAvailable); if (av !== null) b.isAvailable = av;
    const mn = num(values.minOrderQuantity); const mx = num(values.maxOrderQuantity);
    if (Number.isNaN(mn) || Number.isNaN(mx)) return { error: 'Order quantities must be whole numbers' };
    if (mn !== null) b.minOrderQuantity = mn; if (mx !== null) b.maxOrderQuantity = mx;
    const pk = num(values.packagingCharge); if (Number.isNaN(pk) || (pk !== null && pk < 0)) return { error: 'Packaging Charge must be a number of 0 or more' };
    if (pk !== null) b.packagingCharge = { isEnabled: pk > 0, amount: pk };
    if (values.mrp) out.warnings.push('MRP is ignored (it is not used for food prices)');
    if (values.imageUrl) out.imageUrl = values.imageUrl.trim();
    return out;
};
