import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectSeedAssets, syncSeedAssets, SEED_FOLDERS } from '../src/core/files/seedAssets.js';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

const put = async (file, text) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
};
const exists = (file) => fs.access(file).then(() => true, () => false);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'seed-assets-'));

test('syncSeedAssets copies the pictures that are missing and never overwrites one that is there', async () => {
    const seed = await tmp();
    const uploads = await tmp();
    await put(path.join(seed, 'public', 'showcase', `${A}.webp`), 'from-seed-A');
    await put(path.join(seed, 'public', 'showcase', `${B}.webp`), 'from-seed-B');
    await put(path.join(uploads, 'public', 'showcase', `${A}.webp`), 'already-on-server');

    const copied = await syncSeedAssets({ uploadsRoot: uploads, seedRoot: seed });

    assert.equal(copied, 1);
    assert.equal(await fs.readFile(path.join(uploads, 'public', 'showcase', `${A}.webp`), 'utf8'), 'already-on-server');
    assert.equal(await fs.readFile(path.join(uploads, 'public', 'showcase', `${B}.webp`), 'utf8'), 'from-seed-B');
    assert.equal(await syncSeedAssets({ uploadsRoot: uploads, seedRoot: seed }), 0, 'a second run copies nothing');
});

test('syncSeedAssets with no seed folder is a no-op, and a stray file name is not copied', async () => {
    const seed = await tmp();
    const uploads = await tmp();
    assert.equal(await syncSeedAssets({ uploadsRoot: uploads, seedRoot: path.join(seed, 'nope') }), 0);
    await put(path.join(seed, 'public', 'showcase', 'notes.txt'), 'x');
    assert.equal(await syncSeedAssets({ uploadsRoot: uploads, seedRoot: seed }), 0);
    assert.equal(await exists(path.join(uploads, 'public', 'showcase', 'notes.txt')), false);
});

test('collectSeedAssets takes only the catalog folders: never private files or people\'s photos', async () => {
    const seed = await tmp();
    const uploads = await tmp();
    await put(path.join(uploads, 'public', 'showcase', `${A}.webp`), 'banner');
    await put(path.join(uploads, 'public', 'qc', 'products', `${B}.webp`), 'product');
    await put(path.join(uploads, 'public', 'qc', 'partners', `${C}.webp`), 'owner photo');
    await put(path.join(uploads, 'public', 'customers', `${C}.webp`), 'customer photo');
    await put(path.join(uploads, 'public', 'rider-photo', `${C}.webp`), 'rider photo');
    await put(path.join(uploads, 'public', 'restaurant', 'pan', `${C}.webp`), 'pan card');
    await put(path.join(uploads, 'private', 'taxi-rental-kyc', `${C}.webp`), 'kyc');

    assert.equal(await collectSeedAssets({ uploadsRoot: uploads, seedRoot: seed }), 2);

    assert.equal(await exists(path.join(seed, 'public', 'showcase', `${A}.webp`)), true);
    assert.equal(await exists(path.join(seed, 'public', 'qc', 'products', `${B}.webp`)), true);
    for (const f of ['qc/partners', 'customers', 'rider-photo', 'restaurant/pan', 'taxi-rental-kyc']) {
        assert.equal(await exists(path.join(seed, 'public', f, `${C}.webp`)), false, `${f} must not be collected`);
    }
    assert.equal(await exists(path.join(seed, 'private')), false);
});

test('the catalog list holds no private or personal folder', () => {
    const banned = ['private', 'customers', 'rider-photo', 'worker-photo', 'taxi-passengers', 'pickup-bills', 'onboarding', 'restaurant', 'restaurant-profile', 'qc/partners'];
    for (const f of SEED_FOLDERS) assert.ok(!banned.includes(f), `${f} must not be in SEED_FOLDERS`);
});
