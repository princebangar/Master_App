import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { PartnerDocumentSettings } from '../src/core/partners/partnerDocuments.js';
import { AuditLog } from '../src/core/audit/audit.js';

const row = (key, label, over = {}) => ({ key, label, required: true, active: true, askNumber: false, numberLabel: '', askExpiry: false, foodOnly: false, ...over });

describe('admin: sign-up documents settings (Food and Quick Commerce panels)', () => {
    let app; let sa;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([PartnerDocumentSettings.init(), AuditLog.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });

    test('read the defaults, save a new list, it is audited; Food and Quick Commerce keep separate lists', async () => {
        const got = await app.call('GET', '/food/admin/partner-documents', { token: sa.token });
        assert.equal(got.status, 200, got.text);
        assert.deepEqual(got.body.data.documents.map((d) => d.key), ['pan', 'gst', 'fssai']);
        assert.equal(got.body.data.warnings.length, 0);

        const list = [row('pan', 'PAN card', { askNumber: true }), row('gst', 'GST', { active: false }), row('fssai', 'FSSAI', { askNumber: true, askExpiry: true }), row('shop_licence', 'Shop licence', { askNumber: true })];
        const put = await app.call('PUT', '/food/admin/partner-documents', { token: sa.token, body: { documents: list } });
        assert.equal(put.status, 200, put.text);
        assert.equal(put.body.data.documents.length, 4);
        assert.equal(put.body.data.warnings.length, 1, 'GST off: one warning');
        assert.ok(await AuditLog.exists({ action: 'partner_documents.update' }));

        const qc = await app.call('GET', '/qc/admin/partner-documents', { token: sa.token });
        assert.equal(qc.status, 200, qc.text);
        assert.equal(qc.body.data.documents.length, 3, 'the store list is untouched');
    });

    test('bad lists are refused with a clear message', async () => {
        const dup = await app.call('PUT', '/food/admin/partner-documents', { token: sa.token, body: { documents: [row('trade', 'Trade'), row('trade', 'Trade again')] } });
        assert.equal(dup.status, 400);
        assert.match(dup.body.message, /same key/);
        const short = await app.call('PUT', '/food/admin/partner-documents', { token: sa.token, body: { documents: [row('trade', 'T')] } });
        assert.equal(short.status, 400);
        const extra = await app.call('PUT', '/food/admin/partner-documents', { token: sa.token, body: { documents: [], hack: 1 } });
        assert.equal(extra.status, 400);
    });

    test('only an admin with restaurants access; not signed in is 401', async () => {
        assert.equal((await app.call('GET', '/food/admin/partner-documents')).status, 401);
        const other = await app.makeAdmin({ permissions: ['customers'] });
        assert.equal((await app.call('GET', '/food/admin/partner-documents', { token: other.token })).status, 403);
        assert.equal((await app.call('PUT', '/food/admin/partner-documents', { token: other.token, body: { documents: [] } })).status, 403);
    });
});
