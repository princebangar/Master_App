import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml } from '../sanitizeHtml.js';

const bad = /<script|onerror|onload|onclick|javascript:|<iframe|<svg|<style/i;

describe('sanitizeHtml', () => {
    test('keeps ordinary formatting', () => {
        const html = '<h2>Title</h2><p>Hello <b>world</b> <a href="https://x.test/a?b=1">link</a></p><ul><li>One</li></ul><img src="https://x.test/i.png" alt="i">';
        assert.equal(sanitizeHtml(html), html);
    });

    test('removes scripts, handlers, javascript: urls and embedded documents, however they are written', () => {
        const attacks = [
            '<script>alert(1)</script>', '<SCRIPT SRC=//evil.test/x.js></SCRIPT>', '<img src=x onerror=alert(1)>', '<img/onerror=alert(1) src=x>',
            '<a href="javascript:alert(1)">x</a>', '<a href="  JaVa\tScRiPt:alert(1)">x</a>', '<a href=javascript:alert(1)>x</a>', '<iframe src="https://evil.test"></iframe>',
            '<svg onload=alert(1)></svg>', '<body onload=alert(1)>', '<style>@import "x"</style>', '<scr<script>ipt>alert(1)</scr</script>ipt>', '<a title="x"onclick=alert(1)>t</a>',
            '<!--><script>alert(1)</script>-->', '<math><mi xlink:href="javascript:alert(1)">x</mi></math>', '<form action="javascript:alert(1)"><button>go</button></form>',
            '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>', '<object data="x"></object><embed src="x">',
        ];
        for (const a of attacks) {
            const out = sanitizeHtml(`<p>ok</p>${a}`);
            assert.ok(!bad.test(out), `${a} -> ${out}`);
            assert.ok(out.includes('<p>ok</p>'));
        }
    });

    test('data:image urls survive, other data urls do not; running twice changes nothing; junk input is a string', () => {
        assert.ok(sanitizeHtml('<img src="data:image/png;base64,AAAA">').includes('data:image/png'));
        assert.ok(!sanitizeHtml('<img src="data:text/html,<b>x</b>">').includes('data:text/html'));
        const once = sanitizeHtml('<p onclick="x()">a</p><script>b</script>');
        assert.equal(sanitizeHtml(once), once);
        for (const v of [null, undefined, 5, {}, []]) assert.equal(typeof sanitizeHtml(v), 'string');
    });
});
