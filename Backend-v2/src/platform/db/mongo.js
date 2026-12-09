import dns from 'node:dns';
import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { logger } from '../logger/logger.js';

/**
 * Connects to MongoDB and returns the connection. Throws on failure; the caller decides
 * whether that is fatal. (The old version called process.exit in development and swallowed
 * the error in production, which hid a dead database behind a "running" process.)
 */
export const connectMongo = async (uri = config.mongo.uri) => {
    const { dbName, dnsServers, serverSelectionTimeoutMs, connectTimeoutMs } = config.mongo;

    if (dnsServers.length) {
        try {
            dns.setServers(dnsServers);
            logger.info(`Using custom DNS servers for MongoDB: ${dnsServers.join(', ')}`);
        } catch (err) {
            logger.warn(`Could not set custom DNS servers: ${err.message}`);
        }
    }

    const conn = await mongoose.connect(uri, {
        dbName,
        serverSelectionTimeoutMS: serverSelectionTimeoutMs,
        connectTimeoutMS: connectTimeoutMs,
        family: 4, // some resolvers fail on IPv6/SRV
        // a few warm connections so the first requests after a quiet spell do not wait for a new TLS handshake to the database
        minPoolSize: 5,
        maxPoolSize: 50,
        socketTimeoutMS: 45_000,
    });
    logger.info(`MongoDB connected: ${conn.connection.host}`);
    return conn.connection;
};

export const disconnectMongo = async () => {
    if (mongoose.connection.readyState === 0) return;
    await mongoose.connection.close();
    logger.info('MongoDB connection closed');
};

export const isMongoUp = () => mongoose.connection.readyState === 1;
