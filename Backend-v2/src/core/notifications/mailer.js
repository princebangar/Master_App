import { logger } from '../../platform/logger/logger.js';

/**
 * Outgoing email, behind one function so the rest of the code never knows how mail is sent.
 *
 * No mail transport is wired into the platform yet (the SMTP settings live in the platform profile, but nothing in
 * this codebase speaks SMTP). The default mailer therefore sends nothing and says so in the log, WITHOUT the message
 * body (it can hold a one-time code). Tests and a future transport pass their own `{ send }`.
 */
export const defaultMailer = {
    send: async ({ to, subject }) => {
        logger.warn(`mailer: no mail transport configured; not sending "${subject}" to ${String(to).replace(/(^.).*(@.*$)/, '$1***$2')}`);
        return { sent: false };
    },
};
