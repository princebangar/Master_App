// Loaded before every test file (node --import). Must run before the logger and config
// modules are first imported, because they read the environment at import time.
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
// Dispatch's "position must be recent" limit is off for the older tests; tests/liveLocation.test.js passes its own limit.
process.env.LOCATION_FRESHNESS = 'off';
// Uploads written by tests go to the system temp folder, never into the project.
process.env.UPLOAD_STORAGE_ROOT ??= path.join(os.tmpdir(), 'superapp-v2-test-uploads');
// Tests must never call Google with the developer's real key from .env (dotenv does not override a variable that is already set).
process.env.GOOGLE_MAPS_API_KEY = '';
process.env.VITE_GOOGLE_MAPS_API_KEY = '';
// Nor serve the developer's Firebase web config: tests set it when they need it.
for (const k of ['API_KEY', 'AUTH_DOMAIN', 'PROJECT_ID', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID', 'APP_ID', 'MEASUREMENT_ID', 'DATABASE_URL', 'VAPID_KEY']) process.env[`FIREBASE_${k}`] = '';
