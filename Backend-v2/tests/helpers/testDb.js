import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * A throwaway single-node REPLICA SET for tests. Replica set, not a plain mongod,
 * because money moves (wallet, ledger, order payment) use transactions and MongoDB only
 * allows those on a replica set; a test DB without one would pass code that fails in
 * production.
 *
 * Usage:  const db = await startTestDb();  ...  await db.stop();
 */
export const startTestDb = async () => {
    // The default 10 s launch limit is too tight on a loaded Windows machine (a cold start
    // took 9-10 s), which made suites fail at startup for no reason of their own.
    const replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: 'wiredTiger' },
        instanceOpts: [{ launchTimeout: 90_000 }],
    });
    await mongoose.connect(replSet.getUri(), { dbName: 'test' });
    return {
        uri: replSet.getUri(),
        /** Empty every collection between tests, keeping indexes. */
        async clear() {
            const cols = await mongoose.connection.db.collections();
            await Promise.all(cols.map((c) => c.deleteMany({})));
        },
        async stop() {
            await mongoose.disconnect();
            await replSet.stop();
        },
    };
};
