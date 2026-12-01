import type { CarListing } from '@prisma/client';

export interface CarComparisonSummary {
  bestCheapest: (CarListing & { priceMajor: number; savingsVsAvgMajor: number }) | null;
  closePriceAlternatives: Array<CarListing & { priceMajor: number; priceDiffMajor: number }>;
}

/**
 * Builds the upper comparison panel:
 * 1) Best cheapest available match for the user's query.
 * 2) 3-4 OTHER distinct car models priced closest to that anchor price.
 */
export function buildUpperCarComparison(
  matches: CarListing[],
  allAvailable: CarListing[],
): CarComparisonSummary {
  const availableMatches = matches
    .filter((c) => c.status === 'AVAILABLE')
    .sort((a, b) => a.priceMinor - b.priceMinor);

  if (availableMatches.length === 0) {
    return { bestCheapest: null, closePriceAlternatives: [] };
  }

  const cheapest = availableMatches[0]!;
  const avgMinor =
    availableMatches.reduce((sum, c) => sum + c.priceMinor, 0) / availableMatches.length;

  const anchorMinor = cheapest.priceMinor;
  const maxBandMinor = Math.round(anchorMinor * 0.25);

  const otherModels = allAvailable
    .filter(
      (c) =>
        c.status === 'AVAILABLE' &&
        c.id !== cheapest.id &&
        c.model.toLowerCase() !== cheapest.model.toLowerCase(),
    )
    .map((c) => ({ car: c, absDiff: Math.abs(c.priceMinor - anchorMinor) }))
    .sort((a, b) => a.absDiff - b.absDiff || a.car.priceMinor - b.car.priceMinor);

  // Pick up to 4 distinct models; prefer those within ±25% of anchor price first.
  const withinBand = otherModels.filter((x) => x.absDiff <= maxBandMinor);
  const pool = withinBand.length >= 3 ? withinBand : otherModels;

  const seenModels = new Set<string>();
  const closePriceAlternatives: CarComparisonSummary['closePriceAlternatives'] = [];
  for (const item of pool) {
    const key = `${item.car.brand.toLowerCase()}:${item.car.model.toLowerCase()}`;
    if (seenModels.has(key)) continue;
    seenModels.add(key);
    closePriceAlternatives.push({
      ...item.car,
      priceMajor: Math.round(item.car.priceMinor / 100),
      priceDiffMajor: Math.round((item.car.priceMinor - anchorMinor) / 100),
    });
    if (closePriceAlternatives.length >= 4) break;
  }

  return {
    bestCheapest: {
      ...cheapest,
      priceMajor: Math.round(cheapest.priceMinor / 100),
      savingsVsAvgMajor: Math.max(0, Math.round((avgMinor - cheapest.priceMinor) / 100)),
    },
    closePriceAlternatives,
  };
}
