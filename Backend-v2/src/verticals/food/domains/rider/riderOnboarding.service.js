import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import {
    DRIVER_CLASSES, DRIVER_INTENTS, documentAppliesTo, normalizeDriverClass, normalizeDriverIntents, vehicleIconTypesFor,
} from '../../../../core/riders/driverClasses.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { VEHICLE_TYPES, DELIVERY_TYPES_META } from '../../../../core/riders/riderDocs.js';

/**
 * What the rider sign-up screen asks, read BEFORE the applicant has an account (so no token):
 *   - options:       the "what do you have?" tree (classes and their sub-options), as data;
 *   - requirements:  for one answer, the vehicle types and documents to ask for;
 *   - vehicle check: is this vehicle number free to register? (yes/no only, never who holds it).
 *
 * The vehicle catalogue and the needed-document catalogue are admin data shared with the driver side
 * (collections `taxivehicles` and `taxidriverneededdocuments`, the same ones the old backend used). They are read
 * directly, so food does not depend on the taxi vertical's code; an empty catalogue simply offers nothing.
 */
export const VEHICLE_COLLECTION = 'taxivehicles';
export const NEEDED_DOCUMENT_COLLECTION = 'taxidriverneededdocuments';

const iconKey = (v) => String(v || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
/** Stored the same way sign-up stores it (riderAccount VEHICLE_NUMBER): upper case, no spaces or dashes. */
export const normalizeVehicleNumber = (v) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/[\s-]/g, '') : '');

const vehicleView = (v) => ({
    id: String(v._id), name: v.name || '', iconType: v.icon_types || '', transportType: v.transport_type || '',
    image: v.image || v.map_icon || '', capacity: Number(v.capacity || 0),
});
const documentView = (d) => ({
    id: String(d._id), name: d.name || '',
    // The app names uploads doc_<key>_front; documents rarely carry field_key, so the (unique) slug is the key.
    key: d.field_key || d.slug || '',
    imageType: d.image_type || 'single', fieldType: d.field_type || 'text', placeholder: d.placeholder || '', helpText: d.help_text || '',
    sortOrder: Number(d.sort_order || 0), isRequired: d.is_required !== false, appliesTo: Array.isArray(d.applies_to) ? d.applies_to : [],
});

const CLASS_LABELS = [
    [DRIVER_CLASSES.TWO_WHEELER, 'I have a 2 Wheeler', true],
    [DRIVER_CLASSES.PASSENGER_TAXI, 'Taxi for passenger delivery', true],
    [DRIVER_CLASSES.PARCEL_VEHICLE, 'Vehicle for parcel delivery', false],
];

export const createRiderOnboarding = ({ db = () => mongoose.connection, Partner = FoodDeliveryPartner } = {}) => {
    const options = () => ({
        // The sign-up form reads these two lists. Every vehicle type is eligible for Food and Quick Commerce.
        vehicleTypes: VEHICLE_TYPES,
        deliveryTypes: DELIVERY_TYPES_META,
        classes: CLASS_LABELS.map(([key, label, singleChoice]) => ({
            key, label, singleChoice,
            intents: Object.entries(DRIVER_INTENTS).filter(([, v]) => v.driverClass === key).map(([k, v]) => ({ key: k, label: v.label })),
        })),
    });

    /** `intents` may be an array (?intents=a&intents=b) or a comma list (?intents=a,b). */
    const requirements = async ({ driverClass, intents } = {}) => {
        const list = Array.isArray(intents) ? intents : String(typeof intents === 'string' ? intents : '').split(',').map((s) => s.trim()).filter(Boolean);
        const cls = normalizeDriverClass(driverClass);
        const chosen = normalizeDriverIntents(list, cls);
        const wanted = new Set(vehicleIconTypesFor({ driverClass: cls, intents: chosen }).map(iconKey));
        const conn = db();
        const [vehicles, documents] = await Promise.all([
            // `status` on a vehicle is a NUMBER (1 active, 0 not).
            wanted.size ? conn.collection(VEHICLE_COLLECTION).find({ status: { $ne: 0 } }, { projection: { name: 1, icon_types: 1, transport_type: 1, image: 1, map_icon: 1, capacity: 1 } }).limit(500).toArray() : [],
            // Documents only: the same collection holds `vehicle_field` rows (brand, year) that are not papers.
            conn.collection(NEEDED_DOCUMENT_COLLECTION).find({ active: true, template_type: 'document' }).sort({ sort_order: 1, name: 1 }).limit(200).toArray(),
        ]);
        return {
            driverClass: cls || '',
            intents: chosen,
            // A class matching no vehicle gets an empty list, never the whole fleet.
            vehicleTypes: vehicles.filter((v) => wanted.has(iconKey(v.icon_types))).map(vehicleView),
            documents: documents.filter((d) => documentAppliesTo(d, cls)).map(documentView),
        };
    };

    /** A rejected or closed application does not hold its number, so that rider can apply again. */
    const checkVehicle = async (raw) => {
        const number = normalizeVehicleNumber(raw);
        if (!number || number.length > 20 || !/^[A-Z0-9]+$/.test(number)) throw ApiError.badRequest('Vehicle number is required');
        const taken = await Partner.exists({ vehicleNumber: number, status: { $ne: 'rejected' }, deletedAt: null });
        return { vehicleNumber: number, isAvailable: !taken, message: taken ? 'Vehicle number already registered' : 'Available' };
    };

    return { options, requirements, checkVehicle };
};
