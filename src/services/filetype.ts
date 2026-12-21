/**
 * Which files the library accepts. The bytes are checked, not the Content-Type header: a file must look like what its extension
 * says, and anything that a browser could run (HTML, SVG, scripts) or a computer could run (exe, apk, bat) is refused.
 */
export interface FileKind { mime: string; ext: string }

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  zip: 'application/zip',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav',
  txt: 'text/plain', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', md: 'text/markdown', log: 'text/plain',
};
const OLE = new Set(['doc', 'xls', 'ppt']);
const ZIPPED = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'zip']);
const TEXT = new Set(['txt', 'csv', 'tsv', 'json', 'md', 'log']);

export const ALLOWED_EXTENSIONS = Object.keys(MIME);
/** Files a browser may show in the page. Everything else is only ever downloaded. */
export const INLINE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);

export const extensionOf = (name: string): string => (/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? '').toLowerCase();

function isText(b: Buffer): boolean {
  const n = Math.min(b.length, 8192);
  for (let i = 0; i < n; i++) if (b[i] === 0) return false;                       // a NUL byte means binary
  return true;
}

/** The file's kind, or null when its bytes do not match an allowed extension. */
export function detectFile(b: Buffer, fileName: string): FileKind | null {
  const ext = extensionOf(fileName);
  const mime = MIME[ext];
  if (!mime || b.length < 1) return null;
  const at = (i: number, s: string) => b.length >= i + s.length && b.subarray(i, i + s.length).toString('latin1') === s;
  if (ext === 'jpg' || ext === 'jpeg') return b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { mime, ext: 'jpg' } : null;
  if (ext === 'png') return b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? { mime, ext } : null;
  if (ext === 'webp') return b.length > 12 && at(0, 'RIFF') && at(8, 'WEBP') ? { mime, ext } : null;
  if (ext === 'gif') return at(0, 'GIF87a') || at(0, 'GIF89a') ? { mime, ext } : null;
  if (ext === 'pdf') return at(0, '%PDF-') ? { mime, ext } : null;
  if (OLE.has(ext)) return b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) ? { mime, ext } : null;
  if (ZIPPED.has(ext)) return at(0, 'PK\x03\x04') ? { mime, ext } : null;
  if (ext === 'mp4' || ext === 'mov') return at(4, 'ftyp') ? { mime, ext } : null;
  if (ext === 'mp3') return at(0, 'ID3') || (b.length > 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ? { mime, ext } : null;
  if (ext === 'wav') return at(0, 'RIFF') && at(8, 'WAVE') ? { mime, ext } : null;
  if (TEXT.has(ext)) return isText(b) ? { mime, ext } : null;
  return null;
}

/** A name that is safe to show and to put in a download header. */
export const cleanFileName = (raw: string, fallback: string): string =>
  raw.normalize('NFKC').replace(/[\\/]+/g, '_').replace(/[^\p{L}\p{N}.\- _()]+/gu, '_').replace(/^\.+/, '').trim().slice(0, 100) || fallback;

export const cleanFolder = (raw: string): string => raw.normalize('NFKC').replace(/[^\p{L}\p{N}\- _]+/gu, '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'General';
