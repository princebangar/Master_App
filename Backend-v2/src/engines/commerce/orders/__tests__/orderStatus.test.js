import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    ORDER_STATUS as S, ACTORS as A, ALL_STATUSES, TERMINAL_STATUSES, CANCELLED_STATUSES, RIDER_HAS_FOOD, TRANSITIONS,
    canTransition, allowedFrom, nextStatuses, isTerminal, isCancelled, isKnownStatus, customerStage, CUSTOMER_TRACKING_STEPS,
} from '../orderStatus.js';

const ACTOR_LIST = Object.values(A);
// How far along the happy path each status is; cancellations are handled separately.
const RANK = { [S.PENDING_PAYMENT]: 0, [S.CREATED]: 1, [S.CONFIRMED]: 2, [S.PREPARING]: 3, [S.READY_FOR_PICKUP]: 4, [S.REACHED_PICKUP]: 5, [S.PICKED_UP]: 6, [S.REACHED_DROP]: 7, [S.DELIVERED]: 8 };

const allMoves = () => ACTOR_LIST.flatMap((actor) => ALL_STATUSES.flatMap((from) => ALL_STATUSES.map((to) => ({ actor, from, to, ok: canTransition(actor, from, to) }))));

describe('the status values are the ones already stored in live orders', () => {
    test('exactly these twelve', () => {
        assert.deepEqual([...ALL_STATUSES].sort(), [
            'cancelled_by_admin', 'cancelled_by_restaurant', 'cancelled_by_user', 'confirmed', 'created', 'delivered',
            'pending_payment', 'picked_up', 'preparing', 'reached_drop', 'reached_pickup', 'ready_for_pickup',
        ]);
    });
    test('terminal means delivered or cancelled, and nothing else', () => {
        assert.deepEqual([...TERMINAL_STATUSES].sort(), ['cancelled_by_admin', 'cancelled_by_restaurant', 'cancelled_by_user', 'delivered']);
        assert.ok(isTerminal(S.DELIVERED) && isCancelled(S.CANCELLED_BY_USER) && !isCancelled(S.DELIVERED));
        assert.ok(!isTerminal(S.PICKED_UP));
    });
    test('isKnownStatus', () => {
        assert.ok(isKnownStatus('confirmed'));
        for (const bad of ['CONFIRMED', 'accepted', '', null, undefined, 5]) assert.equal(isKnownStatus(bad), false, String(bad));
    });
});

describe('invariants that must hold for EVERY actor, from and to (all 720 combinations)', () => {
    const moves = allMoves();
    const allowed = moves.filter((m) => m.ok);

    test('nobody can leave a terminal status', () => {
        assert.deepEqual(allowed.filter((m) => isTerminal(m.from)), []);
    });

    test('nobody can "move" to the status the order is already in', () => {
        assert.deepEqual(allowed.filter((m) => m.from === m.to), []);
    });

    test('nobody can go backwards along the happy path', () => {
        const backwards = allowed.filter((m) => !isCancelled(m.to) && RANK[m.to] <= RANK[m.from]);
        assert.deepEqual(backwards, []);
    });

    test('NOBODY can cancel once the rider has the food, or after delivery', () => {
        const bad = allowed.filter((m) => isCancelled(m.to) && (RIDER_HAS_FOOD.includes(m.from) || m.from === S.DELIVERED));
        assert.deepEqual(bad, []);
    });

    test('only a delivery partner can mark pickup, arrival at the door, or delivery', () => {
        for (const to of [S.PICKED_UP, S.REACHED_DROP, S.DELIVERED]) {
            for (const actor of ACTOR_LIST.filter((a) => a !== A.DELIVERY_PARTNER)) {
                assert.deepEqual(allowedFrom(actor, to), [], `${actor} must not set ${to}`);
            }
        }
    });

    test('only the system can move an unpaid order to created', () => {
        const movers = ACTOR_LIST.filter((a) => canTransition(a, S.PENDING_PAYMENT, S.CREATED));
        assert.deepEqual(movers, [A.SYSTEM]);
    });

    test('a restaurant can never accept, prepare or ready an order still waiting for payment', () => {
        for (const to of [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP]) {
            for (const actor of [A.RESTAURANT, A.ADMIN, A.DELIVERY_PARTNER, A.USER]) {
                assert.equal(canTransition(actor, S.PENDING_PAYMENT, to), false, `${actor} -> ${to}`);
            }
        }
        assert.equal(canTransition(A.RESTAURANT, S.PENDING_PAYMENT, S.CANCELLED_BY_RESTAURANT), false, 'a restaurant cannot even reject an order it cannot see');
    });

    test('a user can only cancel (as themselves)', () => {
        assert.deepEqual(Object.keys(TRANSITIONS[A.USER]), [S.CANCELLED_BY_USER]);
    });

    test('each role records its own kind of cancellation (nobody cancels "as" a different party)', () => {
        assert.deepEqual(allowedFrom(A.USER, S.CANCELLED_BY_RESTAURANT), []);
        assert.deepEqual(allowedFrom(A.RESTAURANT, S.CANCELLED_BY_USER), []);
        assert.deepEqual(allowedFrom(A.RESTAURANT, S.CANCELLED_BY_ADMIN), []);
        assert.deepEqual(allowedFrom(A.DELIVERY_PARTNER, S.CANCELLED_BY_USER), []);
        assert.deepEqual(allowedFrom(A.DELIVERY_PARTNER, S.CANCELLED_BY_ADMIN), []);
    });

    test('every allowed move targets a real status and starts from a real status', () => {
        for (const [actor, table] of Object.entries(TRANSITIONS)) {
            for (const [to, froms] of Object.entries(table)) {
                assert.ok(isKnownStatus(to), `${actor}: ${to}`);
                for (const f of froms) assert.ok(isKnownStatus(f), `${actor}: ${f}`);
                assert.equal(new Set(froms).size, froms.length, `${actor}->${to} lists a status twice`);
            }
        }
    });
});

