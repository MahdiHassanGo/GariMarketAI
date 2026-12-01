import type { CarListing } from '@prisma/client';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { runGariMarketGraph } from '../llm/graph';
import {
  extractCarQueryIntent,
  passesCarHardConstraints,
  searchBdCarPortals,
  searchClosePriceBdAlternatives,
} from '../llm/tools';
import { csrfProtection } from '../middleware/csrf';
import { validateBody } from '../middleware/validate';
import { addImportedCar, listAvailableCars } from '../services/carCatalog';
import { buildUpperCarComparison } from '../services/carComparison';
import { parsePastedFacebookPost } from '../services/postParser';

const importPostSchema = z
  .object({
    rawText: z.string().trim().min(10).max(2000),
    sellerOrPageName: z.string().trim().max(80).optional(),
    sourceUrl: z
      .string()
      .url()
      .max(300)
      .refine((u) => /^https?:\/\//i.test(u), 'sourceUrl must use http:// or https://')
      .optional(),
  })
  .strict();

const askSchema = z
  .object({
    question: z.string().trim().min(2).max(500),
    history: z
      .array(z.object({ role: z.enum(['USER', 'ASSISTANT']), content: z.string().max(1500) }))
      .max(12)
      .optional()
      .default([]),
    includeWeb: z.boolean().optional(),
  })
  .strict();

export function createCarsRouter(): Router {
  const router = Router();
  const isTest = process.env.NODE_ENV === 'test';
  const searchLimiter = rateLimit({ windowMs: 60 * 1000, limit: isTest ? 500 : 60, legacyHeaders: false });

  router.get('/search', searchLimiter, async (req, res, next) => {
    try {
      const env = getEnv();
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const location = typeof req.query.location === 'string' ? req.query.location.trim() : '';
      const maxPriceMajor =
        typeof req.query.maxPriceMajor === 'string' && req.query.maxPriceMajor !== ''
          ? Number(req.query.maxPriceMajor)
          : undefined;
      const includeWeb =
        req.query.includeWeb === 'false'
          ? false
          : req.query.includeWeb === 'true' || (Boolean(env.TAVILY_API_KEY) && q.length > 0);

      const intent = extractCarQueryIntent(
        `${q} ${location && location !== 'All' ? location : ''} ${maxPriceMajor ? `under ${maxPriceMajor} bdt` : ''}`,
      );
      const localAll = listAvailableCars();
      const localMatches = localAll.filter((c) => passesCarHardConstraints(c, intent));

      const webListings = includeWeb
        ? await searchBdCarPortals(q || 'used car price', {
            location: location && location !== 'All' ? location : 'Bangladesh',
          })
        : [];

      const webCars = webListings
        .flatMap((w) => w.extractedListings)
        .filter((c) => passesCarHardConstraints(c, intent));

      const allMatches = [...localMatches, ...webCars].sort((a, b) => a.priceMinor - b.priceMinor);
      let webAlts: CarListing[] = [];
      if (includeWeb && allMatches[0]) {
        webAlts = await searchClosePriceBdAlternatives(
          Math.round(allMatches[0].priceMinor / 100),
          allMatches[0].model,
        );
      }

      const comparison = buildUpperCarComparison(allMatches, [...localAll, ...webCars, ...webAlts]);

      res.json({
        data: {
          comparison,
          listings: allMatches.map((c) => ({ ...c, priceMajor: Math.round(c.priceMinor / 100) })),
          webListings,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/import-post', searchLimiter, csrfProtection, validateBody(importPostSchema), (req, res, next) => {
    try {
      const parsed = parsePastedFacebookPost(req.body);
      const saved = addImportedCar(parsed);
      res.status(201).json({ data: { ...saved, priceMajor: Math.round(saved.priceMinor / 100) } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/ask', searchLimiter, csrfProtection, validateBody(askSchema), async (req, res, next) => {
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });
    try {
      const env = getEnv();
      const includeWeb = req.body.includeWeb ?? Boolean(env.TAVILY_API_KEY);
      const result = await runGariMarketGraph({
        question: req.body.question,
        history: req.body.history,
        includeWeb,
        signal: abortController.signal,
      });
      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
