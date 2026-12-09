import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { TaxiDriverNeededDocument } from './driver.model.js';

/**
 * The documents a driver must upload and the vehicle form fields (the `taxidriverneededdocuments` catalogue). The admin edits
 * it; the driver app reads it to build the sign-up screens; going online checks the required ones.
 */
export const DRIVER_CLASSES = ['two_wheeler', 'passenger_taxi', 'parcel_vehicle'];

const VEHICLE_FIELDS = {
    locationId: { label: 'Operating City', field_type: 'location_select', field_group: 'common', account_type: 'both', sort_order: 10 },
    serviceCategories: { label: 'Service Category', field_type: 'multi_select', field_group: 'driver', account_type: 'individual', sort_order: 20, options: ['taxi', 'outstation', 'delivery', 'pooling'] },
    vehicleTypeId: { label: 'Vehicle Type', field_type: 'vehicle_type_select', field_group: 'driver', account_type: 'individual', sort_order: 30 },
    make: { label: 'Brand / Make', field_type: 'text', field_group: 'driver', account_type: 'individual', sort_order: 40, placeholder: 'e.g. Maruti Suzuki' },
    model: { label: 'Model', field_type: 'text', field_group: 'driver', account_type: 'individual', sort_order: 50, placeholder: 'Swift, Bolt' },
    year: { label: 'Year', field_type: 'number', field_group: 'driver', account_type: 'individual', sort_order: 60, placeholder: String(new Date().getFullYear()) },
    number: { label: 'Plate Number', field_type: 'text', field_group: 'driver', account_type: 'individual', sort_order: 70, placeholder: 'DL1RT1234' },
    color: { label: 'Exterior Color', field_type: 'text', field_group: 'driver', account_type: 'individual', sort_order: 80, placeholder: 'e.g. White, Black' },
};

export const slugify = (v = '') => String(v).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/** "Driving Licence" -> "drivingLicence": the key the apps name an upload by. */
export const toDocumentKey = (v = '') => {
    const parts = String(v).trim().replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '';
    return parts.map((p, i) => (i === 0 ? p.toLowerCase() : `${p.charAt(0).toUpperCase()}${p.slice(1).toLowerCase()}`)).join('').replace(/^[^a-zA-Z]+/, '').slice(0, 30);
};

const typeOf = (item) => (item?.template_type === 'vehicle_field' ? 'vehicle_field' : 'document');

export const fieldsOf = (item) => {
    const req = item.is_required !== false;
    if (item.image_type === 'front_back') {
        return [{ key: item.front_key, label: `${item.name} Front`, side: 'front', required: req }, { key: item.back_key, label: `${item.name} Back`, side: 'back', required: req }].filter((f) => f.key);
    }
    const side = item.image_type === 'front' ? 'front' : item.image_type === 'back' ? 'back' : 'single';
    return [{ key: item.key, label: side === 'single' ? item.name : `${item.name} ${side === 'front' ? 'Front' : 'Back'}`, side, required: req }].filter((f) => f.key);
};

export const documentItem = (item) => ({
    _id: item._id, id: String(item._id), template_type: 'document', name: item.name || '', slug: item.slug || '',
    account_type: item.account_type || 'individual', image_type: item.image_type || 'front_back',
    has_expiry_date: Boolean(item.has_expiry_date), has_identify_number: Boolean(item.has_identify_number), identify_number_key: item.identify_number_key || '',
    is_editable: Boolean(item.is_editable), is_required: Boolean(item.is_required), active: item.active !== false,
    applies_to: Array.isArray(item.applies_to) ? item.applies_to : [], status: item.active === false ? 'inactive' : 'active',
    createdAt: item.createdAt, updatedAt: item.updatedAt,
});

export const vehicleFieldItem = (item) => {
    const def = VEHICLE_FIELDS[item.field_key] || {};
    return {
        _id: item._id, id: String(item._id), template_type: 'vehicle_field', name: item.name || def.label || '', account_type: item.account_type || def.account_type || 'individual',
        field_key: item.field_key || '', field_type: item.field_type || def.field_type || 'text', field_group: item.field_group || def.field_group || '', is_builtin: Boolean(VEHICLE_FIELDS[item.field_key]),
        placeholder: item.placeholder || def.placeholder || '', help_text: item.help_text || '', sort_order: Number(item.sort_order || def.sort_order || 0),
        options: Array.isArray(item.options) && item.options.length ? item.options : def.options || [], is_editable: Boolean(item.is_editable), is_required: Boolean(item.is_required),
        active: item.active !== false, status: item.active === false ? 'inactive' : 'active', createdAt: item.createdAt, updatedAt: item.updatedAt,
    };
};

const matchesRole = (accountType, role) => {
    const t = String(accountType || 'individual');
    return t === 'both' || (role === 'owner' ? t === 'fleet_drivers' : t === 'individual');
};
const matchesClass = (item, driverClass) => !driverClass || !item.applies_to?.length || item.applies_to.includes(driverClass);

