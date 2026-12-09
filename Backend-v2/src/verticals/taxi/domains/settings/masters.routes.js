import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { Country, AppLanguage, UserPreference } from './settings.models.js';
import { SEED_COUNTRIES, SEED_LANGUAGES } from './settings.defaults.js';
import { ok, parse, oid, qs, pageOf, paginatorOf, searchRe, escapeRegex } from './settings.kit.js';
import { media } from './settings.schemas.js';

/**
 * The Masters pages: languages, countries and rider preferences.
 *
 *   /admin/languages      GET list (seeded with English, Hindi, Arabic on first use) / POST / GET :id / PATCH :id /
 *                         PATCH :id/status / DELETE :id          (taxi_cms)
 *   /admin/countries      GET (?active=1, ?search, paged) / PATCH :id {active}                    (taxi_settings)
 *   /countries            GET active countries, no sign-in (the apps' sign-up forms)
 *   /admin/preferences    GET list / POST (JSON or multipart with an icon file) / GET :id / PATCH :id /
 *                         PATCH :id/status / DELETE :id          (taxi_settings)
 *
 * Lists answer `data.results` and, as the panel's pages read them, top-level `results` and `paginator.data`.
 */
const bit = z.union([z.boolean(), z.number().int().min(0).max(1), z.enum(['0', '1', 'true', 'false'])]).transform((v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0));
const listOk = (res, rows, paginator) => ok(res, { results: rows, ...(paginator ? { paginator } : {}) }, 'OK', 200, { results: rows, paginator: { ...(paginator || {}), data: rows } });

// ------------------------------------------------------------------------------------------------ languages
const langView = (l) => ({ _id: String(l._id), id: String(l._id), name: l.name || '', code: l.code || '', active: Number(l.active ?? 1), default_status: Number(l.default_status ?? 0), createdAt: l.createdAt, updatedAt: l.updatedAt });
const langBody = z.object({
    name: z.string().trim().min(1).max(60),
    code: z.string().trim().toLowerCase().regex(/^[a-z]{2,3}(-[a-z]{2,4})?$/, 'must be a language code like en or pt-br'),
    active: bit,
    default_status: bit,
});

/** One default language: clear the flag on the others, then set it. */
const makeDefault = async (id) => {
    await AppLanguage.updateMany({ _id: { $ne: id }, default_status: 1 }, { $set: { default_status: 0 } });
    await AppLanguage.updateOne({ _id: id }, { $set: { default_status: 1, active: 1 } });
};

export const createLanguagesRouter = () => {
    const r = express.Router();
    const read = need('taxi_cms'); const write = need('taxi_cms', 'write');

    r.get('/', read, asyncHandler(async (_req, res) => {
        if (await AppLanguage.estimatedDocumentCount() === 0) await AppLanguage.insertMany(SEED_LANGUAGES);
        listOk(res, (await AppLanguage.find().sort({ code: 1 }).limit(200).lean()).map(langView));
    }));
    r.get('/:id', read, asyncHandler(async (req, res) => {
        const l = await AppLanguage.findById(oid(req.params.id, 'language id')).lean();
        if (!l) throw ApiError.notFound('Language not found');
        ok(res, langView(l));
    }));
    r.post('/', write, asyncHandler(async (req, res) => {
        const b = parse(langBody.partial({ active: true, default_status: true }), req.body);
        if (await AppLanguage.exists({ code: b.code })) throw ApiError.conflict('A language with this code already exists');
        const doc = await AppLanguage.create({ name: b.name, code: b.code, active: b.active ?? 1, default_status: 0 });
        if (b.default_status === 1) await makeDefault(doc._id);
        await recordAudit(req, 'taxi.language.create', { entity: 'taxi_language', entityId: doc._id, after: { name: b.name, code: b.code } });
        ok(res, langView(await AppLanguage.findById(doc._id).lean()), 'Language created', 201);
    }));
    r.patch('/:id/status', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'language id');
        const { active } = parse(z.object({ active: bit }), req.body);
        const cur = await AppLanguage.findById(id).lean();
        if (!cur) throw ApiError.notFound('Language not found');
        if (active === 0 && Number(cur.default_status) === 1) throw ApiError.conflict('The default language cannot be switched off. Make another language the default first.');
        const doc = await AppLanguage.findByIdAndUpdate(id, { $set: { active } }, { new: true }).lean();
        await recordAudit(req, 'taxi.language.status', { entity: 'taxi_language', entityId: id, before: { active: cur.active }, after: { active } });
        ok(res, langView(doc), 'Updated');
    }));
    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'language id');
        const b = parse(langBody.partial(), req.body);
        const cur = await AppLanguage.findById(id).lean();
        if (!cur) throw ApiError.notFound('Language not found');
        if (b.code && b.code !== cur.code && await AppLanguage.exists({ code: b.code, _id: { $ne: id } })) throw ApiError.conflict('A language with this code already exists');
        const { default_status: makeDef, ...set } = b;
        if (set.active === 0 && (Number(cur.default_status) === 1 || makeDef === 1)) throw ApiError.conflict('The default language cannot be switched off.');
        if (makeDef === 1 && (set.active ?? cur.active) !== 1) throw ApiError.conflict('Switch the language on before making it the default.');
        if (makeDef === 0 && Number(cur.default_status) === 1) throw ApiError.conflict('There must be a default language. Make another one the default instead.');
        if (Object.keys(set).length) await AppLanguage.updateOne({ _id: id }, { $set: set });
        if (makeDef === 1) await makeDefault(id);
        await recordAudit(req, 'taxi.language.update', { entity: 'taxi_language', entityId: id, before: langView(cur), after: b });
        ok(res, langView(await AppLanguage.findById(id).lean()), 'Updated');
    }));
    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'language id');
        const cur = await AppLanguage.findById(id).lean();
        if (!cur) throw ApiError.notFound('Language not found');
        if (Number(cur.default_status) === 1) throw ApiError.conflict('The default language cannot be deleted.');
        await AppLanguage.deleteOne({ _id: id });
        await recordAudit(req, 'taxi.language.delete', { entity: 'taxi_language', entityId: id, before: langView(cur) });
        ok(res, { deleted: true }, 'Deleted');
    }));
    return r;
};

