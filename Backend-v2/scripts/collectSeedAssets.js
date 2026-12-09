/**
 * Copies the catalog pictures of this machine's upload folder into `Backend-v2/seed-assets` so they can be committed and reach the
 * deployed server with the code (the API copies the missing ones into its own upload folder when it starts).
 *
 *   cd Backend-v2 && npm run assets:collect        then:  git add seed-assets && git commit
 *
 * Only the folders in SEED_FOLDERS (src/core/files/seedAssets.js) are looked at; private documents and people's photos are never copied.
 */
import { collectSeedAssets, SEED_FOLDERS, SEED_ROOT } from '../src/core/files/seedAssets.js';
import { config } from '../src/platform/config/env.js';

const uploadsRoot = config.upload.root;
const copied = await collectSeedAssets({ uploadsRoot });
console.log(`seed-assets: ${copied} new file(s) copied from ${uploadsRoot}/public (${SEED_FOLDERS.length} catalog folders) into ${SEED_ROOT}`);
