import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Catalog pictures that travel with the code.
 *
 * Uploaded files live on the disk of the server that received them (`uploads/` is not in git), so a picture added on a laptop is
 * missing on the deployed server and its record there points to nothing. To fix that without putting private data in git:
 *   - `npm run assets:collect` copies the CATALOG folders listed below from `uploads/public` to `seed-assets/public` (this folder is in git);
 *   - when the API starts, every file of `seed-assets/public` that is not yet in the upload folder is copied into it.
 * Nothing is ever overwritten or deleted, so files uploaded on the server itself stay as they are. File names are random hashes, so the same
 * name always means the same picture.
 *
 * NEVER in this list: `private/` (identity and KYC documents), and the public folders that hold a person's photo or a document
 * (customers, rider-photo, worker-photo, taxi-passengers, pickup-bills, onboarding, restaurant (fssai, pan), restaurant-profile, qc/partners).
 */
export const SEED_ROOT = fileURLToPath(new URL('../../../seed-assets', import.meta.url));

export const SEED_FOLDERS = [
    'showcase', // home banners and explore icons
    'menu', 'dishes', 'restaurant-menu', 'item-brands', // food catalog
    'qc/products', 'qc/stores', // grocery catalog
    'sv', // services catalog
    'platform', // app backdrops, partner app art, alert sounds
    'taxi', 'taxi-banners', 'taxi-brand', 'taxi-landing', 'taxi-misc', 'taxi-preferences', // ride art
];

// the names storage.put() writes (random hash + extension); anything else in these folders is not copied
const STORED_NAME = /^[a-f0-9]{32}\.(webp|jpg|png|gif|mp3|wav|ogg)$/;

/** Copies every file of `from` that is not in `to` yet, folder by folder. Never overwrites. Returns how many files it copied. */
export const copyMissing = async (from, to) => {
    let entries;
    try {
        entries = await fs.readdir(from, { withFileTypes: true });
    } catch (err) {
        if (err.code === 'ENOENT') return 0; // no such folder: nothing to copy
        throw err;
    }
    let copied = 0;
    for (const entry of entries) {
        const src = path.join(from, entry.name);
        const dst = path.join(to, entry.name);
        if (entry.isDirectory()) {
            copied += await copyMissing(src, dst);
        } else if (entry.isFile() && STORED_NAME.test(entry.name)) {
            await fs.mkdir(to, { recursive: true });
            try {
                await fs.copyFile(src, dst, fsConstants.COPYFILE_EXCL);
                copied += 1;
            } catch (err) {
                if (err.code !== 'EEXIST') throw err;
            }
        }
    }
    return copied;
};

/** At API start: put the pictures that came with the code into the upload folder, where they are missing. */
export const syncSeedAssets = ({ uploadsRoot, seedRoot = SEED_ROOT } = {}) =>
    copyMissing(path.join(seedRoot, 'public'), path.join(path.resolve(uploadsRoot), 'public'));

/** On a developer machine: copy the catalog folders of the upload folder into `seed-assets`, ready to be committed. */
export const collectSeedAssets = async ({ uploadsRoot, seedRoot = SEED_ROOT, folders = SEED_FOLDERS } = {}) => {
    let copied = 0;
    for (const folder of folders) {
        copied += await copyMissing(path.join(path.resolve(uploadsRoot), 'public', folder), path.join(seedRoot, 'public', folder));
    }
    return copied;
};
