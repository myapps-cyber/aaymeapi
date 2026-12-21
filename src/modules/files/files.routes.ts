import crypto from 'crypto';
import express, { Router } from 'express';
import { exec, pool, q, q1 } from '../../db/pool';
import { authenticate } from '../../middleware/auth';
import { cleanFileName, cleanFolder, detectFile, extensionOf, INLINE_MIMES, ALLOWED_EXTENSIONS } from '../../services/filetype';
import { storage } from '../../services/storage';
import { audit } from '../../utils/audit';
import { AppError, asyncHandler, forbidden, notFound } from '../../utils/errors';
import { idParam } from '../../utils/http';

/**
 * File library: every signed-in user keeps documents in folders; only the owner and an admin can open them.
 * Upload = the file's bytes as the request body (Content-Type application/octet-stream or the file's own type; not JSON),
 * with ?name=<file name>&folder=<folder>. Limits: FILES_MAX_MB per file (default 25) and FILES_QUOTA_MB per person (default 500).
 */
export const filesRouter = Router();

const maxBytes = () => Math.max(1, Number(process.env.FILES_MAX_MB ?? 25)) * 1024 * 1024;
const quotaBytes = () => Math.max(1, Number(process.env.FILES_QUOTA_MB ?? 500)) * 1024 * 1024;
const rawBody = (req: express.Request, res: express.Response, next: express.NextFunction) => express.raw({ type: () => true, limit: maxBytes() })(req, res, next);

const present = (f: any) => ({ id: f.id, name: f.file_name, folder: f.folder, mime: f.mime, size: Number(f.size_bytes), at: f.created_at, ...(f.owner !== undefined && { owner: f.owner, owner_id: f.owner_id }) });
const isAdmin = (req: express.Request) => req.auth!.role === 'admin';

filesRouter.use(authenticate);

filesRouter.get('/types', (_req, res) => res.json({ extensions: ALLOWED_EXTENSIONS, max_mb: maxBytes() / 1048576, quota_mb: quotaBytes() / 1048576 }));

filesRouter.post('/', rawBody, asyncHandler(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError(415, 'BAD_FILE', 'Send the file itself as the request body (Content-Type: application/octet-stream), with ?name=file.ext');
  const rawName = String(req.query.name ?? '');
  if (!extensionOf(rawName)) throw new AppError(400, 'BAD_NAME', 'Add ?name=<file name with its extension, for example invoice.pdf>');
  const kind = detectFile(req.body, rawName);
  if (!kind) throw new AppError(415, 'BAD_FILE', `That file type is not allowed, or the file does not match its extension. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`);
  const me = req.auth!.userId;
  const used = await q1<any>(pool, 'SELECT COALESCE(SUM(size_bytes),0) n, COUNT(*) c FROM user_files WHERE owner_id = ?', [me]);
  if (Number(used!.n) + req.body.length > quotaBytes()) throw new AppError(413, 'QUOTA', `Your file space is full (${Math.round(quotaBytes() / 1048576)} MB). Delete some files first`);
  if (Number(used!.c) >= 5000) throw new AppError(413, 'QUOTA', 'You have reached the limit of 5000 files');
  const name = cleanFileName(rawName, `file.${kind.ext}`);
  const folder = cleanFolder(String(req.query.folder ?? ''));
  const key = `file-${crypto.randomBytes(20).toString('hex')}.${kind.ext}`;
  await storage.put(key, req.body, kind.mime);
  const r = await exec(pool, 'INSERT INTO user_files (owner_id, folder, file_name, file_key, mime, size_bytes) VALUES (?,?,?,?,?,?)', [me, folder, name, key, kind.mime, req.body.length]);
  res.status(201).json({ id: r.insertId, name, folder, mime: kind.mime, size: req.body.length });
}));

/** Folders with their file counts, and how much space is used. An admin can pass ?all=1 to see everyone's. */
filesRouter.get('/folders', asyncHandler(async (req, res) => {
  const all = isAdmin(req) && req.query.all === '1';
  const where = all ? '' : 'WHERE owner_id = ?';
  const p = all ? [] : [req.auth!.userId];
  const folders = await q<any>(pool, `SELECT folder, COUNT(*) files, COALESCE(SUM(size_bytes),0) bytes FROM user_files ${where} GROUP BY folder ORDER BY folder`, p);
  const used = folders.reduce((s, f) => s + Number(f.bytes), 0);
  res.json({ folders: folders.map((f) => ({ name: f.folder, files: Number(f.files), bytes: Number(f.bytes) })), used_bytes: used, quota_bytes: quotaBytes(), max_file_bytes: maxBytes() });
}));

filesRouter.get('/', asyncHandler(async (req, res) => {
  const all = isAdmin(req) && req.query.all === '1';
  const where: string[] = []; const p: any[] = [];
  if (!all) { where.push('f.owner_id = ?'); p.push(req.auth!.userId); }
  if (req.query.folder) { where.push('f.folder = ?'); p.push(cleanFolder(String(req.query.folder))); }
  if (req.query.q) { where.push('f.file_name LIKE ?'); p.push(`%${String(req.query.q).replace(/[%_\\]/g, '\\$&').slice(0, 60)}%`); }
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  const rows = await q<any>(pool, `SELECT f.*, u.name owner FROM user_files f JOIN users u ON u.id = f.owner_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY f.id DESC LIMIT ${limit}`, p);
  res.json({ files: rows.map((f) => present(all ? f : { ...f, owner: undefined })) });
}));

async function reachable(req: express.Request) {
  const f = await q1<any>(pool, 'SELECT * FROM user_files WHERE id = ?', [idParam(req)]);
  if (!f) throw notFound('File');
  if (f.owner_id !== req.auth!.userId && !isAdmin(req)) throw notFound('File');    // someone else's file looks like a missing one
  return f;
}

filesRouter.get('/:id', asyncHandler(async (req, res) => {
  const f = await reachable(req);
  const bytes = await storage.read(f.file_key);
  if (!bytes) throw new AppError(410, 'GONE', 'The file is no longer available');
  const inline = req.query.inline === '1' && INLINE_MIMES.has(f.mime);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${String(f.file_name).replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.file_name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.send(bytes);
}));

filesRouter.delete('/:id', asyncHandler(async (req, res) => {
  const f = await reachable(req);
  if (f.owner_id !== req.auth!.userId && !isAdmin(req)) throw forbidden();
  await exec(pool, 'DELETE FROM user_files WHERE id = ?', [f.id]);
  await storage.remove(f.file_key).catch(() => undefined);
  if (f.owner_id !== req.auth!.userId) await audit(req.auth!.userId, 'file.delete', 'user_files', f.id, { name: f.file_name, owner_id: f.owner_id });
  res.status(204).end();
}));
