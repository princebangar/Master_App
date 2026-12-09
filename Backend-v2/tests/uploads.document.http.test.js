import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';

const B = '----docboundary';
const multipart = (fields, files) => {
    const parts = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    for (const f of files) {
        parts.push(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.buffer, Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${B}--\r\n`));
    return Buffer.concat(parts);
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4n82AFWEXHbQSAJyVWoGKC0UPAAAAAElFTkSuQmCC', 'base64');
const SCRIPT = Buffer.from('<script>alert(1)</script>'.padEnd(40, ' '));

describe('POST /uploads/document: a photo or a PDF (real app)', () => {
    let app; let token;
    before(async () => { app = await startAdminApp(); token = (await app.superAdmin()).token; }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    const up = (files, { auth = token, fields = {}, path = '/uploads/document' } = {}) => app.call('POST', path, {
        token: auth, raw: multipart(fields, files), headers: { 'content-type': `multipart/form-data; boundary=${B}` },
    });

    test('needs sign-in; a PDF and a photo are stored and come back with a url; /image still refuses a PDF', async () => {
        assert.equal((await up([{ name: 'file', filename: 'a.pdf', type: 'application/pdf', buffer: PDF }], { auth: null })).status, 401);

        const pdf = await up([{ name: 'file', filename: 'rx.pdf', type: 'application/pdf', buffer: PDF }], { fields: { folder: 'prescriptions' } });
        assert.equal(pdf.status, 201, pdf.text);
        assert.match(pdf.body.data.url, /\/api\/v1\/files\/public\/prescriptions\/[a-f0-9]{32}\.pdf$/);
        assert.equal(pdf.body.data.mimeType, 'application/pdf');
        assert.equal(pdf.body.data.size, PDF.length);

        const png = await up([{ name: 'file', filename: 'rx.png', type: 'image/png', buffer: PNG }]);
        assert.equal(png.status, 201);
        assert.match(png.body.data.url, /\/public\/documents\/[a-f0-9]{32}\.webp$/);
        assert.equal(png.body.data.mimeType, 'image/webp');

        assert.equal((await up([{ name: 'file', filename: 'a.pdf', type: 'application/pdf', buffer: PDF }], { path: '/uploads/image' })).status, 400);
    });

    test('a script renamed .pdf, an empty request, and a wrong field name are 400', async () => {
        assert.equal((await up([{ name: 'file', filename: 'x.pdf', type: 'application/pdf', buffer: SCRIPT }])).status, 400);
        assert.equal((await up([])).status, 400);
        assert.equal((await up([{ name: 'other', filename: 'x.pdf', type: 'application/pdf', buffer: PDF }])).status, 400);
    });
});
