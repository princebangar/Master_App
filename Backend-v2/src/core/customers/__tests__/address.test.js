import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { Customer } from '../customer.model.js';
import { validateCreateAddressDto, validateUpdateAddressDto } from '../address.validators.js';
import {
    listAddresses, addAddress, updateAddress, deleteAddress, setDefaultAddress, resolveSavedAddress,
} from '../address.service.js';

const base = (over = {}) => ({
    label: 'Home', street: '12 MG Road', city: 'Indore', state: 'MP', latitude: 22.72, longitude: 75.86, ...over,
});
const dto = (over) => validateCreateAddressDto(base(over));

describe('address validators', () => {
    const bad = (over, re) => assert.throws(() => validateCreateAddressDto(base(over)), (e) => e.statusCode === 400 && re.test(e.message), JSON.stringify(over));

    test('a complete address passes and is trimmed', () => {
        const d = validateCreateAddressDto(base({ street: '  12 MG Road  ', zipCode: ' 452001 ' }));
        assert.equal(d.street, '12 MG Road');
        assert.equal(d.zipCode, '452001');
        assert.equal(d.additionalDetails, '');
        assert.equal(d.phone, '');
    });

    test('required fields: missing, blank and whitespace-only all fail with a named field', () => {
        for (const f of ['street', 'city', 'state']) {
            bad({ [f]: undefined }, /is required/);
            bad({ [f]: '' }, /is required/);
            bad({ [f]: '    ' }, /is required/);
        }
        bad({ street: 'x'.repeat(201) }, /too long/);
        bad({ street: 12345 }, /must be text/);
    });

    test('labels: work is Office, unknown is Other, blank leaves the default', () => {
        assert.equal(validateCreateAddressDto(base({ label: 'work' })).label, 'Office');
        assert.equal(validateCreateAddressDto(base({ label: 'HOME' })).label, 'Home');
        assert.equal(validateCreateAddressDto(base({ label: 'girlfriend' })).label, 'Other');
        assert.equal(validateCreateAddressDto(base({ label: '' })).label, undefined);
        assert.equal(validateCreateAddressDto(base({ label: null })).label, undefined);
    });

    test('coordinates: numeric strings are accepted; empty, null and text are not', () => {
        assert.equal(validateCreateAddressDto(base({ latitude: '22.5', longitude: '75.5' })).latitude, 22.5);
        bad({ latitude: '' }, /latitude/i);
        bad({ longitude: null }, /longitude/i);
        bad({ latitude: 'abc' }, /latitude/i);
        bad({ latitude: undefined }, /latitude is required/i);
        bad({ longitude: Infinity }, /longitude/i);
        bad({ latitude: NaN }, /latitude/i);
    });

    test('coordinates out of range are rejected at the exact boundary', () => {
        assert.doesNotThrow(() => validateCreateAddressDto(base({ latitude: 90, longitude: 180 })));
        assert.doesNotThrow(() => validateCreateAddressDto(base({ latitude: -90, longitude: -180 })));
        bad({ latitude: 90.0001 }, /Invalid latitude/);
        bad({ longitude: -180.0001 }, /Invalid longitude/);
    });

    test('0,0 (a failed GPS fix) is refused with advice rather than saved in the ocean', () => {
        bad({ latitude: 0, longitude: 0 }, /pick the address on the map/);
        assert.doesNotThrow(() => validateCreateAddressDto(base({ latitude: 0, longitude: 75.8 })));
    });

    test('a non-object body is a 400, not a crash', () => {
        for (const b of [null, undefined, 'x', 5, []]) {
            assert.throws(() => validateCreateAddressDto(b), (e) => e.statusCode === 400);
        }
    });

    test('update: partial is fine, empty is not, one coordinate alone is not', () => {
        assert.deepEqual(validateUpdateAddressDto({ street: ' New ' }), { street: 'New' });
        assert.throws(() => validateUpdateAddressDto({}), /No fields to update/);
        assert.throws(() => validateUpdateAddressDto({ foo: 'bar' }), /No fields to update/);
        assert.throws(() => validateUpdateAddressDto({ latitude: 22 }), /both latitude and longitude/);
        assert.deepEqual(validateUpdateAddressDto({ latitude: 22, longitude: 75 }), { latitude: 22, longitude: 75 });
        assert.throws(() => validateUpdateAddressDto({ street: '' }), /is required/);
    });
});

