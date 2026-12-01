import type { CarListing } from '@prisma/client';
import { BD_LOCATIONS } from '../data/bdCarsSeed';
import { badRequest } from '../utils/errors';

const KNOWN_BRANDS = [
  'Toyota', 'Honda', 'Nissan', 'Mitsubishi', 'Suzuki',
  'Mazda', 'Hyundai', 'Kia', 'BMW', 'Mercedes', 'Audi', 'MG', 'Haval', 'Changan', 'Proton', 'Tata', 'Mahindra',
] as const;

const DHAKA_AREAS = new Set([
  'Uttara', 'Dhanmondi', 'Mirpur', 'Gulshan', 'Banani', 'Mohammadpur', 'Badda', 'Bashundhara',
]);

/** Parses Bangladesh price strings ("18.5 lakh", "1.15 crore", "1,15,00,000", "38,00000") into integer paisa. */
export function parseBdPriceMinor(text: string): number | null {
  const croreMatch = text.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:crore|cr)\b/i);
  if (croreMatch?.[1]) {
    const major = Math.round(Number(croreMatch[1]) * 10_000_000);
    return Number.isFinite(major) && major >= 100_000 ? major * 100 : null;
  }

  const lakhMatch = text.match(/\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:lakh|lac|lacs|l)\b/i);
  if (lakhMatch?.[1]) {
    const major = Math.round(Number(lakhMatch[1]) * 100_000);
    return Number.isFinite(major) && major > 50_000 ? major * 100 : null;
  }

  const numMatch =
    text.match(/(?:bdt|tk\.?|taka|price[:\s]*)\s*([\d,]{6,12})/i) ??
    text.match(/\b((?:\d{1,2},){2,3}\d{3}|\d{1,2},\d{5}|\d{7,9})\b/);
  if (numMatch?.[1]) {
    const major = Number(numMatch[1].replace(/,/g, ''));
    return Number.isFinite(major) && major >= 100_000 ? major * 100 : null;
  }
  return null;
}

export function extractBdPhone(text: string): string | null {
  const m = text.match(/(?:\+?88)?\s*(0\s*1[3-9]\d{2}[\s-]?\d{6})\b/);
  if (!m?.[1]) return null;
  const digits = m[1].replace(/\D/g, '');
  return digits.length === 11 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : null;
}

export function extractBdLocation(text: string): string | null {
  const lower = text.toLowerCase();
  const match = BD_LOCATIONS.find((loc) => lower.includes(loc.toLowerCase()));
  if (!match) return null;
  return DHAKA_AREAS.has(match) ? `${match}, Dhaka` : match;
}

const MODEL_TO_BRAND: Record<string, string> = {
  ae100: 'Toyota', ae101: 'Toyota', ae110: 'Toyota', corolla: 'Toyota', axio: 'Toyota',
  allion: 'Toyota', premio: 'Toyota', harrier: 'Toyota', crown: 'Toyota', aqua: 'Toyota',
  noah: 'Toyota', voxy: 'Toyota', fielder: 'Toyota', camry: 'Toyota', prado: 'Toyota',
  grace: 'Honda', vezel: 'Honda', civic: 'Honda', city: 'Honda',
  sylphy: 'Nissan', 'x-trail': 'Nissan', tucson: 'Hyundai', swift: 'Suzuki', lancer: 'Mitsubishi',
};

export function detectBrandAndModel(text: string): { brand: string; model: string } {
  const brand = KNOWN_BRANDS.find((b) => new RegExp(`\\b${b}\\b`, 'i').test(text));
  if (brand) {
    const m = text.match(new RegExp(`\\b${brand}\\s+(?:Corolla\\s+)?([A-Za-z][A-Za-z0-9-]*)`, 'i'));
    return { brand, model: m?.[1]?.trim() || 'Car' };
  }
  const lower = text.toLowerCase();
  for (const [mKey, mBrand] of Object.entries(MODEL_TO_BRAND)) {
    if (new RegExp(`\\b${mKey}\\b`, 'i').test(lower)) {
      return { brand: mBrand, model: mKey.toUpperCase() === mKey ? mKey : mKey[0]!.toUpperCase() + mKey.slice(1) };
    }
  }
  const firstWords = text.trim().split(/\s+/).slice(0, 2).join(' ');
  return { brand: 'Other', model: firstWords || 'Car' };
}

