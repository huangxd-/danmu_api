import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleRequest, netlifyHandler, vercelHandler } from '../../worker.js';
import { getSourceByKey } from '../../sources/registry.js';
import { Globals } from '../../configs/globals.js';
import { buildLocalDanmuResourceKey } from '../../utils/local-danmu-parser.js';
import { saveLocalDanmu } from '../../utils/local-danmu-store.js';
import { createLiteClient, danuniV3BundleComponent } from '../../ui/web/ui/dan-any/dan-any-lite.js';

test('statsbundle 复用 V3 导出，不影响普通 JSON 或分片响应', async (t) => {
    const cwd = process.cwd();
    const root = await mkdtemp(join(tmpdir(), 'danmu-stats-'));
    process.chdir(root);
    t.after(async () => {
        process.chdir(cwd);
        await rm(root, { recursive: true, force: true });
    });
    const env = { SOURCE_ORDER: 'local', DAN_ANY_MODE: 'lite', LOG_LEVEL: 'error' };
    Globals.init(env);
    Globals.deployPlatform = 'node';
    const fields = { title: '统计测试', year: 2026, type: 'tv', episode: 1 };
    const resourceKey = buildLocalDanmuResourceKey(fields);
    await saveLocalDanmu({ ...fields, resourceKey, count: 2, comments: [
        { p: '1.00,1,16777215', m: '前方高能', t: 1 },
        { p: '31.00,5,16711680', m: '测试', t: 31 },
    ] });
    const url = 'http://localhost/api/v2/comment?url=' + encodeURIComponent('local:' + resourceKey);
    const get = query => handleRequest(new Request(url + query), env, 'node', '127.0.0.1');

    const response = await get('&format=json&statsbundle=true');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.match(response.headers.get('content-disposition'), /danuni\.v3\.bundle\.binpb/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const client = createLiteClient().use(danuniV3BundleComponent);
    const records = client.import(bytes, danuniV3BundleComponent.find(entry => entry.kind === 'adapter').id);
    assert.equal(records.length, 2);
    assert.equal(records[0].text, '前方高能');
    assert.equal(records[1].placement, 3);
    assert.equal(records[1].colorRgb, 16711680);

    const plain = await get('&format=json');
    assert.equal(plain.headers.get('content-type'), 'application/json');
    assert.equal((await plain.json()).count, 2);
    const segments = await get('&format=json&statsbundle=1&segmentflag=1');
    assert.equal(segments.headers.get('content-type'), 'application/json');
    assert.equal((await segments.json()).segmentList.length, 1);
});

test('Vercel 和 Netlify 始终以二进制返回统计 Bundle', async (t) => {
    const env = { TOKEN: 'stats-fixture-' + process.pid, SOURCE_ORDER: 'local', DAN_ANY_MODE: 'lite', LOG_LEVEL: 'error' };
    for (const [key, value] of Object.entries({ ...env, RATE_LIMIT_MAX_REQUESTS: '0' })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => {
            if (previous === undefined) delete process.env[key];
            else process.env[key] = previous;
        });
    }
    t.mock.method(getSourceByKey('local'), 'getComments', async () => [{ p: '1,1,16777215', m: '测试' }]);
    const url = `http://localhost/${env.TOKEN}/api/v2/comment?url=local%3Afixture&format=json&statsbundle=true`;
    const captured = { headers: {} };
    await vercelHandler({ url, method: 'GET', headers: { 'x-forwarded-for': '127.0.0.1' } }, {
        status(value) { captured.status = value; },
        setHeader(key, value) { captured.headers[key] = value; },
        send(value) { captured.body = value; },
    });
    assert.equal(captured.status, 200);
    assert.equal(captured.headers['content-type'], 'application/octet-stream');
    assert.ok(Buffer.isBuffer(captured.body));

    const netlify = await netlifyHandler({ rawUrl: url, httpMethod: 'GET', headers: {} }, { ip: '127.0.0.1' });
    assert.equal(netlify.statusCode, 200);
    assert.equal(netlify.isBase64Encoded, true);
    assert.deepEqual(Buffer.from(netlify.body, 'base64'), captured.body);
});