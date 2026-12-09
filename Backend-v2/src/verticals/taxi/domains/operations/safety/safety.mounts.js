import { createSafetyService } from './safety.service.js';
import { createSupportService } from './support.service.js';
import { createChatService } from './chat.service.js';
import { createSafetyRouters } from './safety.routes.js';
import { createSupportRouters } from './support.routes.js';
import { createChatRouter } from './chat.routes.js';
import { createRideChatRouter } from './rideChat.routes.js';
import { attachChatSockets } from './chat.sockets.js';
import { taxiRooms } from '../../realtime/rideRooms.js';

/**
 * Taxi safety, support and chat (Slice 5B). Built ONCE next to the realtime layer it plugs into (see operations.mounts.js).
 *
 *   safety     SOS (raise / list / cancel / resolve / escalate), trusted contacts, trip-share links, reports, Safety Center settings
 *   support    topics and tickets for passengers and drivers, answered by admins with `taxi_support`
 *   chat       support chat (REST + sockets) and in-ride chat (sockets)
 *
 * Admin live events go ONLY to taxi admin rooms (`taxi-admin:safety` for taxi_safety readers, `taxi-admin:support` for taxi_support
 * readers), never to core's `admin` room, which also holds food admins. Mounts: /users/sos and /drivers/sos are sub-paths of the
 * people mounts and are registered ahead of them (operations are mounted first).
 *
 * `sms` is the plug for texting a trusted contact: no SMS provider is wired into the platform yet, so the default only logs; contacts
 * who are also app users get a push.
 */
export const createSafety = ({ realtime, now = () => new Date(), sms, push, sosEscalationEveryMs = 30_000 } = {}) => {
    const emitTo = (room) => (event, payload) => realtime?.emit?.([room], event, payload);
    const safety = createSafetyService({ now, emitAdmin: emitTo(taxiRooms.adminSafety), ...(sms ? { sms } : {}), ...(push ? { push } : {}) });
    const support = createSupportService({ now, emitAdmin: emitTo(taxiRooms.adminSupport), ...(push ? { push } : {}) });
    const chat = createChatService({ now, emit: (list, event, payload) => realtime?.emit?.(list, event, payload), ...(push ? { push } : {}) });
    if (realtime?.extend) attachChatSockets({ realtime, chat, now: () => +now() });

    return {
        services: { safety, support, chat },
        jobs: [{ name: 'taxi-sos-escalate', everyMs: sosEscalationEveryMs, run: () => safety.escalate() }],
        stop: () => {},
        mounts: ({ auth, limiters }) => {
            const s = createSafetyRouters({ auth, limiters, safety, now: () => +now() });
            const t = createSupportRouters({ auth, limiters, support });
            return [
                // Sub-paths of /users and /drivers: more specific, so they sit ahead of the people mounts.
                { path: '/v1/taxi/users/sos', handlers: [s.userSos] },
                { path: '/v1/taxi/drivers/sos', handlers: [s.driverSos] },
                { path: '/v1/taxi/safety', handlers: [s.safetyRouter] },
                { path: '/v1/taxi/admin/safety', handlers: [s.adminRouter] },
                { path: '/v1/taxi/support', handlers: [t.supportRouter] },
                { path: '/v1/taxi/admin/support', handlers: [t.adminRouter] },
                { path: '/v1/taxi/chats', handlers: [createChatRouter({ auth, limiters, chat, now: () => +now() })] },
                { path: '/v1/taxi/ride-chat', handlers: [createRideChatRouter({ auth, limiters, chat, now: () => +now() })] },
            ];
        },
    };
};
