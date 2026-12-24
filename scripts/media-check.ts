import { pool, q } from '../src/db/pool';
import { EXT, storage } from '../src/services/storage';

/*
 * Lists every picture the database knows about whose file is no longer in storage (after a move of UPLOAD_DIR, a wiped folder, a restore).
 * Run on the server:  npm run media-check        (read-only: it changes nothing)
 * What it finds shows as an empty picture in the app and on the website until the picture is uploaded again or the file is put back.
 */
(async () => {
  const sources: [string, string, string, string][] = [
    ['product photos (distributor)', 'product_images', 'file_key', 'mime'],
    ['product photos (shop)', 'store_product_images', 'file_key', 'mime'],
    ['shop photos', 'store_shop_photos', 'file_key', 'mime'],
    ['offer banners', 'store_offers', 'image_key', 'image_mime'],
    ['ad banners', 'ad_banners', 'image_key', 'image_mime'],
  ];
  let missing = 0; let total = 0;
  for (const [label, table, keyCol, mimeCol] of sources) {
    const rows = await q<any>(pool, `SELECT ${keyCol} k, ${mimeCol} m FROM ${table} WHERE ${keyCol} IS NOT NULL`);
    let gone = 0;
    for (const r of rows) { total++; const ext = EXT[r.m as keyof typeof EXT]; if (!ext || !(await storage.read(`${r.k}.${ext}`))) { gone++; missing++; } }
    console.log(`${label.padEnd(30)} ${String(rows.length).padStart(4)} records, ${gone} with no file`);
  }
  console.log(missing ? `\n${missing} of ${total} pictures have no file in storage: upload them again, or copy the old files into UPLOAD_DIR.` : `\nAll ${total} pictures are in storage.`);
  await pool.end();
  process.exit(missing ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
