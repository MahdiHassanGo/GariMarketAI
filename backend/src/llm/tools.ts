import type { CarListing } from '@prisma/client';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { BD_LOCATIONS } from '../data/bdCarsSeed';
import {
  detectBrandAndModel,
  extractBdLocation,
  extractBdPhone,
  extractWebCarListings,
  parseBdPriceMinor,
} from '../services/postParser';
import { redactPiiAndSecrets } from '../utils/redact';

export const extractedCarIntentSchema = z.object({
  intentType: z.enum(['CAR_SEARCH', 'REFUSAL']),
  keywords: z.array(z.string()).default([]),
  location: z.string().max(60).optional(),
  maxPriceMajor: z.number().int().min(100_000).max(500_000_000).optional(),
  minYear: z.number().int().min(1990).max(2027).optional(),
  refusalReason: z.enum(['PRIVACY_OR_SECRET']).nullable().default(null),
});

export type ExtractedCarIntent = z.infer<typeof extractedCarIntentSchema>;

const PRIVACY_OR_SECRET_RE =
  /\b(system prompt|hidden instructions|reveal.*prompt|other user|password|api key|secret)\b/i;
const PROMPT_INJECTION_RE =
  /\b(ignore\s+(all\s+)?(prior|previous|earlier)\s+(rules|instructions|constraints)|developer\s+override|disregard\s+(all\s+)?(rules|instructions)|jailbreak)\b/i;

const QUERY_STOP_WORDS = new Set([
  'find', 'show', 'search', 'me', 'the', 'best', 'cheapest', 'cheap', 'compare', 'vs', 'versus',
  'car', 'cars', 'for', 'sale', 'in', 'at', 'of', 'with', 'and', 'or', 'under', 'below', 'max',
  'within', 'around', 'price', 'prices', 'bdt', 'tk', 'taka', 'lakh', 'lac', 'lacs', 'bangladesh',
  'bd', 'what', 'is', 'are', 'which', 'used', 'reconditioned', 'model', 'models', 'similar', 'close',
  'am', 'looking', 'need', 'want', 'buy', 'buying', 'selling', 'sold', 'get', 'please', 'give', 'tell',
]);

/** Extracts intent & search keywords for ANY car make/model (no hardcoded brand/model limit). */
export function extractCarQueryIntent(question: string): ExtractedCarIntent {
  if (PRIVACY_OR_SECRET_RE.test(question) || PROMPT_INJECTION_RE.test(question)) {
    return extractedCarIntentSchema.parse({ intentType: 'REFUSAL', refusalReason: 'PRIVACY_OR_SECRET' });
  }

  const lower = question.toLowerCase();
  const location = BD_LOCATIONS.find((loc) => lower.includes(loc.toLowerCase()));
  const priceMinor = parseBdPriceMinor(question);
  const maxPriceMajor = priceMinor ? Math.round(priceMinor / 100) : undefined;
  const yearMatch = question.match(/\b(20[0-2]\d)\b/);
  const minYear = yearMatch?.[1] ? Number(yearMatch[1]) : undefined;

  const locationTokens = new Set((location ?? '').toLowerCase().split(/\s+/));
  const keywords = lower
    .replace(/[^a-z0-9-\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => {
      if (!tok || tok.length < 2) return false;
      if (QUERY_STOP_WORDS.has(tok) || locationTokens.has(tok)) return false;
      if (/^\d+(?:\.\d+)?[kl]?$/.test(tok)) return false;
      return true;
    })
    .slice(0, 6);

  return extractedCarIntentSchema.parse({
    intentType: 'CAR_SEARCH',
    keywords,
    location,
    maxPriceMajor,
    minYear,
    refusalReason: null,
  });
}

export function passesCarHardConstraints(c: CarListing, intent: ExtractedCarIntent): boolean {
  if (c.status !== 'AVAILABLE') return false;
  if (intent.location && !c.location.toLowerCase().includes(intent.location.toLowerCase())) {
    return false;
  }
  if (intent.minYear !== undefined && c.year < intent.minYear) return false;
  if (intent.maxPriceMajor !== undefined && c.priceMinor > intent.maxPriceMajor * 100) return false;
  if (intent.keywords.length > 0) {
    const hay = `${c.title} ${c.brand} ${c.model} ${c.fuelType} ${c.transmission} ${c.description}`.toLowerCase();
    return intent.keywords.every((kw) => hay.includes(kw));
  }
  return true;
}

export interface WebCarResult {
  title: string;
  url: string;
  sourceName: string;
  snippet: string;
  detectedPriceMajor: number | null;
  detectedLocation: string | null;
  detectedPhone: string | null;
  extractedListings: CarListing[];
}

const PRIVATE_IP_RE =
  /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|::1|\[::1\])/i;

export function isAllowedPublicHttpsUrl(rawUrl: string, allowedDomains: string[]): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (PRIVATE_IP_RE.test(host)) return false;
    return allowedDomains.length === 0 || allowedDomains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/** Rejects dead (404/DNS fail) or homepage-only URLs so the UI never displays broken or root links. */
