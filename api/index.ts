import type { Request, Response } from 'express';
import { createApiApp } from '../server/apiApp.ts';

const app = createApiApp();

export default function handler(req: Request, res: Response) {
  try {
    return app(req, res);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected serverless handler failure.';
    if (!res.headersSent) {
      res.status(500).json({
        ok: false,
        errorCode: 'SERVERLESS_HANDLER_ERROR',
        error: message,
      });
    }
  }
}