// ------------------------------------------------------------------------------------------------ countries
const countryView = (c) => ({ _id: String(c._id), id: String(c._id), name: c.name, code: c.code, active: c.active !== false });

const ensureCountries = async () => {
    if (await Country.estimatedDocumentCount() === 0) {
        await Country.bulkWrite(SEED_COUNTRIES.map((c) => ({ updateOne: { filter: { code: c.code }, update: { $setOnInsert: { ...c, active: true } }, upsert: true } })));
    }
};

export const createCountriesAdminRouter = () => {
    const r = express.Router();
    r.get('/', need('taxi_settings'), asyncHandler(async (req, res) => {
        await ensureCountries();
        const { page, limit, skip } = pageOf(req.query, { def: 10, max: 300 });
        const filter = {};
        if (['1', 'true'].includes(qs(req.query, 'active', 6))) filter.active = true;
        const re = searchRe(qs(req.query, 'search', 80));
        if (re) filter.$or = [{ name: re }, { code: re }];
        const [rows, total] = await Promise.all([Country.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(), Country.countDocuments(filter)]);
        listOk(res, rows.map(countryView), paginatorOf(total, page, limit));
    }));
    r.patch('/:id', need('taxi_settings', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'country id');
        const { active } = parse(z.object({ active: z.boolean() }), req.body);
        const cur = await Country.findById(id).lean();
        if (!cur) throw ApiError.notFound('Country not found');
        const doc = await Country.findByIdAndUpdate(id, { $set: { active } }, { new: true }).lean();
        await recordAudit(req, 'taxi.country.status', { entity: 'taxi_country', entityId: id, before: { active: cur.active }, after: { active } });
        ok(res, countryView(doc), 'Updated');
    }));
    return r;
};

export const createCountriesPublicRouter = () => {
    const r = express.Router();
    r.get('/', asyncHandler(async (_req, res) => {
        await ensureCountries();
        const rows = await Country.find({ active: true }).sort({ name: 1 }).limit(300).lean();
        listOk(res, rows.map(countryView));
    }));
    return r;
};

// ------------------------------------------------------------------------------------------------ preferences
const prefView = (p) => ({ _id: String(p._id), id: String(p._id), name: p.name || '', icon: p.icon || '', active: Number(p.active ?? 1), createdAt: p.createdAt, updatedAt: p.updatedAt });
const prefName = z.string().trim().min(1, 'Name is required').max(60);

export const createPreferencesRouter = ({ service, limits }) => {
    const r = express.Router();
    const read = need('taxi_settings'); const write = need('taxi_settings', 'write');
    const form = multipartBody(limits);

    /** The icon: an uploaded file, else a link / inline image in the body. Undefined when none was sent. */
    const iconOf = async (req) => {
        const file = (req.files || []).find((f) => ['icon', 'file'].includes(f.field));
        if (file) {
            const put = await fileStorage.put({ buffer: file.buffer, folder: 'taxi-preferences', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
            return put.url;
        }
        if (typeof req.body?.icon === 'string') return service.inlineToUrl(parse(media, req.body.icon), 'taxi-preferences');
        return undefined;
    };

    r.get('/', read, asyncHandler(async (_req, res) => listOk(res, (await UserPreference.find().sort({ createdAt: -1 }).limit(200).lean()).map(prefView))));
    r.get('/:id', read, asyncHandler(async (req, res) => {
        const p = await UserPreference.findById(oid(req.params.id, 'preference id')).lean();
        if (!p) throw ApiError.notFound('Preference not found');
        ok(res, prefView(p));
    }));
    r.post('/', write, form, asyncHandler(async (req, res) => {
        const name = parse(prefName, req.body?.name);
        if (await UserPreference.exists({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') })) throw ApiError.conflict('A preference with this name already exists');
        const doc = await UserPreference.create({ name, icon: (await iconOf(req)) || '', active: 1 });
        await recordAudit(req, 'taxi.preference.create', { entity: 'taxi_preference', entityId: doc._id, after: { name } });
        ok(res, prefView(doc.toObject()), 'Preference created', 201);
    }));
    r.patch('/:id/status', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'preference id');
        const { active } = parse(z.object({ active: bit }), req.body);
        const doc = await UserPreference.findByIdAndUpdate(id, { $set: { active } }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Preference not found');
        await recordAudit(req, 'taxi.preference.status', { entity: 'taxi_preference', entityId: id, after: { active } });
        ok(res, prefView(doc), 'Updated');
    }));
    r.patch('/:id', write, form, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'preference id');
        const set = {};
        if (req.body?.name !== undefined) set.name = parse(prefName, req.body.name);
        const icon = await iconOf(req);
        if (icon !== undefined) set.icon = icon;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const doc = await UserPreference.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Preference not found');
        await recordAudit(req, 'taxi.preference.update', { entity: 'taxi_preference', entityId: id, after: { name: set.name } });
        ok(res, prefView(doc), 'Updated');
    }));
    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'preference id');
        const doc = await UserPreference.findByIdAndDelete(id).lean();
        if (!doc) throw ApiError.notFound('Preference not found');
        await recordAudit(req, 'taxi.preference.delete', { entity: 'taxi_preference', entityId: id, before: { name: doc.name } });
        ok(res, { deleted: true }, 'Deleted');
    }));
    return r;
};