export const createTemplates = ({ Model = TaxiDriverNeededDocument } = {}) => {
    /** The built-in vehicle form fields, created once so the panel and the app have something to show. */
    const ensureDefaultVehicleFields = async () => {
        if (await Model.exists({ template_type: 'vehicle_field' })) return;
        await Model.bulkWrite(Object.entries(VEHICLE_FIELDS).map(([field_key, m]) => ({
            updateOne: {
                filter: { slug: `vehicle-field-${slugify(field_key)}` },
                update: { $setOnInsert: { template_type: 'vehicle_field', field_key, name: m.label, slug: `vehicle-field-${slugify(field_key)}`, account_type: m.account_type, field_type: m.field_type, field_group: m.field_group, placeholder: m.placeholder || '', sort_order: m.sort_order / 10, options: m.options || [], is_editable: true, is_required: true, active: true } },
                upsert: true,
            },
        })), { ordered: false });
    };

    const list = async ({ activeOnly = false, includeFields = false, templateType = 'document', role = '', driverClass = '' } = {}) => {
        await ensureDefaultVehicleFields();
        const tt = String(templateType || 'document').toLowerCase();
        const query = {
            ...(activeOnly ? { active: true } : {}),
            ...(tt === 'all' ? {} : tt === 'vehicle_field' ? { template_type: 'vehicle_field' } : { $or: [{ template_type: 'document' }, { template_type: { $exists: false } }, { template_type: null }, { template_type: '' }] }),
        };
        let items = await Model.find(query).sort(tt === 'vehicle_field' ? { sort_order: 1, createdAt: 1 } : { createdAt: -1 }).lean();
        if (role) items = items.filter((i) => matchesRole(i.account_type, role));
        if (driverClass) items = items.filter((i) => typeOf(i) === 'vehicle_field' || matchesClass(i, driverClass));
        return items.map((i) => (typeOf(i) === 'vehicle_field' ? vehicleFieldItem(i) : includeFields ? { ...documentItem(i), fields: fieldsOf(i) } : documentItem(i)));
    };

    const get = async (id) => {
        const item = await Model.findById(id).lean();
        if (!item) throw ApiError.notFound('Driver needed document not found');
        return typeOf(item) === 'vehicle_field' ? vehicleFieldItem(item) : documentItem(item);
    };

    /** Keys the app may upload to for a driver of this class: the fields of the active documents. */
    const allowedDocumentKeys = async ({ role = 'driver', driverClass = '' } = {}) => {
        const items = (await list({ activeOnly: true, includeFields: true, role, driverClass })).filter((i) => i.fields);
        return new Set(items.flatMap((i) => i.fields.map((f) => f.key)));
    };

    /** The required documents for this driver: [{ name, keys, has_expiry_date, has_identify_number }]. */
    const requiredFor = async ({ role = 'driver', driverClass = '' } = {}) =>
        (await list({ activeOnly: true, includeFields: true, role, driverClass })).filter((i) => i.fields && i.is_required).map((i) => ({ name: i.name, keys: i.fields.map((f) => f.key), has_expiry_date: i.has_expiry_date, has_identify_number: i.has_identify_number }));

    const keysFor = (b, name, existing = {}) => {
        const base = toDocumentKey(name) || 'document';
        const type = b.image_type ?? existing.image_type ?? 'front_back';
        if (type === 'front_back') return { key: '', front_key: existing.front_key || `${base}Front`, back_key: existing.back_key || `${base}Back` };
        return { key: existing.key || (type === 'front' ? `${base}Front` : type === 'back' ? `${base}Back` : base), front_key: '', back_key: '' };
    };

    const create = async (b) => {
        const type = b.template_type === 'vehicle_field' ? 'vehicle_field' : 'document';
        const slug = slugify(b.slug || (type === 'vehicle_field' ? `vehicle-field-${b.field_key || b.name}` : b.name));
        if (!slug) throw ApiError.badRequest('A name is required');
        if (await Model.exists({ slug })) throw ApiError.conflict(`A driver ${type === 'vehicle_field' ? 'field' : 'document'} with this name already exists`);
        const doc = type === 'vehicle_field'
            ? { template_type: type, name: b.name, slug, field_key: b.field_key || '', field_type: b.field_type || 'text', field_group: b.field_group || '', placeholder: b.placeholder || '', help_text: b.help_text || '', sort_order: b.sort_order || 0, options: b.options || [], account_type: b.account_type || 'individual', is_editable: Boolean(b.is_editable), is_required: Boolean(b.is_required), active: b.active !== false }
            : { template_type: type, name: b.name, slug, account_type: b.account_type || 'individual', image_type: b.image_type || 'front_back', has_expiry_date: Boolean(b.has_expiry_date), has_identify_number: Boolean(b.has_identify_number), identify_number_key: b.identify_number_key || '', is_editable: Boolean(b.is_editable), is_required: Boolean(b.is_required), active: b.active !== false, applies_to: DRIVER_CLASSES.filter((c) => (b.applies_to || []).includes(c)), ...keysFor(b, b.name) };
        const row = await Model.create(doc);
        return get(row._id);
    };

    const update = async (id, b) => {
        const item = await Model.findById(id);
        if (!item) throw ApiError.notFound('Driver needed document not found');
        const set = {};
        for (const k of ['name', 'account_type', 'image_type', 'has_expiry_date', 'has_identify_number', 'identify_number_key', 'is_editable', 'is_required', 'active', 'field_type', 'field_group', 'placeholder', 'help_text', 'sort_order', 'options']) if (b[k] !== undefined) set[k] = b[k];
        if (b.applies_to !== undefined) set.applies_to = DRIVER_CLASSES.filter((c) => b.applies_to.includes(c));
        if (typeOf(item) === 'document' && b.image_type !== undefined && b.image_type !== item.image_type) Object.assign(set, keysFor(b, set.name || item.name, item)); // keep the keys uploads already use
        item.set(set);
        await item.save();
        return get(id);
    };

    const remove = async (id) => {
        const gone = await Model.findByIdAndDelete(id);
        if (!gone) throw ApiError.notFound('Driver needed document not found');
    };

    return { list, get, create, update, remove, allowedDocumentKeys, requiredFor, ensureDefaultVehicleFields };
};
