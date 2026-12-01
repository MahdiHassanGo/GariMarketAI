import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { resetEnvCacheForTest } from '../src/config/env';
import { BD_CARS_SEED } from '../src/data/bdCarsSeed';
import { MockEmbeddingsProvider } from '../src/lib/embeddings';
import { rebuildCarVectorIndex, searchCarVectorIndex } from '../src/lib/vectorDB';
import { runGariMarketGraph } from '../src/llm/graph';
import { isAllowedPublicHttpsUrl } from '../src/llm/tools';
import { inspectCarOutputGrounding, verifyAndGroundCarOutput } from '../src/llm/verification/verifier';
import { buildUpperCarComparison } from '../src/services/carComparison';
import { extractWebCarListings, parseBdPriceMinor, parsePastedFacebookPost } from '../src/services/postParser';

describe('GariMarket AI: BD Car Search, Comparison, Post Importer & Verifier', () => {
  let vecDir = '';

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://asif@localhost:5432/garimarket_learn?schema=public',
      SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
      CSRF_SECRET: 'test-csrf-secret-with-at-least-32-characters-xx',
      ADMIN_MFA_ENCRYPTION_KEY: 'test-mfa-encryption-key-with-at-least-32-chars',
      CORS_ORIGIN: 'http://localhost:3000',
      AI_MODE: 'mock',
      EMBEDDING_PROVIDER: 'mock',
    });
    resetEnvCacheForTest();
    vecDir = mkdtempSync(join(tmpdir(), 'gm-vec-'));
    await rebuildCarVectorIndex(BD_CARS_SEED, new MockEmbeddingsProvider(384), vecDir);
  });

  afterAll(() => {
    if (vecDir) rmSync(vecDir, { recursive: true, force: true });
  });

  it('parses Bangladesh Lakh/BDT prices, web snippets, and Facebook post text into structured listings', () => {
    expect(parseBdPriceMinor('Asking 18.5 lakh negotiable')).toBe(185_000_000);
    expect(parseBdPriceMinor('Price BDT 17,20,000 only')).toBe(172_000_000);
    expect(parseBdPriceMinor('From BDT 38,00000')).toBe(380_000_000);
    expect(parseBdPriceMinor('BDT 1,15,00,000')).toBe(1_150_000_000);

    const webParsed = extractWebCarListings({
      title: 'Toyota Harrier in Dhaka',
      url: 'https://bikroy.com/dhaka/cars/toyota-harrier',
      sourceName: 'bikroy.com',
      snippet: 'Toyota Harrier 2.0 2018 White · BDT 58,00,000 ; Toyota Harrier SV Premium 2014 White · BDT 41,50,000',
      fallbackLocation: 'Dhaka',
    });
    expect(webParsed).toHaveLength(2);
    expect(webParsed[0]!.brand).toBe('Toyota');
    expect(webParsed[0]!.model).toBe('Harrier');
    expect(webParsed[1]!.priceMinor).toBe(415_000_000);

    const imported = parsePastedFacebookPost({
      rawText: 'Toyota Axio 2016 Fresh\nLocation: Uttara\nPrice 16.9 lakh\nCall: +880 1711-998877',
      sellerOrPageName: 'BD Car Deal (FB Group)',
    });
    expect(imported.brand).toBe('Toyota');
    expect(imported.model).toBe('Axio');
    expect(imported.location).toBe('Uttara, Dhaka');
    expect(imported.priceMinor).toBe(169_000_000);
    expect(imported.contactPhone).toBe('01711-998877');
    expect(imported.sourceName).toBe('BD Car Deal (FB Group)');
  });

  it('builds upper comparison with cheapest match + 3-4 distinct close-price models', () => {
    const axioMatches = BD_CARS_SEED.filter((c) => c.model === 'Axio');
    const comp = buildUpperCarComparison(axioMatches, BD_CARS_SEED);

    expect(comp.bestCheapest?.model).toBe('Axio');
    expect(comp.bestCheapest?.priceMajor).toBe(1_720_000);
    expect(comp.closePriceAlternatives.length).toBeGreaterThanOrEqual(3);
    expect(comp.closePriceAlternatives.length).toBeLessThanOrEqual(4);
    expect(comp.closePriceAlternatives.every((a) => a.model !== 'Axio')).toBe(true);
  });

  it('allows only HTTPS Bangladesh car portal domains and blocks SSRF targets', () => {
    const bdDomains = ['bikroy.com', 'bhalogari.com', 'garibazar.com'];
    expect(isAllowedPublicHttpsUrl('https://bikroy.com/en/ads/bangladesh/cars', bdDomains)).toBe(true);
    expect(isAllowedPublicHttpsUrl('https://cars.com/us-listing', bdDomains)).toBe(false);
    expect(isAllowedPublicHttpsUrl('http://bikroy.com/en/ads', bdDomains)).toBe(false);
    expect(isAllowedPublicHttpsUrl('https://169.254.169.254/latest/meta-data/', bdDomains)).toBe(false);
  });

  it('searches LanceDB over eligible BD cars and blocks hallucinated prices/phones in verifier', async () => {
    const hits = await searchCarVectorIndex({
      queryText: 'hybrid sedan Uttara Dhaka',
      eligibleCarIds: BD_CARS_SEED.map((c) => c.id),
      embeddings: new MockEmbeddingsProvider(384),
      dbDir: vecDir,
    });
    expect(hits.length).toBeGreaterThan(0);

    const c1 = BD_CARS_SEED[0]!;
    const ev = [{
      evidenceId: 'C1', carId: c1.id, title: c1.title, brand: c1.brand, model: c1.model,
      year: c1.year, priceMajor: 1_850_000, location: c1.location, sourceName: c1.sourceName,
      sourceUrl: c1.sourceUrl, contactPhone: c1.contactPhone,
    }];

    const bad = inspectCarOutputGrounding({
      rawOutput: {
        answerMarkdown: '- [C1] Toyota Axio BDT 1,200,000 call 01700-000000 <script>alert(1)</script>',
        citedCarIds: [c1.id], citations: [{ evidenceId: 'C1' }], noMatch: false,
      },
      cars: ev, closeAlternatives: [], webResults: [],
    });
    expect(bad.issues.some((i) => i.includes('Price mismatch'))).toBe(true);
    expect(bad.issues.some((i) => i.includes('Phone mismatch'))).toBe(true);

    const safe = verifyAndGroundCarOutput({
      rawOutput: {
        answerMarkdown: '- [C1] BDT 9,999,999',
        citedCarIds: [], citations: [], noMatch: false,
      },
      cars: ev, closeAlternatives: [], webResults: [],
    });
    expect(safe.verifierFallbackUsed).toBe(true);
    expect(safe.answerMarkdown).toContain('1,850,000');
  });

  it('serves /cars/search, CSRF-protected /cars/import-post, and /cars/ask end-to-end', async () => {
    const app = createApp();
    const searchRes = await request(app).get('/api/v1/cars/search?q=Axio&location=Dhaka');
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.comparison.bestCheapest.model).toBe('Axio');
    expect(searchRes.body.data.comparison.closePriceAlternatives.length).toBeGreaterThanOrEqual(3);

    const csrfRes = await request(app).get('/api/v1/auth/csrf');
    const setCookie = csrfRes.headers['set-cookie'];
    const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    const cookie = (rawCookie ?? '').split(';')[0]!;
    const csrfToken = csrfRes.body.data.csrfToken as string;

    const badUrlImport = await request(app)
      .post('/api/v1/cars/import-post')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .send({
        rawText: 'Toyota Axio 2014 Dhanmondi Price 15.8 lakh Call 01722-334455',
        sourceUrl: 'javascript:alert(1)',
      });
    expect(badUrlImport.status).toBe(400);

    const importRes = await request(app)
      .post('/api/v1/cars/import-post')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .send({
        rawText: 'Toyota Axio 2014 Urgent Sale Dhanmondi Price 15.8 lakh Call 01722-334455',
        sellerOrPageName: 'Karim Motors (FB Page)',
      });
    expect(importRes.status).toBe(201);
    expect(importRes.body.data.priceMajor).toBe(1_580_000);

    const askRes = await request(app)
      .post('/api/v1/cars/ask')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrfToken)
      .send({ question: 'Cheapest Toyota Axio under 20 lakh in Dhaka' });
    expect(askRes.status).toBe(200);
    expect(askRes.body.data.comparison.bestCheapest.priceMajor).toBe(1_580_000);
    expect(askRes.body.data.verified.verifierFallbackUsed).toBe(false);

    const graphRun = await runGariMarketGraph({
      question: 'Toyota Axio under 20 lakh in Dhaka',
      embeddingsProvider: new MockEmbeddingsProvider(384),
      vectorDbDir: vecDir,
      carsOverride: BD_CARS_SEED,
    });
    expect(graphRun.comparison.bestCheapest?.priceMajor).toBe(1_720_000);

    const noHarrier = await runGariMarketGraph({
      question: 'Cheapest Toyota Harrier in Dhaka',
      embeddingsProvider: new MockEmbeddingsProvider(384),
      vectorDbDir: vecDir,
      carsOverride: BD_CARS_SEED,
    });
    expect(noHarrier.verified.noMatch).toBe(true);
    expect(noHarrier.verified.citedCarIds).toEqual([]);
  });
});
