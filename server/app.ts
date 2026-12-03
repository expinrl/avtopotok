import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { config } from './config';
import { apiRouter } from './routes/api';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '25mb' }));

  // Необязательная защита паролем (APP_PASSWORD): без него приложение доступно всем.
  if (config.appPassword) {
    const expected = `Basic ${Buffer.from(`:${config.appPassword}`).toString('base64')}`;
    app.use((req, res, next) => {
      if (req.headers.authorization === expected) return next();
      res.setHeader('WWW-Authenticate', 'Basic realm="AvtoPotok", charset="UTF-8"');
      res.status(401).type('text/plain').send('Требуется пароль');
    });
  }

  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Маршрут API не найден' });
  });

  // Собранный фронтенд (SPA).
  if (fs.existsSync(path.join(config.distDir, 'index.html'))) {
    app.use(express.static(config.distDir, { index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(config.distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .status(200)
        .type('text/plain')
        .send('API работает. Фронтенд не собран: выполните `npm run build` или запустите `npm run dev`.');
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Необработанная ошибка:', err);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  return app;
}
