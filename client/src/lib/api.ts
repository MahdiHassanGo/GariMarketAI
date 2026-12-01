export interface CarListingDTO {
  id: string;
  title: string;
  brand: string;
  model: string;
  year: number;
  priceMajor: number;
  location: string;
  sourceType: 'LOCAL_SEED' | 'BD_PORTAL' | 'FACEBOOK_POST_IMPORT';
  sourceName: string;
  sourceUrl: string | null;
  contactPhone: string;
  fuelType: string;
  transmission: string;
  mileageKm: number | null;
  description: string;
}

export interface SearchResponse {
  comparison: {
    bestCheapest: (CarListingDTO & { savingsVsAvgMajor: number }) | null;
    closePriceAlternatives: Array<CarListingDTO & { priceDiffMajor: number }>;
  };
  listings: CarListingDTO[];
  webListings: Array<{
    title: string;
    url: string;
    sourceName: string;
    snippet: string;
    detectedPriceMajor: number | null;
    detectedLocation: string | null;
    detectedPhone: string | null;
  }>;
}

export interface AskResponse {
  verified: {
    answerMarkdown: string;
    citations: Array<{ evidenceId: string; sourceType: 'CAR' | 'WEB'; title: string; url?: string; snippet: string }>;
    verifierFallbackUsed: boolean;
  };
  comparison: SearchResponse['comparison'];
  providerName: string;
  modelVersion: string;
}

let cachedCsrf: string | null = null;

async function getCsrfToken(): Promise<string> {
  if (cachedCsrf) return cachedCsrf;
  const res = await fetch('/api/v1/auth/csrf', { credentials: 'include' });
  const json = (await res.json()) as { data: { csrfToken: string } };
  cachedCsrf = json.data.csrfToken;
  return cachedCsrf;
}

export async function searchBdCars(params: {
  q: string;
  location: string;
  maxPriceLakh: string;
  includeWeb: boolean;
}): Promise<SearchResponse> {
  const sp = new URLSearchParams();
  if (params.q.trim()) sp.set('q', params.q.trim());
  if (params.location && params.location !== 'All') sp.set('location', params.location);
  if (params.maxPriceLakh.trim()) {
    const major = Math.round(Number(params.maxPriceLakh) * 100_000);
    if (Number.isFinite(major) && major > 0) sp.set('maxPriceMajor', String(major));
  }
  if (params.includeWeb) sp.set('includeWeb', 'true');
  else sp.set('includeWeb', 'false');

  const res = await fetch(`/api/v1/cars/search?${sp.toString()}`, { credentials: 'include' });
  if (!res.ok) throw new Error('Search request failed');
  const json = (await res.json()) as { data: SearchResponse };
  return json.data;
}

async function postWithCsrf<T>(path: string, body: unknown): Promise<T> {
  const send = async (token: string) =>
    fetch(path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify(body),
    });

  let res = await send(await getCsrfToken());
  if (res.status === 403) {
    cachedCsrf = null;
    res = await send(await getCsrfToken());
  }
  const json = (await res.json()) as { data?: T; error?: { message?: string } };
  if (!res.ok || !json.data) throw new Error(json.error?.message || `Request failed (${res.status})`);
  return json.data;
}

export const importFbPost = (body: { rawText: string; sellerOrPageName?: string }) =>
  postWithCsrf<CarListingDTO>('/api/v1/cars/import-post', body);

export const askCarAdvisor = (body: {
  question: string;
  history: Array<{ role: 'USER' | 'ASSISTANT'; content: string }>;
  includeWeb: boolean;
}) => postWithCsrf<AskResponse>('/api/v1/cars/ask', body);