export function parsePastedFacebookPost(input: {
  rawText: string;
  sellerOrPageName?: string;
  sourceUrl?: string;
}): CarListing {
  const text = input.rawText.trim();
  const priceMinor = parseBdPriceMinor(text);
  if (!priceMinor) {
    throw badRequest('Could not detect a valid Bangladesh price (e.g., "18.5 lakh" or "BDT 18,50,000")');
  }

  const contactPhone = extractBdPhone(text);
  if (!contactPhone) {
    throw badRequest('Could not detect a valid Bangladesh mobile number (e.g., 017XXXXXXXX)');
  }

  const location = extractBdLocation(text) ?? 'Dhaka';
  const yearMatch = text.match(/\b(20[0-2]\d|199\d)\b/);
  const year = yearMatch?.[1] ? Number(yearMatch[1]) : 2016;
  const { brand, model } = detectBrandAndModel(text);
  const title = text.split('\n')[0]?.slice(0, 72) || `${brand} ${model} ${year}`;
  const now = new Date();
  const id = crypto.randomUUID();

  return {
    id,
    slug: `fb-${brand.toLowerCase()}-${year}-${id.slice(0, 8)}`,
    title,
    brand,
    model,
    year,
    priceMinor,
    location,
    sourceType: 'FACEBOOK_POST_IMPORT',
    sourceName: input.sellerOrPageName?.trim() || 'Facebook Post (User Imported)',
    sourceUrl: input.sourceUrl?.trim() || null,
    contactPhone,
    fuelType: /\bhybrid\b/i.test(text) ? 'Hybrid' : 'Octane',
    transmission: /\bmanual\b/i.test(text) ? 'Manual' : 'Automatic',
    mileageKm: null,
    status: 'AVAILABLE',
    description: text.slice(0, 500),
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/** Splits real BD portal snippets (e.g. Bikroy/Bhalogari list lines) into CarListing records. */
export function extractWebCarListings(item: {
  title: string;
  url: string;
  sourceName: string;
  snippet: string;
  fallbackLocation?: string;
}): CarListing[] {
  const segments = item.snippet
    .replace(/(BDT\s*[\d,]{5,12})/gi, '$1\n')
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  const candidates = segments.length > 0 ? segments : [`${item.title} ${item.snippet}`];
  const results: CarListing[] = [];
  const seenTitles = new Set<string>();
  const now = new Date();

  for (const seg of candidates) {
    const priceMinor = parseBdPriceMinor(seg);
    if (!priceMinor) continue;

    const cleanTitle = seg
      .replace(/(?:BDT|Tk\.?|Taka)\s*[\d,]+/gi, '')
      .replace(/\b\d+(?:\.\d+)?\s*(?:lakh|lac|lacs|crore|cr)\b/gi, '')
      .replace(/[✓✔•·|]+/g, ' ')
      .replace(/\b(?:from|compare prices|find your perfect ride!?|all makes & models)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 72);

    const title = cleanTitle.length >= 6 ? cleanTitle : item.title.slice(0, 72);
    const dedupKey = `${title.toLowerCase()}:${priceMinor}`;
    if (seenTitles.has(dedupKey)) continue;
    seenTitles.add(dedupKey);

    const { brand, model } = detectBrandAndModel(`${title} ${item.title}`);
    if (brand === 'Other') continue;
    const yearMatch = seg.match(/\b(20[0-2]\d|199\d)\b/) ?? item.title.match(/\b(20[0-2]\d|199\d)\b/);
    const year = yearMatch?.[1] ? Number(yearMatch[1]) : 2018;
    const id = crypto.randomUUID();

    results.push({
      id,
      slug: `web-${item.sourceName}-${id.slice(0, 8)}`,
      title,
      brand,
      model,
      year,
      priceMinor,
      location: extractBdLocation(`${seg} ${item.title}`) ?? item.fallbackLocation ?? 'Bangladesh',
      sourceType: 'BD_PORTAL',
      sourceName: item.sourceName,
      sourceUrl: item.url,
      contactPhone: extractBdPhone(seg) ?? extractBdPhone(item.snippet) ?? 'See listing link',
      fuelType: /\bhybrid\b/i.test(seg) ? 'Hybrid' : 'Octane',
      transmission: /\bmanual\b/i.test(seg) ? 'Manual' : 'Automatic',
      mileageKm: null,
      status: 'AVAILABLE',
      description: seg.slice(0, 260),
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    if (results.length >= 4) break;
  }

  return results;
}
