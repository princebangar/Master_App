import { z } from 'zod';

/**
 * Where a worker's withdrawals go: account holder, account number, IFSC and an optional UPI ID. One definition for both places that take it
 * (sign-up in worker.service.js, and "Add bank" in workerMoney.service.js), so the two can never disagree.
 */
export const bankSchema = z.object({
    holderName: z.string().trim().min(2, 'Enter the account holder name').max(80),
    accountNumber: z.string().trim().regex(/^\d{9,18}$/, 'The account number is 9 to 18 digits'),
    ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'The IFSC code looks wrong (like HDFC0001234)'),
    bankName: z.string().trim().max(80).optional().default(''),
    upiId: z.union([z.literal(''), z.string().trim().regex(/^[\w.-]{2,64}@[\w.-]{2,32}$/, 'The UPI ID looks wrong')]).optional().default(''),
}).strip();
