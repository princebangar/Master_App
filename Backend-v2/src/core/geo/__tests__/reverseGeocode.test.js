import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createReverseGeocode } from '../reverseGeocode.js';

const quiet = { warn() {}, info() {}, error() {} };
const house = {
    types: ['premise', 'street_address'],
    formatted_address: '17C, New Palasia, Indore, Madhya Pradesh 452001, India',
    address_components: [
        { long_name: '17C', types: ['premise'] },
        { long_name: 'New Palasia', types: ['sublocality_level_1', 'sublocality'] },
        { long_name: 'Indore', types: ['locality'] },
        { long_name: 'Madhya Pradesh', types: ['administrative_area_level_1'] },
        { long_name: '452001', types: ['postal_code'] },
    ],
};
const plusCode = { types: ['plus_code'], formatted_address: 'PVFG+FH Indore', address_components: [] };
const area = { types: ['locality'], formatted_address: 'Indore City, Juni Indore Tahsil', address_components: [{ long_name: 'Indore', types: ['locality'] }] };
const mk = ({ key = 'KEY', reply, now = () => 0 } = {}) => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { json: async () => reply }; };
    return { calls, geo: createReverseGeocode({ fetchImpl, mapSettings: { getDistanceMatrixApiKey: async () => key }, now, log: quiet }) };
};

describe('reverse geocode (the street address under the customer', () => {
    test('prefers the house address over a plus code or an area, and splits it into parts', async () => {
        const { geo, calls } = mk({ reply: { status: 'OK', results: [plusCode, area, house] } });
        const r = await geo.lookup({ lat: 22.7237, lng: 75.8764 });
        assert.deepEqual(r, { found: true, text: '17C, New Palasia, Indore, Madhya Pradesh 452001, India', road: '17C', area: 'New Palasia', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001' });
        assert.match(calls[0], /latlng=22\.7237,75\.8764&language=en&key=KEY/);
    });

    test('the same spot is asked once a day', async () => {
        let t = 0;
        const { geo, calls } = mk({ reply: { status: 'OK', results: [house] }, now: () => t });
        await geo.lookup({ lat: 22.7237, lng: 75.8764 });
        await geo.lookup({ lat: 22.72371, lng: 75.87641 });
        assert.equal(calls.length, 1);
        t = 25 * 60 * 60_000;
        await geo.lookup({ lat: 22.7237, lng: 75.8764 });
        assert.equal(calls.length, 2);
    });

    test('no key, no result, a refusal or a bad point say "not found" instead of failing', async () => {
        const nf = (r) => assert.equal(r.found, false);
        nf(await mk({ key: '', reply: {} }).geo.lookup({ lat: 22, lng: 75 }));
        nf(await mk({ reply: { status: 'ZERO_RESULTS', results: [] } }).geo.lookup({ lat: 22, lng: 75 }));
        nf(await mk({ reply: { status: 'REQUEST_DENIED', error_message: 'no' } }).geo.lookup({ lat: 22, lng: 75 }));
        nf(await mk({ reply: {} }).geo.lookup({ lat: 999, lng: 75 }));
        const boom = createReverseGeocode({ fetchImpl: async () => { throw new Error('offline'); }, mapSettings: { getDistanceMatrixApiKey: async () => 'K' }, log: quiet });
        nf(await boom.lookup({ lat: 22, lng: 75 }));
    });
});