describe('the cases real kitchens and roads need (and the ones they must not get)', () => {
    const ok = (actor, from, to) => assert.equal(canTransition(actor, from, to), true, `${actor}: ${from} -> ${to} should be allowed`);
    const no = (actor, from, to) => assert.equal(canTransition(actor, from, to), false, `${actor}: ${from} -> ${to} should be refused`);

    test('restaurant: accept, prepare, ready, and the allowed shortcut', () => {
        ok(A.RESTAURANT, S.CREATED, S.CONFIRMED);
        ok(A.RESTAURANT, S.CONFIRMED, S.PREPARING);
        ok(A.RESTAURANT, S.PREPARING, S.READY_FOR_PICKUP);
        ok(A.RESTAURANT, S.CONFIRMED, S.READY_FOR_PICKUP);
    });
    test('restaurant: cannot skip acceptance or go backwards', () => {
        no(A.RESTAURANT, S.CREATED, S.PREPARING);
        no(A.RESTAURANT, S.CREATED, S.READY_FOR_PICKUP);
        no(A.RESTAURANT, S.PREPARING, S.CONFIRMED);
        no(A.RESTAURANT, S.READY_FOR_PICKUP, S.PREPARING);
        no(A.RESTAURANT, S.CONFIRMED, S.CONFIRMED);
    });
    test('restaurant: rejects before pickup only', () => {
        for (const from of [S.CREATED, S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP]) ok(A.RESTAURANT, from, S.CANCELLED_BY_RESTAURANT);
        for (const from of [S.PICKED_UP, S.REACHED_DROP, S.DELIVERED, S.CANCELLED_BY_USER]) no(A.RESTAURANT, from, S.CANCELLED_BY_RESTAURANT);
    });
    test('rider: may arrive before the kitchen taps Ready, but not before the restaurant accepted', () => {
        ok(A.DELIVERY_PARTNER, S.CONFIRMED, S.REACHED_PICKUP);
        ok(A.DELIVERY_PARTNER, S.PREPARING, S.REACHED_PICKUP);
        ok(A.DELIVERY_PARTNER, S.READY_FOR_PICKUP, S.REACHED_PICKUP);
        no(A.DELIVERY_PARTNER, S.CREATED, S.REACHED_PICKUP);
        no(A.DELIVERY_PARTNER, S.PENDING_PAYMENT, S.REACHED_PICKUP);
    });
    test('rider: cannot pick up food that was never accepted, or deliver without picking up', () => {
        no(A.DELIVERY_PARTNER, S.CREATED, S.PICKED_UP);
        no(A.DELIVERY_PARTNER, S.CONFIRMED, S.PICKED_UP);
        no(A.DELIVERY_PARTNER, S.READY_FOR_PICKUP, S.DELIVERED);
        no(A.DELIVERY_PARTNER, S.REACHED_PICKUP, S.DELIVERED);
        no(A.DELIVERY_PARTNER, S.REACHED_PICKUP, S.REACHED_DROP);
    });
    test('rider: the road home, with or without the "arrived" tap', () => {
        ok(A.DELIVERY_PARTNER, S.READY_FOR_PICKUP, S.PICKED_UP);
        ok(A.DELIVERY_PARTNER, S.REACHED_PICKUP, S.PICKED_UP);
        ok(A.DELIVERY_PARTNER, S.PICKED_UP, S.REACHED_DROP);
        ok(A.DELIVERY_PARTNER, S.REACHED_DROP, S.DELIVERED);
        ok(A.DELIVERY_PARTNER, S.PICKED_UP, S.DELIVERED);
    });
    test('rider: cannot cancel anything', () => {
        for (const to of CANCELLED_STATUSES) assert.deepEqual(allowedFrom(A.DELIVERY_PARTNER, to), []);
    });
    test('user: may cancel before the rider has the food', () => {
        for (const from of [S.PENDING_PAYMENT, S.CREATED, S.CONFIRMED, S.PREPARING]) ok(A.USER, from, S.CANCELLED_BY_USER);
        for (const from of [S.READY_FOR_PICKUP, S.REACHED_PICKUP, S.PICKED_UP, S.REACHED_DROP, S.DELIVERED]) no(A.USER, from, S.CANCELLED_BY_USER);
    });
    test('admin: cancels anything before pickup, but cannot deliver for the rider', () => {
        for (const from of [S.PENDING_PAYMENT, S.CREATED, S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP]) ok(A.ADMIN, from, S.CANCELLED_BY_ADMIN);
        no(A.ADMIN, S.PICKED_UP, S.CANCELLED_BY_ADMIN);
        no(A.ADMIN, S.PICKED_UP, S.DELIVERED);
    });
    test('system: confirms payment and cancels what nobody answered', () => {
        ok(A.SYSTEM, S.PENDING_PAYMENT, S.CREATED);
        ok(A.SYSTEM, S.CREATED, S.CANCELLED_BY_ADMIN);
        ok(A.SYSTEM, S.PENDING_PAYMENT, S.CANCELLED_BY_ADMIN);
        no(A.SYSTEM, S.PICKED_UP, S.CANCELLED_BY_ADMIN);
        no(A.SYSTEM, S.CREATED, S.CONFIRMED);
    });
    test('an unknown actor, status or empty input is refused, never a crash', () => {
        no('HACKER', S.CREATED, S.CONFIRMED);
        no(A.RESTAURANT, 'nonsense', S.CONFIRMED);
        no(A.RESTAURANT, S.CREATED, 'nonsense');
        no(undefined, undefined, undefined);
        assert.deepEqual(allowedFrom('HACKER', S.CONFIRMED), []);
        assert.deepEqual(nextStatuses('HACKER', S.CREATED), []);
    });
    test('allowedFrom returns a copy: changing it cannot change the rules', () => {
        allowedFrom(A.RESTAURANT, S.CONFIRMED).push('delivered');
        assert.deepEqual(allowedFrom(A.RESTAURANT, S.CONFIRMED), [S.CREATED]);
    });
    test('the table itself cannot be edited at run time', () => {
        assert.throws(() => { TRANSITIONS[A.RESTAURANT][S.DELIVERED] = [S.CREATED]; }, TypeError);
        assert.ok(Object.isFrozen(TRANSITIONS));
    });
});

