import { describe, expect, it } from 'vitest';
import { EMBEDDED_CLIENT_ID, KNOWN_PROXY_SUFFIXES, loadConfig } from './config.js';

const base = { DATABASE_URL: 'postgres://db/x' };
const secret = 's'.repeat(32);

describe('loadConfig', () => {
  it('trusts an external provider by default and needs its issuer and client', () => {
    expect(() => loadConfig(base)).toThrow(/OIDC_CLIENT_ID is not set/);
    expect(() => loadConfig({ ...base, OIDC_CLIENT_ID: 'sidebar' })).toThrow(
      /OIDC_ISSUER is not set/,
    );
    const config = loadConfig({
      ...base,
      OIDC_ISSUER: 'https://idp.example/',
      OIDC_CLIENT_ID: 'sidebar',
    });
    expect(config.auth.mode).toBe('external');
    expect(config.oidc).toEqual({
      issuer: 'https://idp.example',
      clientId: 'sidebar',
      audience: 'sidebar',
    });
  });

  it('is its own issuer in embedded mode, on the public URL', () => {
    const config = loadConfig({
      ...base,
      AUTH_MODE: 'embedded',
      AUTH_SECRET: secret,
      PUBLIC_URL: 'https://anncur.example/',
      AUTH_EXTRA_ORIGINS: 'http://localhost:5173 http://localhost:3001/some/path',
      AUTH_EXTENSION_IDS: 'dmlkjhnoiinndnkboiknehimngilddpp',
      // Left over from an external provider's setup; the embedded client keeps its name.
      OIDC_CLIENT_ID: '398448124395257859',
      OIDC_ISSUER: 'http://localhost:8080',
    });
    expect(config.auth).toEqual({
      mode: 'embedded',
      secret,
      extraOrigins: ['http://localhost:5173', 'http://localhost:3001'],
      extensionIds: ['dmlkjhnoiinndnkboiknehimngilddpp'],
      signup: 'approval',
      autoApproveDomains: [],
      maxPending: 200,
      providers: [],
      autolink: [],
    });
    expect(config.oidc).toEqual({
      issuer: 'https://anncur.example',
      clientId: EMBEDDED_CLIENT_ID,
      audience: 'https://anncur.example',
    });
  });

  it('reads the sign-up policy, the approved domains and the queue cap', () => {
    const config = loadConfig({
      ...base,
      AUTH_MODE: 'embedded',
      AUTH_SECRET: secret,
      AUTH_SIGNUP: 'open',
      AUTH_AUTO_APPROVE_DOMAINS: '@Example.org, uni.example',
      AUTH_MAX_PENDING: '5',
    });
    expect(config.auth).toMatchObject({
      signup: 'open',
      autoApproveDomains: ['example.org', 'uni.example'],
      maxPending: 5,
    });
    expect(() =>
      loadConfig({ ...base, AUTH_MODE: 'embedded', AUTH_SECRET: secret, AUTH_SIGNUP: 'maybe' }),
    ).toThrow(/AUTH_SIGNUP/);
    expect(() =>
      loadConfig({ ...base, AUTH_MODE: 'embedded', AUTH_SECRET: secret, AUTH_MAX_PENDING: '-1' }),
    ).toThrow(/AUTH_MAX_PENDING/);
  });

  it('reads the upstream providers, and wants each one whole', () => {
    const env = {
      ...base,
      AUTH_MODE: 'embedded',
      AUTH_SECRET: secret,
      UPSTREAM_GOOGLE_CLIENT_ID: 'g',
      UPSTREAM_GOOGLE_CLIENT_SECRET: 'gs',
      UPSTREAM_GITHUB_CLIENT_ID: 'h',
      UPSTREAM_GITHUB_CLIENT_SECRET: 'hs',
      UPSTREAM_OIDC_ISSUER: 'https://sso.example/realms/x/',
      UPSTREAM_OIDC_CLIENT_ID: 'o',
      UPSTREAM_OIDC_CLIENT_SECRET: 'os',
      UPSTREAM_OIDC_NAME: 'Campus',
      AUTH_AUTOLINK: 'google, oidc',
    };
    const { providers, autolink } = loadConfig(env).auth;
    expect(providers.map((p) => [p.id, p.label, p.kind, p.issuer])).toEqual([
      ['google', 'Google', 'oidc', 'https://accounts.google.com'],
      ['github', 'GitHub', 'github', undefined],
      ['oidc', 'Campus', 'oidc', 'https://sso.example/realms/x'],
    ]);
    expect(autolink).toEqual(['google', 'oidc']);
    expect(() => loadConfig({ ...env, UPSTREAM_GITHUB_CLIENT_SECRET: '' })).toThrow(/together/);
    expect(() => loadConfig({ ...env, UPSTREAM_OIDC_ISSUER: '' })).toThrow(/UPSTREAM_OIDC_ISSUER/);
  });

  it('refuses embedded mode without a long enough secret, and unknown modes', () => {
    expect(() => loadConfig({ ...base, AUTH_MODE: 'embedded' })).toThrow(/AUTH_SECRET/);
    expect(() => loadConfig({ ...base, AUTH_MODE: 'embedded', AUTH_SECRET: 'short' })).toThrow(
      /AUTH_SECRET/,
    );
    expect(() => loadConfig({ ...base, AUTH_MODE: 'magic' })).toThrow(/AUTH_MODE/);
  });

  describe('suggestion endpoints', () => {
    const external = { ...base, OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'sidebar' };

    it('are off by default', () => {
      expect(loadConfig(external).extractEndpoints).toEqual([]);
    });

    it('are read from a JSON list, without trailing slashes', () => {
      const config = loadConfig({
        ...external,
        EXTRACT_ENDPOINTS: JSON.stringify([
          { label: 'This computer', url: 'http://localhost:11434/', models: ['llama3.1:8b'] },
          { label: 'Lab server', url: 'https://llm.lab.example/v1' },
        ]),
      });
      expect(config.extractEndpoints).toEqual([
        { label: 'This computer', url: 'http://localhost:11434', models: ['llama3.1:8b'] },
        { label: 'Lab server', url: 'https://llm.lab.example/v1', models: [] },
      ]);
    });

    it('refuse malformed entries', () => {
      const load = (value: unknown) =>
        loadConfig({ ...external, EXTRACT_ENDPOINTS: JSON.stringify(value) });
      expect(() => loadConfig({ ...external, EXTRACT_ENDPOINTS: '{' })).toThrow(/JSON array/);
      expect(() => load({ url: 'http://localhost' })).toThrow(/JSON array/);
      expect(() => load([{ url: 'http://localhost' }])).toThrow(/label is required/);
      expect(() => load([{ label: 'x', url: 'ftp://host' }])).toThrow(/http or https/);
      expect(() => load([{ label: 'x', url: 'https://u:p@host' }])).toThrow(/credentials/);
      expect(() => load([{ label: 'x', url: 'https://host', models: [1] }])).toThrow(/models/);
    });

    it('can be held to loopback hosts', () => {
      const env = (url: string) => ({
        ...external,
        EXTRACT_LOCAL_ONLY: 'true',
        EXTRACT_ENDPOINTS: JSON.stringify([{ label: 'x', url }]),
      });
      for (const url of ['http://localhost:11434', 'http://127.0.0.1:8080', 'http://[::1]:1234']) {
        expect(loadConfig(env(url)).extractEndpoints).toHaveLength(1);
      }
      expect(() => loadConfig(env('https://llm.lab.example'))).toThrow(/only loopback hosts/);
      expect(() => loadConfig(env('http://localhost.evil.example'))).toThrow(/only loopback/);
      expect(() => loadConfig({ ...external, EXTRACT_LOCAL_ONLY: 'yes' })).toThrow(
        /EXTRACT_LOCAL_ONLY/,
      );
    });
  });
  describe('proxy hosts', () => {
    const external = { ...base, OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'sidebar' };

    it('lists the known ones, and adds those given, in lower case and once each', () => {
      expect(loadConfig(external).proxySuffixes).toEqual(KNOWN_PROXY_SUFFIXES);
      expect(
        loadConfig({
          ...external,
          PROXY_SUFFIXES: 'LibProxy.lib.unc.edu, ezproxy.example.org *.proxy.example.net',
        }).proxySuffixes,
      ).toEqual([...KNOWN_PROXY_SUFFIXES, 'ezproxy.example.org', '*.proxy.example.net']);
    });

    it('refuses what is not a host name', () => {
      expect(() =>
        loadConfig({ ...external, PROXY_SUFFIXES: 'https://libproxy.lib.unc.edu' }),
      ).toThrow(/PROXY_SUFFIXES/);
    });
  });
  describe('variant lookup', () => {
    const external = { ...base, OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'sidebar' };

    it('is on by default, against the public services', () => {
      expect(loadConfig(external).variantLookup).toEqual({
        enabled: true,
        registryUrl: 'https://reg.genome.network',
        variantValidatorUrl: 'https://rest.variantvalidator.org',
        timeoutMs: 20_000,
      });
    });

    it('can be turned off or pointed elsewhere', () => {
      const config = loadConfig({
        ...external,
        VARIANT_LOOKUP: 'off',
        VARIANT_REGISTRY_URL: 'https://registry.lab.example/',
        VARIANT_LOOKUP_TIMEOUT_MS: '5000',
      });
      expect(config.variantLookup).toMatchObject({
        enabled: false,
        registryUrl: 'https://registry.lab.example',
        timeoutMs: 5000,
      });
    });

    it('refuses values it cannot read', () => {
      expect(() => loadConfig({ ...external, VARIANT_LOOKUP: 'yes' })).toThrow(/VARIANT_LOOKUP/);
      expect(() => loadConfig({ ...external, VARIANT_REGISTRY_URL: 'nowhere' })).toThrow(
        /VARIANT_REGISTRY_URL/,
      );
    });
  });
});
