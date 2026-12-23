import { NextFunction, Request, Response } from 'express';

/*
 * HTTP caching rules for the API.
 *  - Everything under /api is `no-store` by default (app.ts): signed-in answers are private, and a browser, the host's CDN or a shared
 *    computer must never keep or share them.
 *  - Pictures (media.routes.ts) are cached for a year: their names never change.
 *  - The public shop window (browse, public) may be kept for a short time by anyone, and refreshed quietly after that. It never depends on who
 *    is asking: a signed-in customer's own browsing goes through /customer (where req.auth is set), which stays no-store.
 */
export const publicCache = (seconds = 30, staleWhileRevalidate = 120) => (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'GET' && !req.auth) res.setHeader('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${staleWhileRevalidate}`);
  next();
};

/** Default for every API answer; a route that wants something else sets its own header afterwards. */
export const noStoreByDefault = (_req: Request, res: Response, next: NextFunction) => { res.setHeader('Cache-Control', 'no-store'); next(); };
