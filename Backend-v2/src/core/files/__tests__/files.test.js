import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseMultipart } from '../multipart.js';
import { createFileStorage, detectFileType, keyFromReference } from '../storage.js';
import { config } from '../../../platform/config/env.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4n82AFWEXHbQSAJyVWoGKC0UPAAAAAElFTkSuQmCC', 'base64');
const JPG = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALwBMX3/2Q==', 'base64');
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40, 3)]);

const B = 'XBOUNDARYX';
const body = (parts) => Buffer.concat([
    ...parts.flatMap((p) => [Buffer.from(`--${B}\r\n${p.headers}\r\n\r\n`), p.content, Buffer.from('\r\n')]),
    Buffer.from(`--${B}--\r\n`),
]);
const field = (name, value) => ({ headers: `Content-Disposition: form-data; name="${name}"`, content: Buffer.from(value) });
const file = (name, filename, buf, type = 'image/png') => ({ headers: `Content-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}`, content: buf });
const reqOf = (buf, type = `multipart/form-data; boundary=${B}`) => Object.assign(Readable.from([buf]), { headers: { 'content-type': type, 'content-length': String(buf.length) } });

describe('multipart reader', () => {
    test('reads fields, repeated fields, bracket names and binary files byte for byte', async () => {
        const buf = body([field('name', 'Asha'), field('menuImages', 'a'), field('menuImages', 'b'), field('documents[drivingLicense][number]', 'DL1'), file('file', 'x.png', PNG)]);
        const { fields, files } = await parseMultipart(reqOf(buf));
        assert.equal(fields.name, 'Asha');
        assert.deepEqual(fields.menuImages, ['a', 'b']);
        assert.equal(fields['documents[drivingLicense][number]'], 'DL1');
        assert.equal(files.length, 1);
        assert.ok(files[0].buffer.equals(PNG));
        assert.equal(files[0].field, 'file');
    });

    test('a file that contains the boundary-like text and CRLFs survives', async () => {
        const tricky = Buffer.concat([JPG, Buffer.from('\r\n--not-the-boundary\r\n\r\n'), Buffer.alloc(10, 9)]);
        const { files } = await parseMultipart(reqOf(body([file('file', 'a.jpg', tricky, 'image/jpeg')])));
        assert.ok(files[0].buffer.equals(tricky));
    });

    test('an empty file input is ignored', async () => {
        const { files } = await parseMultipart(reqOf(body([{ headers: 'Content-Disposition: form-data; name="file"; filename=""\r\nContent-Type: application/octet-stream', content: Buffer.alloc(0) }])));
        assert.equal(files.length, 0);
    });

    test('limits: too big a file, too many files, too many fields, a long field', async () => {
        await assert.rejects(parseMultipart(reqOf(body([file('f', 'a.png', PNG)])), { maxFileBytes: 10 }), (e) => e.statusCode === 413);
        await assert.rejects(parseMultipart(reqOf(body([file('f', 'a.png', PNG), file('f', 'b.png', PNG)])), { maxFiles: 1 }), (e) => e.statusCode === 400);
        await assert.rejects(parseMultipart(reqOf(body([field('a', '1'), field('b', '2')])), { maxFields: 1 }), (e) => e.statusCode === 400);
        await assert.rejects(parseMultipart(reqOf(body([field('a', 'x'.repeat(50))])), { maxFieldBytes: 10 }), (e) => e.statusCode === 400);
    });

    test('the whole body is capped, by declared length and by what actually arrives', async () => {
        const buf = body([file('f', 'a.png', Buffer.concat([PNG, Buffer.alloc(5000)]))]);
        await assert.rejects(parseMultipart(reqOf(buf), { maxBytes: 1000 }), (e) => e.statusCode === 413);
        const liar = reqOf(buf); liar.headers['content-length'] = '10';
        await assert.rejects(parseMultipart(liar, { maxBytes: 1000 }), (e) => e.statusCode === 413);
    });

    test('malformed bodies are a 400, never a crash', async () => {
        await assert.rejects(parseMultipart(reqOf(Buffer.from('garbage'))), (e) => e.statusCode === 400);
        await assert.rejects(parseMultipart(reqOf(body([field('a', '1')]), 'multipart/form-data')), (e) => e.statusCode === 400);
        await assert.rejects(parseMultipart(reqOf(Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="a"\r\n\r\nno end`))), (e) => e.statusCode === 400);
        await assert.rejects(parseMultipart(reqOf(Buffer.from(`--${B}\r\nX-Other: 1\r\n\r\nvalue\r\n--${B}--\r\n`))), (e) => e.statusCode === 400);
    });

    test('__proto__ as a field name does not pollute anything', async () => {
        const { fields } = await parseMultipart(reqOf(body([field('__proto__', '{"x":1}'), field('ok', '1')])));
        assert.equal(({}).x, undefined);
        assert.equal(fields.ok, '1');
        assert.equal(Object.hasOwn(fields, '__proto__'), false);
    });
});

describe('file storage', () => {
    let dir; let now; let storage;
    before(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v2-files-'));
        now = 1_700_000_000_000;
        storage = createFileStorage({ config, root: dir, publicBaseUrl: 'https://cdn.test', now: () => now });
    });
    after(() => fs.rm(dir, { recursive: true, force: true }));

    test('types come from the bytes, not from the name or the claimed type', async () => {
        assert.equal(detectFileType(PNG).ext, 'png');
        assert.equal(detectFileType(JPG).ext, 'jpg');
        assert.equal(detectFileType(PDF).ext, 'pdf');
        assert.equal(detectFileType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
        assert.equal(detectFileType(Buffer.from('<html><script>alert(1)</script></html>')), null);
        assert.equal(detectFileType(Buffer.alloc(3)), null);
    });

    test('a script renamed .png is refused; an allow-list narrows further', async () => {
        await assert.rejects(storage.put({ buffer: Buffer.from('<script>alert(1)</script>'.repeat(3)) }), (e) => e.code === 'FILE_TYPE');
        await assert.rejects(storage.put({ buffer: PDF, allow: ['image/png'] }), (e) => e.code === 'FILE_TYPE');
    });

    test('an alert sound (mp3, wav, ogg) is stored as it is and only when the route allows audio; its key is accepted back', async () => {
        const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(40)]);
        const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(20)]);
        const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40)]);
        const audio = ['audio/mpeg', 'audio/wav', 'audio/ogg'];
        for (const [buf, ext, mime] of [[MP3, 'mp3', 'audio/mpeg'], [WAV, 'wav', 'audio/wav'], [OGG, 'ogg', 'audio/ogg']]) {
            const a = await storage.put({ buffer: buf, folder: 'platform/sounds', allow: audio });
            assert.equal(a.mime, mime);
            assert.match(a.key, new RegExp(`^public/platform/sounds/[a-f0-9]{32}\.${ext}$`));
            assert.equal((await storage.readPublic(a.key)).type, mime);
            assert.equal(keyFromReference(a.url, storage), a.key);
        }
        await assert.rejects(storage.put({ buffer: MP3, allow: ['image/png'] }), (e) => e.code === 'FILE_TYPE');
        await assert.rejects(storage.put({ buffer: PNG, allow: audio }), (e) => e.code === 'FILE_TYPE');
    });

    test('stores under a random name with the .webp extension; the folder cannot escape the root', async () => {
        const a = await storage.put({ buffer: PNG, folder: '../../etc/passwd' });
        assert.match(a.key, /^public\/etc\/passwd\/[a-f0-9]{32}\.webp$/);
        assert.equal(a.mime, 'image/webp');
        assert.equal(a.url, `https://cdn.test/api/v1/files/${a.key}`);
        const b = await storage.put({ buffer: PNG, folder: '..\\..\\x' });
        assert.ok(path.resolve(dir, b.key).startsWith(dir));
        const c = await storage.put({ buffer: PNG, folder: '///' });
        assert.match(c.key, /^public\/misc\//);
        assert.notEqual(a.key, (await storage.put({ buffer: PNG, folder: '../../etc/passwd' })).key);
        const stored = await fs.readFile(path.join(dir, a.key));
        assert.equal(detectFileType(stored).ext, 'webp', 'what is on disk really is WebP, not just named that');
        assert.equal(a.size, stored.length);
    });

    test('every image format is converted to WebP; a PDF is kept as it is; an undecodable image is refused', async () => {
        const sharp = (await import('sharp')).default;
        const gif = await sharp({ create: { width: 6, height: 6, channels: 3, background: '#0a0' } }).gif().toBuffer();
        for (const [name, buf] of [['png', PNG], ['jpeg', JPG], ['gif', gif]]) {
            const r = await storage.put({ buffer: buf, folder: 'conv' });
            assert.equal(r.mime, 'image/webp', name);
            assert.match(r.key, /\.webp$/, name);
            const meta = await sharp(await fs.readFile(path.join(dir, r.key))).metadata();
            assert.equal(meta.format, 'webp', name);
        }
        // A phone photo is stored upright: EXIF orientation 6 (rotate 90) turns a 20x10 picture into 10x20.
        const tall = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#f60' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
        const rot = await storage.put({ buffer: tall, folder: 'conv' });
        const rm = await sharp(await fs.readFile(path.join(dir, rot.key))).metadata();
        assert.deepEqual([rm.width, rm.height], [10, 20]);
        const pdf = await storage.put({ buffer: PDF, folder: 'conv', visibility: 'private' });
        assert.match(pdf.key, /\.pdf$/);
        assert.ok((await fs.readFile(path.join(dir, pdf.key))).equals(PDF));
        // Looks like a JPEG (right first bytes) but is not a picture: refused with a clear message, nothing written.
        const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 9)]);
        await assert.rejects(storage.put({ buffer: fake, folder: 'conv' }), (e) => e.statusCode === 400 && e.code === 'FILE_TYPE' && /could not be read/.test(e.message));
    });

    test('public files are served only for keys this storage could have written', async () => {
        const a = await storage.put({ buffer: JPG, folder: 'food/menu' });
        const r = await storage.readPublic(a.key);
        assert.equal(r.type, 'image/webp');
        for (const bad of ['../x', 'public/../../x', 'private/x/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', 'public/a/b.png', 'public/a/../b/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png']) {
            await assert.rejects(storage.readPublic(bad), (e) => e.statusCode === 404);
        }
    });

    test('private documents have no permanent link; a signed link works until it expires and cannot be forged', async () => {
        const p = await storage.put({ buffer: PDF, folder: 'kyc', visibility: 'private' });
        assert.equal(p.url, null);
        assert.match(p.key, /^private\//);
        const link = new URL(storage.signedUrl(p.key));
        const q = Object.fromEntries(link.searchParams);
        assert.equal((await storage.readPrivate(q)).type, 'application/pdf');
        await assert.rejects(storage.readPrivate({ ...q, sig: 'f'.repeat(64) }), (e) => e.statusCode === 403);
        await assert.rejects(storage.readPrivate({ ...q, key: q.key.replace('kyc', 'other') }), (e) => e.statusCode === 403);
        await assert.rejects(storage.readPrivate({ ...q, exp: String(Number(q.exp) + 999999) }), (e) => e.statusCode === 403);
        now += 11 * 60_000;
        await assert.rejects(storage.readPrivate(q), (e) => e.statusCode === 403);
        assert.equal(storage.signedUrl('public/x/y.png'), null);
    });

    test('keyFromReference accepts only links this server made', async () => {
        const pub = await storage.put({ buffer: PNG, folder: 'a' });
        const priv = await storage.put({ buffer: PDF, folder: 'kyc', visibility: 'private' });
        assert.equal(keyFromReference(pub.url, storage), pub.key);
        assert.equal(keyFromReference({ url: pub.url }, storage), pub.key);
        assert.equal(keyFromReference(priv.key, storage), priv.key);
        assert.equal(keyFromReference(storage.signedUrl(priv.key), storage), priv.key);
        for (const bad of ['https://evil.example/x.png', 'javascript:alert(1)', 'private/../../etc/passwd', '/api/v1/files/private?key=private/a/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf&exp=1&sig=bad', '', null, undefined, 42, { url: 5 }, 'x'.repeat(5000)]) {
            assert.equal(keyFromReference(bad, storage), null, String(bad).slice(0, 40));
        }
    });
});
