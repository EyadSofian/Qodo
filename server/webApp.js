import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const reports = /^(entry-asset|route-asset|render|session):(retry|stopped|failed|started)$/;

export function mountLoadReports(app, surface) {
  const hits = new Map();
  let windowEnds = 0;
  app.post('/api/client-load', express.text({ limit: '64b' }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.get('sec-fetch-site') === 'cross-site' || typeof req.body !== 'string' || !reports.test(req.body)) {
      return res.sendStatus(400);
    }
    const now = Date.now();
    if (now >= windowEnds) {
      hits.clear();
      windowEnds = now + 60_000;
    }
    const count = hits.get(req.ip) ?? 0;
    if (count >= 20 || (count === 0 && hits.size >= 10_000)) return res.sendStatus(429);
    hits.set(req.ip, count + 1);

    const [reason, outcome] = req.body.split(':');
    console.info('[client-load]', JSON.stringify({ surface, reason, outcome }));
    return res.status(204).end();
  });
}

export function serveWebApp(app, dist, missingBuildMessage) {
  if (!fs.existsSync(dist)) {
    app.get('*', (_req, res) => res.status(503).type('text/plain').send(missingBuildMessage));
    return;
  }

  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use('/assets', (_req, res) => res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('not_found'));
  app.use(express.static(dist, {
    index: false,
    setHeaders(res, filePath) {
      if (/\.html?$/i.test(filePath) || path.basename(filePath).endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-store');
      }
    },
  }));

  app.get('*', (_req, res) => {
    res.set('Cache-Control', 'no-store').sendFile(path.join(dist, 'index.html'));
  });
}
