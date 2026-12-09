import { defineModule } from '../../platform/modules/defineModule.js';
import { events } from './events.js';
import { startPushRules } from '../notifications/pushRules.js';
import { getPushService } from '../notifications/push.js';

/**
 * Realtime and push, as a module: starts the push rules (domain event -> inbox row + FCM push) with the process, and runs the
 * retry sweep for pushes that FCM could not take the first time. The sockets themselves are attached by apps/api/realtime.js
 * because they need the HTTP server.
 */
let stopRules = null;

export const realtimeModule = defineModule({
    name: 'realtime',
    jobs: [
        { name: 'push-outbox', everyMs: 15_000, run: () => getPushService().drain() },
    ],
    onStart: () => { stopRules ??= startPushRules({ bus: events }); },
    onStop: async () => {
        stopRules?.();
        stopRules = null;
        await events.idle();
        await getPushService().flush();
    },
});