describe('nextStatuses (which buttons to show)', () => {
    test('a restaurant seeing a new order: accept or reject', () => {
        assert.deepEqual(nextStatuses(A.RESTAURANT, S.CREATED).sort(), [S.CANCELLED_BY_RESTAURANT, S.CONFIRMED].sort());
    });
    test('a restaurant with a ready order can only still reject it (until the rider is there with the food)', () => {
        assert.deepEqual(nextStatuses(A.RESTAURANT, S.READY_FOR_PICKUP), [S.CANCELLED_BY_RESTAURANT]);
    });
    test('nothing to do on a finished order', () => {
        for (const a of ACTOR_LIST) for (const t of TERMINAL_STATUSES) assert.deepEqual(nextStatuses(a, t), [], `${a} ${t}`);
    });
});

describe('the whole journey', () => {
    test('created to delivered, every step allowed for the right actor', () => {
        const journey = [
            [A.SYSTEM, S.PENDING_PAYMENT, S.CREATED],
            [A.RESTAURANT, S.CREATED, S.CONFIRMED],
            [A.RESTAURANT, S.CONFIRMED, S.PREPARING],
            [A.RESTAURANT, S.PREPARING, S.READY_FOR_PICKUP],
            [A.DELIVERY_PARTNER, S.READY_FOR_PICKUP, S.REACHED_PICKUP],
            [A.DELIVERY_PARTNER, S.REACHED_PICKUP, S.PICKED_UP],
            [A.DELIVERY_PARTNER, S.PICKED_UP, S.REACHED_DROP],
            [A.DELIVERY_PARTNER, S.REACHED_DROP, S.DELIVERED],
        ];
        for (const [actor, from, to] of journey) assert.ok(canTransition(actor, from, to), `${actor}: ${from} -> ${to}`);
    });
});

describe('what the customer sees', () => {
    test('every status maps to a stage, none to UNKNOWN', () => {
        for (const s of ALL_STATUSES) assert.notEqual(customerStage(s), 'UNKNOWN', s);
        assert.equal(customerStage('banana'), 'UNKNOWN');
    });
    test('the live app has no separate "out for delivery": the rider having the food is that stage', () => {
        assert.equal(customerStage(S.PICKED_UP), 'OUT_FOR_DELIVERY');
        assert.equal(customerStage(S.REACHED_DROP), 'OUT_FOR_DELIVERY');
        assert.equal(customerStage(S.REACHED_PICKUP), 'READY_FOR_PICKUP');
    });
    test('a restaurant rejecting reads as REJECTED, anything else cancelled as CANCELLED', () => {
        assert.equal(customerStage(S.CANCELLED_BY_RESTAURANT), 'REJECTED');
        assert.equal(customerStage(S.CANCELLED_BY_USER), 'CANCELLED');
        assert.equal(customerStage(S.CANCELLED_BY_ADMIN), 'CANCELLED');
    });
    test('the stages along the happy path are in tracking order', () => {
        const stages = [S.CREATED, S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.PICKED_UP, S.DELIVERED].map(customerStage);
        assert.deepEqual(stages, CUSTOMER_TRACKING_STEPS);
    });
});
