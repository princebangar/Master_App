import express from 'express';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { validateCreateAddressDto, validateUpdateAddressDto } from './address.validators.js';
import { listAddresses, addAddress, updateAddress, deleteAddress, setDefaultAddress } from './address.service.js';

/**
 * The customer's address book. Mounted by a vertical under its own customer prefix
 * (food: /v1/food/user/addresses) behind authenticate + requireRoles('USER').
 * The customer is always the one in the token, never a value from the request.
 */
export const createAddressRouter = () => {
    const router = express.Router();

    router.get('/', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Addresses retrieved successfully', await listAddresses(req.user.userId))));

    router.post('/', asyncHandler(async (req, res) => {
        const dto = validateCreateAddressDto(req.body);
        return sendResponse(res, 201, 'Address saved successfully', await addAddress(req.user.userId, dto));
    }));

    router.patch('/:addressId', asyncHandler(async (req, res) => {
        const dto = validateUpdateAddressDto(req.body);
        return sendResponse(res, 200, 'Address updated successfully', await updateAddress(req.user.userId, req.params.addressId, dto));
    }));

    router.delete('/:addressId', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Address deleted successfully', await deleteAddress(req.user.userId, req.params.addressId))));

    router.patch('/:addressId/default', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Default address updated successfully', await setDefaultAddress(req.user.userId, req.params.addressId))));

    return router;
};
