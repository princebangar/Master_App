import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createStoredAwareTransport } from '../fcm.js';
import { createPushService } from '../push.js';
import { parseFirebaseServiceAccount } from '../../settings/firebaseAccount.js';

/**
 * The push transport reads the service account saved in the admin panel first, then the environment (Slice: admin-saved Firebase account).
 * A fake firebase-admin records which credential and which app name each send used, so "the saved account takes priority" and
 * "a changed account is really used" are checked on what reached the SDK, not on a flag.
 */
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const account = (project) => ({ type: 'service_account', project_id: project, client_email: `x@${project}.iam.gserviceaccount.com`, private_key_id: `${project}-k`, private_key: `-----BEGIN PRIVATE KEY-----\nKEY-MATERIAL-${project}\n-----END PRIVATE KEY-----\n` });

const fakeSdk = () => {
    const apps = []; const sends = [];
    const loadAdmin = async () => ({
        app: {
            getApps: () => apps,
            cert: (x) => x,
            initializeApp: (opts, name) => { const a = { name, credential: opts.credential }; apps.push(a); return a; },
        },
        messaging: { getMessaging: (app) => ({ sendEach: async (msgs) => { sends.push({ project: app.credential.project_id, app: app.name, n: msgs.length }); return { responses: msgs.map(() => ({ success: true, messageId: 'm' })) }; } }) },
    });
    return { loadAdmin, apps, sends };
};
/** A `credentials` double: `saved` is what the admin panel holds (null = nothing saved). */
const creds = (state) => ({ firebase: async () => (state.throws ? Promise.reject(new Error('db down')) : state.delay ? new Promise(() => {}) : { serviceAccount: state.saved, source: state.saved ? 'master' : 'env' }) });
const ENV_JSON = JSON.stringify(account('env-project'));

