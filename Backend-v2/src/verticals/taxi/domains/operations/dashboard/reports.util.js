import { once } from 'node:events';
import ExcelJS from 'exceljs';
import { IST_MS } from './dashboard.time.js';

/**
 * What every Taxi report shares: the row cap, safe cells, India-time stamps, and a writer that STREAMS a report to the response
 * (rows are read in batches and written as they come, so a 50,000-row report never sits in memory).
 *
 * SAFE CELLS. A spreadsheet runs a cell that starts with = + - @ (or a tab / carriage return) as a formula, so a passenger who
 * registers as `=HYPERLINK("http://evil",A1)` would make the admin's download run it. Every TEXT cell that starts with one of them
 * gets a leading apostrophe; numbers are written as numbers (a negative amount is a number, not text).
 */
export const REPORT_ROW_CAP = 50_000;
export const BATCH = 500;

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const safeText = (v) => {
    const s = String(v ?? '');
    return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

/** "2026-10-05 23:50" in India time, or '' for no date. */
export const istStamp = (d) => {
    if (!d) return '';
    const ms = new Date(d).getTime();
    return Number.isFinite(ms) ? new Date(ms + IST_MS).toISOString().slice(0, 16).replace('T', ' ') : '';
};

/** A value as it goes into a cell: numbers stay numbers, dates become IST stamps, text is made safe. */
export const cellOf = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? v : '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (v instanceof Date) return istStamp(v);
    return safeText(v);
};

const csvField = (v) => {
    const c = cellOf(v);
    const s = typeof c === 'number' ? String(c) : c;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (row) => `${row.map(csvField).join(',')}\r\n`;

/** Reads a cursor in batches: `for await (const docs of batched(cursor))`. */
export async function* batched(cursor, size = BATCH) {
    let buf = [];
    for await (const doc of cursor) {
        buf.push(doc);
        if (buf.length >= size) { yield buf; buf = []; }
    }
    if (buf.length) yield buf;
}

/**
 * Streams `rows` (an async iterable of arrays) as csv or xlsx. Headers are sent before the first row, so any validation that can
 * fail (permissions, filters, the row cap) must happen BEFORE this is called: past this point an error can only end the download.
 */
export const sendReport = async (res, { format, filename, headers, rows, notes = [] }) => {
    const xlsx = format !== 'csv';
    let closed = false;
    res.on('close', () => { closed = true; });
    res.status(200);
    res.setHeader('Content-Type', xlsx ? XLSX_TYPE : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.${xlsx ? 'xlsx' : 'csv'}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (notes.length) res.setHeader('X-Report-Note', notes.join(' ').replace(/[^\x20-\x7e]/g, ' ').slice(0, 500));

    if (xlsx) {
        const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: false, useSharedStrings: false });
        const ws = wb.addWorksheet('Report');
        ws.addRow(headers.map(cellOf)).commit();
        for await (const row of rows) {
            if (closed) break;
            ws.addRow(row.map(cellOf)).commit();
        }
        ws.commit();
        if (notes.length) {
            const n = wb.addWorksheet('Notes');
            for (const t of notes) n.addRow([cellOf(t)]).commit();
            n.commit();
        }
        await wb.commit();
        return;
    }
    res.write(csvLine(headers));
    for await (const row of rows) {
        if (closed) break;
        if (!res.write(csvLine(row))) await Promise.race([once(res, 'drain'), once(res, 'close')]);
    }
    res.end();
};
