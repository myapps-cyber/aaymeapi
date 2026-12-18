# Going live on Hostinger (API + website)

The API is an ordinary Node.js server (it does not need Vercel), so it runs well on a **Hostinger VPS** (Ubuntu). Shared "web hosting" plans
cannot run a long-lived Node server with MySQL access control, nginx and cron the way this needs: use a **VPS** (KVM 1 or 2 is enough to start).

Addresses used below: API `https://api.aayme.com`, website `https://aayme.com` (and `www`). Both DNS records point at the VPS IP.

## 1. Server basics (once)
```bash
apt update && apt install -y nginx mariadb-server git ufw certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt install -y nodejs
npm i -g pm2
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw enable
```

## 2. Database
```sql
CREATE DATABASE aayme CHARACTER SET utf8mb4;
CREATE USER 'aayme'@'localhost' IDENTIFIED BY '<long random password>';
GRANT ALL ON aayme.* TO 'aayme'@'localhost';
```
Keep MySQL listening on localhost only. Schedule a daily backup (`scripts/backup.sh`) and copy it off the server.

## 3. API
```bash
git clone https://github.com/myapps-cyber/aaymeapi.git /srv/aayme-api && cd /srv/aayme-api
npm ci && npm run build
cp .env.example .env     # then fill it in (below)
pm2 start "npm start" --name aayme-api && pm2 save && pm2 startup
```
`.env` for production:
```
NODE_ENV=production
PORT=4000
TRUST_PROXY=1                       # nginx sits in front
DB_HOST=127.0.0.1  DB_PORT=3306  DB_USER=aayme  DB_PASSWORD=...  DB_NAME=aayme
JWT_SECRET=<node -e "console.log(require('crypto').randomBytes(48).toString('hex'))">
CORS_ORIGIN=https://aayme.com,https://www.aayme.com
STORAGE=local                       # photos are kept on the server disk (UPLOAD_DIR), so back that folder up too
CRON_SECRET=<another long random value>
# SMTP_* and MSG91_* for the sign-in / reset codes
# Do NOT set TEST_OTP.
```
The server applies new database migrations by itself when it starts. Create the first admin with `npm run create-admin`.

Daily job (replaces Vercel cron): `crontab -e`
```
30 4 * * *  curl -fsS -H "Authorization: Bearer <CRON_SECRET>" http://127.0.0.1:4000/api/v1/cron/business-alerts >/dev/null
```

nginx for the API (`/etc/nginx/sites-available/api.aayme.com`), then `ln -s` it into `sites-enabled`:
```
server {
  server_name api.aayme.com;
  client_max_body_size 12m;                  # photo uploads
  location / { proxy_pass http://127.0.0.1:4000; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; }
}
```
`nginx -t && systemctl reload nginx && certbot --nginx -d api.aayme.com`

## 4. Website
It is a Next.js site and needs Node running (`next start`), because it redirects `/privacy` and `/account-deletion` to the API and sets security headers.
```bash
git clone https://github.com/myapps-cyber/aayme-website.git /srv/aayme-web && cd /srv/aayme-web
cat > .env.production <<'ENV'
NEXT_PUBLIC_API_URL=https://api.aayme.com
NEXT_PUBLIC_SITE_URL=https://aayme.com
NEXT_PUBLIC_COMPANY_NAME=AAYME
NEXT_PUBLIC_SUPPORT_EMAIL=...
NEXT_PUBLIC_SUPPORT_PHONE=...
# NEXT_PUBLIC_PLAY_URL=...   (after the app is published)
ENV
npm ci && npm run build        # NEXT_PUBLIC_* values are baked in at build time: rebuild after changing them
pm2 start "npm start" --name aayme-web && pm2 save
```
nginx for the site: same block with `server_name aayme.com www.aayme.com;` and `proxy_pass http://127.0.0.1:3200;`, then `certbot --nginx -d aayme.com -d www.aayme.com`.

## 5. After it is up
- Check `https://api.aayme.com/health` (or any public API route), then `https://aayme.com`.
- The Android app and the Play Console links already point at `https://api.aayme.com` (`/privacy`, `/account-deletion`).
- Updating later: `git pull && npm ci && npm run build && pm2 restart aayme-api` (website the same with `aayme-web`).
- Docker is also supported (`Dockerfile`, `docker-compose.yml`) if you prefer containers; mount `/app/uploads` as a volume.
