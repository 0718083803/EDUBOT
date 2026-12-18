import { describe, expect, it } from 'vitest';
import { ConfigError, isMetaConfigured, loadConfig } from '../src/config.js';

describe('config validation (Zod)', () => {
  it('applies safe defaults', () => {
    const cfg = loadConfig({});
    expect(cfg.PORT).toBe(3000);
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.WHATSAPP_PROVIDER).toBe('simulator');
    expect(cfg.SCHOOL_NAME).toBe('EduVest');
    expect(cfg.MESSAGE_LOG_RETENTION_DAYS).toBe(90);
  });

  it('coerces numeric strings', () => {
    expect(loadConfig({ PORT: '8080' }).PORT).toBe(8080);
  });

  it.each([
    [{ PORT: 'abc' }, 'PORT'],
    [{ PORT: '70000' }, 'PORT'],
    [{ WHATSAPP_PROVIDER: 'twilio' }, 'WHATSAPP_PROVIDER'],
    [{ NODE_ENV: 'staging' }, 'NODE_ENV'],
    [{ META_API_VERSION: '21' }, 'META_API_VERSION'],
    [{ PHONE_HASH_SECRET: 'short' }, 'PHONE_HASH_SECRET'],
  ])('rejects invalid value %o', (env, field) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
    try {
      loadConfig(env);
    } catch (e) {
      expect((e as ConfigError).issues.join(' ')).toContain(field);
    }
  });

  it('refuses development defaults and the simulator in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', WHATSAPP_PROVIDER: 'meta' })).toThrow(/PHONE_HASH_SECRET/);
    expect(() =>
      loadConfig({ NODE_ENV: 'production', PHONE_HASH_SECRET: 'a-real-production-secret-value' }),
    ).toThrow(/simulator/);
  });

  it('never echoes secret values in error messages', () => {
    const secret = 'EAAsupersecrettoken';
    try {
      loadConfig({ PHONE_HASH_SECRET: 'tiny', META_ACCESS_TOKEN: secret, PORT: 'nope' });
      expect.fail('should have thrown');
    } catch (e) {
      expect((e as Error).message).not.toContain(secret);
      expect((e as Error).message).not.toContain('tiny');
    }
  });

  it('treats blank Meta values as unset and detects full Meta configuration', () => {
    const blank = loadConfig({ META_ACCESS_TOKEN: '', META_PHONE_NUMBER_ID: '  ' });
    expect(blank.META_ACCESS_TOKEN).toBeUndefined();
    expect(isMetaConfigured(blank)).toBe(false);

    const full = loadConfig({
      META_ACCESS_TOKEN: 'token',
      META_PHONE_NUMBER_ID: '123',
      META_APP_SECRET: 'secret',
      META_VERIFY_TOKEN: 'verify',
    });
    expect(isMetaConfigured(full)).toBe(true);
  });
});

describe('production with Meta', () => {
  const prod = {
    NODE_ENV: 'production',
    WHATSAPP_PROVIDER: 'meta',
    PHONE_HASH_SECRET: 'a-real-production-secret-value',
  };
  it('requires every Meta secret', () => {
    expect(() => loadConfig(prod)).toThrow(/META_ACCESS_TOKEN.*\n.*META_PHONE_NUMBER_ID.*\n.*META_APP_SECRET.*\n.*META_VERIFY_TOKEN/s);
  });
  it('rejects a phone NUMBER where the Phone Number ID belongs, and a short verify token', () => {
    const err = (() => {
      try {
        loadConfig({ ...prod, META_ACCESS_TOKEN: 'x', META_PHONE_NUMBER_ID: '+263 77 386 2048', META_APP_SECRET: 'y', META_VERIFY_TOKEN: 'short' });
      } catch (e) {
        return String(e);
      }
      return '';
    })();
    expect(err).toContain('META_PHONE_NUMBER_ID: must be the numeric Phone Number ID');
    expect(err).toContain('META_VERIFY_TOKEN: must be at least 16 characters');
    expect(err).not.toContain('+263 77 386 2048'); // values are never echoed
  });
  it('accepts a complete production config', () => {
    const cfg = loadConfig({ ...prod, META_ACCESS_TOKEN: 'x', META_PHONE_NUMBER_ID: '109876543210', META_APP_SECRET: 'y', META_VERIFY_TOKEN: 'a-long-verify-token-123' });
    expect(cfg.META_API_VERSION).toBe('v25.0');
    expect(cfg.LOAD_CONTENT_ON_START).toBe(false);
  });
});
