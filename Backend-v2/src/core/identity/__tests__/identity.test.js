import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, passwordProblem } from '../password.js';
import { can, normalizePermissions, RESOURCES } from '../permissions.js';
import { publicAdmin } from '../admin.model.js';
import { redact } from '../../audit/audit.js';

describe('passwords', () => {
    test('a hash verifies only for the right password and is salted', async () => {
        const a = await hashPassword('Passw0rd!x'); const b = await hashPassword('Passw0rd!x');
        assert.notEqual(a, b);
        assert.ok(a.startsWith('scrypt$'));
        assert.equal(await verifyPassword('Passw0rd!x', a), true);
        assert.equal(await verifyPassword('passw0rd!x', a), false);
        assert.equal(await verifyPassword('', a), false);
        assert.equal(await verifyPassword(undefined, a), false);
    });
    test('a missing or malformed stored hash never verifies (and still takes the time of a real check)', async () => {
        for (const stored of [undefined, null, '', 'plain', 'scrypt$', '$2b$10$abcdefghijklmnopqrstuv']) assert.equal(await verifyPassword('Passw0rd!x', stored), false);
    });
    test('policy: length, a letter and a digit', () => {
        assert.ok(passwordProblem('short1'));
        assert.ok(passwordProblem('allletters'));
        assert.ok(passwordProblem('12345678'));
        assert.ok(passwordProblem('x'.repeat(200) + '1'));
        assert.equal(passwordProblem('goodpass1'), null);
    });
});

describe('permissions', () => {
    const sub = (permissions) => ({ adminLevel: 'subadmin', permissions });
    test('write implies read, read does not imply write, resources are separate', () => {
        assert.equal(can(sub(['orders.write']), 'orders', 'read'), true);
        assert.equal(can(sub(['orders.read']), 'orders', 'write'), false);
        assert.equal(can(sub(['orders.write']), 'customers', 'read'), false);
        assert.equal(can(sub([]), 'orders', 'read'), false);
        assert.equal(can(sub(['*']), 'zones', 'write'), true);
    });
    test('super admins can do everything; no admin can do nothing', () => {
        assert.equal(can({ adminLevel: 'platform_superadmin', permissions: [] }, 'wallet', 'write'), true);
        assert.equal(can({ adminLevel: 'food_superadmin' }, 'zones', 'write'), true);
        assert.equal(can(null, 'orders', 'read'), false);
    });
    test('normalising drops unknown and non-string entries, and * unless allowed', () => {
        assert.deepEqual(normalizePermissions(['orders.read', 'orders.read', 'bogus.read', '*', 7, { $gt: 1 }, null]), ['orders.read']);
        assert.deepEqual(normalizePermissions(['*'], { allowAll: true }), ['*']);
        assert.deepEqual(normalizePermissions('orders.read'), []);
        assert.equal(RESOURCES.includes('wallet'), true);
    });
});

describe('what leaves the server', () => {
    test('publicAdmin never carries secrets and shows * for super admins', () => {
        const p = publicAdmin({ _id: '665f1f77bcf86cd799439011', name: 'A', email: 'a@b.co', adminLevel: 'platform_superadmin', passwordHash: 'scrypt$x', resetCodeHash: 'h', permissions: [] });
        assert.deepEqual(p.permissions, ['*']);
        assert.ok(!JSON.stringify(p).match(/scrypt|passwordHash|resetCode/));
    });
    test('audit redaction masks secret-looking keys at any depth, drops operators, and cuts long text', () => {
        const out = redact({ name: 'x', password: 'p', nested: { apiKey: 'k', razorpayKeySecret: 's', list: [{ token: 't', ok: 1 }] }, $set: { a: 1 }, 'a.b': 1, long: 'y'.repeat(2000) });
        assert.equal(out.password, '[redacted]');
        assert.equal(out.nested.apiKey, '[redacted]');
        assert.equal(out.nested.razorpayKeySecret, '[redacted]');
        assert.equal(out.nested.list[0].token, '[redacted]');
        assert.equal(out.nested.list[0].ok, 1);
        assert.ok(!('$set' in out) && !('a.b' in out));
        assert.ok(out.long.length < 600);
        assert.equal(out.name, 'x');
    });
});