describe('address service (real MongoDB replica set)', () => {
    let db;
    let uid;
    before(async () => { db = await startTestDb(); await Customer.init(); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        uid = String((await Customer.create({ phone: '9000000001', name: 'Aman Kuril' }))._id);
    });

    const labels = async () => (await listAddresses(uid)).addresses.map((a) => a.label).sort();
    const defaults = async () => (await listAddresses(uid)).addresses.filter((a) => a.isDefault);

    describe('add', () => {
        test('the first address is saved with its point, timestamps and becomes the default', async () => {
            const { address } = await addAddress(uid, dto());
            assert.equal(address.label, 'Home');
            assert.equal(address.isDefault, true);
            assert.deepEqual(address.location.coordinates, [75.86, 22.72], 'stored as [lng, lat]');
            assert.equal(address.location.type, 'Point');
            assert.ok(address.createdAt instanceof Date);
            assert.ok(address._id);
        });

        test('a second label is added and is not the default', async () => {
            await addAddress(uid, dto());
            const { address } = await addAddress(uid, dto({ label: 'Office', street: 'Tower 5' }));
            assert.equal(address.isDefault, false);
            assert.deepEqual(await labels(), ['Home', 'Office']);
            assert.equal((await defaults()).length, 1);
        });

        test('adding the same label again replaces it in place (same id, still default)', async () => {
            const first = (await addAddress(uid, dto())).address;
            const again = (await addAddress(uid, dto({ street: 'New street', latitude: 23, longitude: 76 }))).address;
            assert.equal(String(again._id), String(first._id));
            assert.equal(again.street, 'New street');
            assert.deepEqual(again.location.coordinates, [76, 23]);
            assert.equal(again.isDefault, true);
            assert.equal((await listAddresses(uid)).addresses.length, 1);
        });

        test('a blank label is saved as Home', async () => {
            const { address } = await addAddress(uid, validateCreateAddressDto(base({ label: '' })));
            assert.equal(address.label, 'Home');
        });

        test('an unknown customer and a malformed id are both a 400 with the old message', async () => {
            await assert.rejects(addAddress(String(new mongoose.Types.ObjectId()), dto()), (e) => e.statusCode === 400 && e.message === 'User not found');
            await assert.rejects(addAddress('nope', dto()), (e) => e.statusCode === 400 && /Invalid user id/.test(e.message));
        });

        test('unicode and special characters survive; a $-prefixed string is stored literally', async () => {
            const { address } = await addAddress(uid, dto({ street: '१२ महात्मा गांधी मार्ग, $where "x"' }));
            assert.equal(address.street, '१२ महात्मा गांधी मार्ग, $where "x"');
        });
    });

    describe('concurrency (two taps in flight)', () => {
        test('12 simultaneous "Home" adds leave exactly ONE Home', async () => {
            await Promise.all(Array.from({ length: 12 }, (_, i) => addAddress(uid, dto({ street: `Street ${i}` }))));
            assert.deepEqual(await labels(), ['Home']);
            assert.equal((await defaults()).length, 1);
        });

        test('all three labels added 4 times each, at once: three addresses, exactly one default', async () => {
            const jobs = [];
            for (let i = 0; i < 4; i += 1) {
                for (const label of ['Home', 'Office', 'Other']) jobs.push(addAddress(uid, dto({ label, street: `${label} ${i}` })));
            }
            await Promise.all(jobs);
            assert.deepEqual(await labels(), ['Home', 'Office', 'Other']);
            assert.equal((await defaults()).length, 1);
        });

        test('simultaneous set-default on different addresses ends with exactly one default', async () => {
            const ids = [];
            for (const label of ['Home', 'Office', 'Other']) ids.push(String((await addAddress(uid, dto({ label }))).address._id));
            await Promise.all(ids.flatMap((id) => [setDefaultAddress(uid, id), setDefaultAddress(uid, id)]));
            assert.equal((await defaults()).length, 1);
        });

        test('an add racing a delete of another address never loses either change', async () => {
            const home = (await addAddress(uid, dto())).address;
            await addAddress(uid, dto({ label: 'Office' }));
            await Promise.all([deleteAddress(uid, String(home._id)), addAddress(uid, dto({ label: 'Other' }))]);
            assert.deepEqual(await labels(), ['Office', 'Other']);
            assert.equal((await defaults()).length, 1);
        });
    });

    describe('update', () => {
        let home;
        beforeEach(async () => { home = (await addAddress(uid, dto())).address; });

        test('changes only the fields sent', async () => {
            const { address } = await updateAddress(uid, String(home._id), validateUpdateAddressDto({ street: 'Changed' }));
            assert.equal(address.street, 'Changed');
            assert.equal(address.city, 'Indore');
            assert.deepEqual(address.location.coordinates, [75.86, 22.72]);
        });

        test('a new point replaces the old one', async () => {
            const { address } = await updateAddress(uid, String(home._id), validateUpdateAddressDto({ latitude: 10, longitude: 20 }));
            assert.deepEqual(address.location.coordinates, [20, 10]);
        });

        test('clearing an optional field works (phone to empty)', async () => {
            await updateAddress(uid, String(home._id), { phone: '99999' });
            const { address } = await updateAddress(uid, String(home._id), validateUpdateAddressDto({ phone: '' }));
            assert.equal(address.phone, '');
        });

        test('moving to a label another address already holds is refused', async () => {
            await addAddress(uid, dto({ label: 'Office' }));
            await assert.rejects(
                updateAddress(uid, String(home._id), { label: 'Office' }),
                (e) => e.statusCode === 400 && /already have a saved Office/.test(e.message),
            );
        });

        test('changing to a free label is fine', async () => {
            const { address } = await updateAddress(uid, String(home._id), { label: 'Other' });
            assert.equal(address.label, 'Other');
        });

        test('unknown address and malformed id are 400', async () => {
            await assert.rejects(updateAddress(uid, String(new mongoose.Types.ObjectId()), { street: 'x' }), (e) => e.statusCode === 400 && e.message === 'Address not found');
            await assert.rejects(updateAddress(uid, 'nope', { street: 'x' }), (e) => /Invalid address id/.test(e.message));
        });

        test("another customer's address id cannot be edited", async () => {
            const other = String((await Customer.create({ phone: '9000000002' }))._id);
            await assert.rejects(updateAddress(other, String(home._id), { street: 'hijack' }), (e) => e.message === 'Address not found');
            assert.equal((await listAddresses(uid)).addresses[0].street, '12 MG Road');
        });
    });

    describe('delete', () => {
        test('deleting the default promotes the newest remaining address', async () => {
            const home = (await addAddress(uid, dto())).address;
            await addAddress(uid, dto({ label: 'Office' }));
            await addAddress(uid, dto({ label: 'Other' }));
            await deleteAddress(uid, String(home._id));
            const d = await defaults();
            assert.equal(d.length, 1);
            assert.equal(d[0].label, 'Other', 'the newest (last) remaining');
        });

        test('deleting a non-default leaves the default alone', async () => {
            await addAddress(uid, dto());
            const office = (await addAddress(uid, dto({ label: 'Office' }))).address;
            await deleteAddress(uid, String(office._id));
            assert.equal((await defaults())[0].label, 'Home');
        });

        test('deleting the only address leaves none, and a new one becomes default again', async () => {
            const home = (await addAddress(uid, dto())).address;
            assert.deepEqual(await deleteAddress(uid, String(home._id)), { success: true });
            assert.equal((await listAddresses(uid)).addresses.length, 0);
            assert.equal((await addAddress(uid, dto({ label: 'Office' }))).address.isDefault, true);
        });

        test('unknown address and malformed id are 400; a second delete of the same id is 400', async () => {
            const home = (await addAddress(uid, dto())).address;
            await deleteAddress(uid, String(home._id));
            await assert.rejects(deleteAddress(uid, String(home._id)), (e) => e.statusCode === 400);
            await assert.rejects(deleteAddress(uid, 'nope'), (e) => e.statusCode === 400);
        });
    });

    describe('set default', () => {
        test('moves the default; exactly one at a time', async () => {
            await addAddress(uid, dto());
            const office = (await addAddress(uid, dto({ label: 'Office' }))).address;
            const { address } = await setDefaultAddress(uid, String(office._id));
            assert.equal(address.isDefault, true);
            const d = await defaults();
            assert.equal(d.length, 1);
            assert.equal(d[0].label, 'Office');
        });

        test('setting the current default again is harmless', async () => {
            const home = (await addAddress(uid, dto())).address;
            await setDefaultAddress(uid, String(home._id));
            assert.equal((await defaults()).length, 1);
        });

        test('unknown address is 400', async () => {
            await assert.rejects(setDefaultAddress(uid, String(new mongoose.Types.ObjectId())), (e) => e.statusCode === 400);
        });

        test('a customer the old backend left with TWO defaults is repaired on the next change', async () => {
            await addAddress(uid, dto());
            const office = (await addAddress(uid, dto({ label: 'Office' }))).address;
            await Customer.updateOne({ _id: uid }, { $set: { 'addresses.$[].isDefault': true } });
            assert.equal((await defaults()).length, 2);
            await setDefaultAddress(uid, String(office._id));
            assert.equal((await defaults()).length, 1);
        });
    });

    describe('resolveSavedAddress (used by checkout and pricing)', () => {
        test('the requested id wins, then the default, then the first', async () => {
            const home = (await addAddress(uid, dto())).address;
            const office = (await addAddress(uid, dto({ label: 'Office' }))).address;
            assert.equal(String((await resolveSavedAddress(uid, String(office._id)))._id), String(office._id));
            assert.equal(String((await resolveSavedAddress(uid))._id), String(home._id));
            await Customer.updateOne({ _id: uid }, { $set: { 'addresses.$[].isDefault': false } });
            assert.equal(String((await resolveSavedAddress(uid))._id), String(home._id), 'first when none is default');
        });

        test('an id that is not this customer\'s falls back to their own default', async () => {
            const home = (await addAddress(uid, dto())).address;
            const other = String((await Customer.create({ phone: '9000000003' }))._id);
            const theirs = (await addAddress(other, dto({ street: 'Someone else' }))).address;
            const got = await resolveSavedAddress(uid, String(theirs._id));
            assert.equal(String(got._id), String(home._id));
            assert.notEqual(got.street, 'Someone else');
        });

        test('no addresses, no customer, or a bad id is null', async () => {
            assert.equal(await resolveSavedAddress(uid), null);
            assert.equal(await resolveSavedAddress(String(new mongoose.Types.ObjectId())), null);
            assert.equal(await resolveSavedAddress('nope'), null);
            assert.equal(await resolveSavedAddress(undefined), null);
        });
    });
});
