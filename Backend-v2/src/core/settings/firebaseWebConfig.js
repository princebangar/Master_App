/**
 * The Firebase web app config (public by nature: it ships in every browser bundle). The public env endpoints serve it so the push
 * service worker, which cannot read the frontend's build-time VITE_ values, can start Firebase and show background notifications.
 * Only keys set in the environment are returned; with none set the worker stays off as before.
 */
const KEYS = [
    'FIREBASE_API_KEY',
    'FIREBASE_AUTH_DOMAIN',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_STORAGE_BUCKET',
    'FIREBASE_MESSAGING_SENDER_ID',
    'FIREBASE_APP_ID',
    'FIREBASE_MEASUREMENT_ID',
    'FIREBASE_DATABASE_URL',
    'FIREBASE_VAPID_KEY', // the public half of the web push key pair
];

export const firebaseWebConfig = (env = process.env) =>
    Object.fromEntries(KEYS.map((k) => [k, String(env[k] || '').trim()]).filter(([, v]) => v));
