import { afterEach, describe, expect, it } from 'vitest';
import { storageStatus, uploadsInsideApp } from '../src/services/storage';

describe('is the upload folder safe from a redeploy?', () => {
  it('a folder inside the app folder is not (the host replaces the app folder on every deploy)', () => {
    expect(uploadsInsideApp('uploads', '/app')).toBe(true);
    expect(uploadsInsideApp('/app/uploads', '/app')).toBe(true);
    expect(uploadsInsideApp('/home/u1/domains/api.aayme.com/public_html/uploads', '/home/u1/domains/api.aayme.com/public_html')).toBe(true);
    expect(uploadsInsideApp('/app', '/app')).toBe(true);
  });
  it('a folder outside the app folder is', () => {
    expect(uploadsInsideApp('/home/u1/aayme-uploads', '/home/u1/domains/api.aayme.com/public_html')).toBe(false);
    expect(uploadsInsideApp('/app-uploads', '/app')).toBe(false);          // a sibling whose name only starts the same
  });
});

describe('/health storage status', () => {
  const was = process.env.STORAGE;
  afterEach(() => { if (was === undefined) delete process.env.STORAGE; else process.env.STORAGE = was; });
  it('local disk inside the app folder warns, and says so in plain words', async () => {
    delete process.env.STORAGE;
    const st = await storageStatus();          // tests use the default "uploads" folder, which is inside the app folder
    expect(st).toMatchObject({ storage: 'local', storage_ok: true, storage_persistent: false });
    expect(st.storage_warning).toMatch(/redeploy deletes/);
  });
  it('the database or a bucket outlives a deploy, so no warning', async () => {
    for (const kind of ['db', 's3']) {
      process.env.STORAGE = kind;
      const st = await storageStatus();
      expect(st).toMatchObject({ storage: kind, storage_ok: true, storage_persistent: true });
      expect(st.storage_warning).toBeUndefined();
    }
  });
});