describe('push transport: saved account first, environment second', () => {
    test('environment only: works exactly as before (the env account is used)', async () => {
        const sdk = fakeSdk(); const state = { saved: null };
        const t = createStoredAwareTransport({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: creds(state), loadAdmin: sdk.loadAdmin, log: quiet });
        assert.equal(await t.isConfigured(), true);
        const res = await t.sendEach([{ token: 'a' }]);
        assert.equal(res[0].ok, true);
        assert.deepEqual(sdk.sends.map((s) => s.project), ['env-project']);
    });

    test('nothing saved and no environment: not configured, nothing sent', async () => {
        const sdk = fakeSdk();
        const t = createStoredAwareTransport({ env: {}, credentials: creds({ saved: null }), loadAdmin: sdk.loadAdmin, log: quiet });
        assert.equal(await t.isConfigured(), false);
        const res = await t.sendEach([{ token: 'a' }]);
        assert.equal(res[0].skipped, true);
        assert.equal(sdk.sends.length, 0);
    });

    test('a saved account works with NO environment at all, and takes priority over the environment', async () => {
        const sdk = fakeSdk(); const state = { saved: account('saved-project') };
        const bare = createStoredAwareTransport({ env: {}, credentials: creds(state), loadAdmin: sdk.loadAdmin, log: quiet });
        assert.equal(await bare.isConfigured(), true);
        await bare.sendEach([{ token: 'a' }]);
        const both = createStoredAwareTransport({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: creds(state), loadAdmin: sdk.loadAdmin, log: quiet });
        await both.sendEach([{ token: 'b' }]);
        assert.deepEqual(sdk.sends.map((s) => s.project), ['saved-project', 'saved-project']);
    });

    test('saving, replacing and removing the account takes effect on the next send (no restart), each account on its own Firebase app', async () => {
        const sdk = fakeSdk(); const state = { saved: null };
        const t = createStoredAwareTransport({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: creds(state), loadAdmin: sdk.loadAdmin, log: quiet });
        await t.sendEach([{ token: '1' }]); // environment
        state.saved = account('one'); await t.sendEach([{ token: '2' }]);
        state.saved = account('two'); await t.sendEach([{ token: '3' }]);
        state.saved = null; await t.sendEach([{ token: '4' }]); // removed: back to the environment
        assert.deepEqual(sdk.sends.map((s) => s.project), ['env-project', 'one', 'two', 'env-project']);
        assert.equal(new Set(sdk.sends.map((s) => s.app)).size, 3, 'a changed account must not reuse the old Firebase app (it would keep the old key)');
    });

    test('the saved account cannot be read (database down or slow): the environment answers, and a send still works', async () => {
        const sdk = fakeSdk();
        const down = createStoredAwareTransport({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: creds({ throws: true }), loadAdmin: sdk.loadAdmin, log: quiet });
        await down.sendEach([{ token: 'a' }]);
        const slow = createStoredAwareTransport({ env: { FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: creds({ delay: true }), timeoutMs: 20, loadAdmin: sdk.loadAdmin, log: quiet });
        await slow.sendEach([{ token: 'b' }]);
        assert.deepEqual(sdk.sends.map((s) => s.project), ['env-project', 'env-project']);
    });

    test('PUSH_ENABLED=false and a test run are always log-only, without touching the credentials', async () => {
        let reads = 0;
        const spy = { firebase: async () => { reads += 1; return { serviceAccount: account('x') }; } };
        for (const env of [{ PUSH_ENABLED: 'false' }, { NODE_ENV: 'test' }]) {
            const t = createStoredAwareTransport({ env: { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: ENV_JSON }, credentials: spy, log: quiet });
            assert.equal(t.configured, false);
            assert.equal(t.isConfigured, undefined);
        }
        assert.equal(reads, 0);
    });

    test('the push service asks the transport live: enqueue is refused while nothing is configured and accepted once an account is saved', async () => {
        const sdk = fakeSdk(); const state = { saved: null };
        const t = createStoredAwareTransport({ env: {}, credentials: creds(state), loadAdmin: sdk.loadAdmin, log: quiet });
        const service = createPushService({ transport: t, registry: { tokensFor: async () => new Map(), prune: async () => {} }, Outbox: { create: async () => { throw new Error('stop here'); } }, log: quiet });
        assert.deepEqual(await service.enqueue([{ type: 'USER', id: '665f1f77bcf86cd799439011' }], { title: 't', message: 'm' }), { queued: false, reason: 'push_disabled' });
        state.saved = account('late');
        const after = await service.enqueue([{ type: 'USER', id: '665f1f77bcf86cd799439011' }], { title: 't', message: 'm' }).catch((e) => e);
        assert.notDeepEqual(after, { queued: false, reason: 'push_disabled' }, 'with an account saved, enqueue must go past the configured check');
    });
});

describe('saving a service account: validation never quotes the key', () => {
    test('bad JSON, wrong type, missing parts are refused with a 400 whose message does not contain the key', () => {
        const key = '-----BEGIN PRIVATE KEY-----\nTOP-SECRET-MATERIAL\n-----END PRIVATE KEY-----\n';
        const bad = ['not json', '[]', JSON.stringify({ type: 'authorized_user', private_key: key }), JSON.stringify({ type: 'service_account', project_id: 'p', client_email: 'e', private_key: 'nope' }), JSON.stringify({ type: 'service_account', client_email: 'e', private_key: key })];
        for (const raw of bad) {
            assert.throws(() => parseFirebaseServiceAccount(raw), (e) => e.statusCode === 400 && !String(e.message).includes('TOP-SECRET'));
        }
    });
    test('a good account keeps only the standard fields', () => {
        const parsed = parseFirebaseServiceAccount(JSON.stringify({ ...account('p'), extra_junk: 'x', evil: { a: 1 } }));
        assert.deepEqual(Object.keys(parsed).sort(), ['client_email', 'private_key', 'private_key_id', 'project_id', 'type']);
    });
});