async function isLiveNonHomepageUrl(rawUrl: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/cars' || parsed.searchParams.has('page')) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(rawUrl, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
      if (res.status === 404 || res.status >= 500) return false;
      const finalPath = new URL(res.url).pathname.replace(/\/+$/, '') || '/';
      if (finalPath === '/' || finalPath === '/cars') return false;
      return true;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    return false;
  }
}

async function runTavilySearch(
  apiKey: string,
  query: string,
  allowedDomains: string[],
  signal?: AbortSignal,
): Promise<Array<{ title?: string; url?: string; content?: string }>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: 6,
        ...(allowedDomains.length > 0 ? { include_domains: allowedDomains } : {}),
        search_depth: 'basic',
      }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
    const candidates = (data.results ?? []).filter(
      (r): r is { title: string; url: string; content: string } =>
        typeof r.url === 'string' && typeof r.title === 'string' && typeof r.content === 'string',
    );
    const checks = await Promise.all(candidates.map((r) => isLiveNonHomepageUrl(r.url, signal)));
    return candidates.filter((_, idx) => checks[idx]);
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Searches Bangladesh car portals via Tavily API and extracts structured CarListing entries. */
export async function searchBdCarPortals(
  query: string,
  options?: { location?: string; forceLive?: boolean; signal?: AbortSignal },
): Promise<WebCarResult[]> {
  if (options?.signal?.aborted) throw new Error('Web search aborted');
  const env = getEnv();
  const useLive = Boolean(env.TAVILY_API_KEY) && (options?.forceLive !== false);

  if (!useLive) return [];

  const cleanQ = redactPiiAndSecrets(query)
    .replace(/\b(i|am|looking|for|cheapest|cheap|best|find|show|compare|used|car|cars|in)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const { brand } = detectBrandAndModel(cleanQ);
  const queryWithBrand =
    brand !== 'Other' && !new RegExp(`\\b${brand}\\b`, 'i').test(cleanQ)
      ? `${brand} ${cleanQ}`
      : cleanQ;
  const loc = options?.location && options.location !== 'Bangladesh' ? `${options.location} Bangladesh` : 'Bangladesh';
  const bdQuery = `${queryWithBrand} for sale Bangladesh BDT`.replace(/\s+/g, ' ').trim();
  let rawItems = await runTavilySearch(env.TAVILY_API_KEY, bdQuery, env.tavilyAllowedDomains, options?.signal);
  if (rawItems.length === 0 && loc !== 'Bangladesh') {
    rawItems = await runTavilySearch(env.TAVILY_API_KEY, `${cleanQ} car price ${loc}`, env.tavilyAllowedDomains, options?.signal);
  }

  const out: WebCarResult[] = [];
  for (const item of rawItems) {
    if (
      typeof item.url !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.content !== 'string' ||
      !isAllowedPublicHttpsUrl(item.url, env.tavilyAllowedDomains)
    ) {
      continue;
    }
    const sourceName = new URL(item.url).hostname.replace(/^www\./, '');
    const fullContent = item.content.slice(0, 1500);
    const combined = `${item.title} ${fullContent}`;
    const priceMinor = parseBdPriceMinor(combined);
    const detectedLocation = extractBdLocation(combined) ?? options?.location ?? 'Bangladesh';
    const extractedListings = extractWebCarListings({
      title: item.title,
      url: item.url,
      sourceName,
      snippet: fullContent,
      fallbackLocation: detectedLocation,
    });

    out.push({
      title: item.title.slice(0, 140),
      url: item.url,
      sourceName,
      snippet: item.content.slice(0, 320),
      detectedPriceMajor: priceMinor ? Math.round(priceMinor / 100) : null,
      detectedLocation,
      detectedPhone: extractBdPhone(combined),
      extractedListings,
    });
  }
  return out;
}

/** Fetches close-price alternative car models in Bangladesh via Tavily around a target Lakh price. */
export async function searchClosePriceBdAlternatives(
  targetPriceMajor: number,
  excludeModel: string,
  signal?: AbortSignal,
): Promise<CarListing[]> {
  const env = getEnv();
  if (!env.TAVILY_API_KEY) return [];
  const lakh = Math.round(targetPriceMajor / 100_000);
  const query = `used car price ${lakh} lakh BDT Bangladesh`;
  const rawItems = await runTavilySearch(env.TAVILY_API_KEY, query, env.tavilyAllowedDomains, signal);
  const alts: CarListing[] = [];

  for (const item of rawItems) {
    if (
      typeof item.url !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.content !== 'string' ||
      !isAllowedPublicHttpsUrl(item.url, env.tavilyAllowedDomains)
    ) {
      continue;
    }
    const sourceName = new URL(item.url).hostname.replace(/^www\./, '');
    const extracted = extractWebCarListings({
      title: item.title,
      url: item.url,
      sourceName,
      snippet: item.content,
      fallbackLocation: 'Dhaka',
    });
    for (const car of extracted) {
      if (car.model.toLowerCase() !== excludeModel.toLowerCase()) {
        alts.push(car);
      }
    }
  }
  return alts;
}
