import express from 'express';
import { defineModule } from '../../platform/modules/defineModule.js';

const router = express.Router();

// Kept at /api/v1/health because clients and the deploy gate already call it.
router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'UP', message: 'Server is healthy' });
});

export const systemModule = defineModule({
    name: 'system',
    mounts: [{ path: '/v1', handlers: [router] }],
});
