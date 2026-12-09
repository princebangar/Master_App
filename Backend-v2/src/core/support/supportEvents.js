import { events as defaultEvents, EVENTS } from '../realtime/events.js';

/** What support announces, after the ticket row is saved. Never throws. */
export const announceTicketCreated = (ticket, { bus = defaultEvents } = {}) => {
    try {
        bus.publish(EVENTS.SUPPORT_TICKET_CREATED, {
            ticketMongoId: String(ticket._id), ticketId: ticket.ticketId, ownerType: ticket.ownerType, ownerId: String(ticket.ownerId),
            subject: ticket.subject, priority: ticket.priority,
        });
    } catch { /* see above */ }
};

/** A staff reply was saved on the ticket: its owner hears about it in the app and as a push. */
export const announceTicketReply = (ticket, { bus = defaultEvents } = {}) => {
    try {
        bus.publish(EVENTS.SUPPORT_REPLY, {
            ticketMongoId: String(ticket._id), ticketId: ticket.ticketId, ownerType: ticket.ownerType, ownerId: String(ticket.ownerId),
            subject: ticket.subject, message: ticket.adminResponse, status: ticket.status, at: new Date(ticket.respondedAt || Date.now()).getTime(),
        });
    } catch { /* see above */ }
};
