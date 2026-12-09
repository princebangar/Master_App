import jwt from 'jsonwebtoken';
import { config as defaultConfig } from '../../platform/config/env.js';

/**
 * Access and refresh tokens. Same wire format the shipped apps already use:
 * HS256 JWT carrying { userId (or sub), role }.
 *
 * Verification pins the algorithm. Without `algorithms`, a library that honours the
 * token's own `alg` header can be handed an `alg: none` or algorithm-confusion token.
 */
const ALGORITHM = 'HS256';

export const signAccessToken = (payload, config = defaultConfig) =>
    jwt.sign(payload, config.auth.accessSecret, { algorithm: ALGORITHM, expiresIn: config.auth.accessExpiresIn });

export const signRefreshToken = (payload, config = defaultConfig) =>
    jwt.sign(payload, config.auth.refreshSecret, { algorithm: ALGORITHM, expiresIn: config.auth.refreshExpiresIn });

export const verifyAccessToken = (token, config = defaultConfig) =>
    jwt.verify(token, config.auth.accessSecret, { algorithms: [ALGORITHM] });

export const verifyRefreshToken = (token, config = defaultConfig) =>
    jwt.verify(token, config.auth.refreshSecret, { algorithms: [ALGORITHM] });
