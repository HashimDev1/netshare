import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isCloudFetchDevAllowedUrl, parseCloudFetchDevAllowHosts } from '../services/cloudFetchDevAllowlist.js';
import { safeCloudHttpRequest } from '../services/cloudExecutionService.js';

const dev = hosts => ({ NODE_ENV: 'development', CLOUD_FETCH_DEV_ALLOW_HOSTS: hosts });

describe('cloud fetch dev allowlist rules', () => {
  it('matches host and port exactly', () => {
    const env = dev('127.0.0.1:8099');
    expect(isCloudFetchDevAllowedUrl('http://127.0.0.1:8099/a', env)).toBe(true);
    for (const url of ['http://127.0.0.1:8098/', 'http://127.0.0.1/', 'http://localhost:8099/', 'http://127.0.0.2:8099/', 'http://user@127.0.0.1:8099/', 'ftp://127.0.0.1:8099/', 'http://127.0.0.1.evil.com:8099/']) {
      expect(isCloudFetchDevAllowedUrl(url, env)).toBe(false);
    }
  });

  it('is ignored in production and accepts loopback entries only', () => {
    expect(isCloudFetchDevAllowedUrl('http://127.0.0.1:8099/', { ...dev('127.0.0.1:8099'), NODE_ENV: 'production' })).toBe(false);
    expect([...parseCloudFetchDevAllowHosts(dev('169.254.169.254:80, 10.0.0.5:80, *, 127.0.0.1, 127.0.0.1:99999, localhost:8099'))]).toEqual(['localhost:8099']);
  });
});

describe('cloud fetch with the allowlist', () => {
  let server; let port; const saved = { ...process.env };
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redirect') { res.writeHead(302, { Location: `http://127.0.0.1:${port + 1}/` }); return res.end(); }
      res.setHeader('Content-Type', 'text/html'); return res.end('<h1>ok</h1>');
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    port = server.address().port;
  });
  afterEach(() => { process.env.NODE_ENV = saved.NODE_ENV; delete process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS; });
  afterAll(() => new Promise(done => server.close(done)));

  it('opens the listed host only outside production', async () => {
    const url = `http://127.0.0.1:${port}/`;
    delete process.env.ALLOW_LOCALHOST_TESTING;
    await expect(safeCloudHttpRequest(url)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    process.env.CLOUD_FETCH_DEV_ALLOW_HOSTS = `127.0.0.1:${port}`;
    await expect(safeCloudHttpRequest(url, { allowHttp: false, allowedPorts: [443] })).resolves.toMatchObject({ statusCode: 200 });
    await expect(safeCloudHttpRequest(`${url}redirect`)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    process.env.NODE_ENV = 'production';
    await expect(safeCloudHttpRequest(url)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });
});
