'use client';

import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Car, ExternalLink, MapPin, Phone, Plus, RotateCcw, Search, Send, Sparkles, Store } from 'lucide-react';
import {
  askCarAdvisor,
  importFbPost,
  searchBdCars,
  type AskResponse,
  type CarListingDTO,
  type SearchResponse,
} from '@/lib/api';

const BD_LOCATIONS = [
  'All', 'Dhaka', 'Uttara', 'Dhanmondi', 'Mirpur', 'Gulshan', 'Banani', 'Chattogram', 'Sylhet',
];

const SAMPLE_PROMPTS = [
  'Cheapest Toyota Harrier in Dhaka',
  'Compare Honda Vezel vs Toyota C-HR under 30 lakh',
  'Cheapest Toyota Axio under 20 lakh in Dhaka',
];

interface ChatTurn {
  role: 'USER' | 'ASSISTANT';
  content: string;
  citations?: AskResponse['verified']['citations'];
  providerLabel?: string;
}

function formatBdt(major: number) {
  return { bdt: `BDT ${major.toLocaleString('en-US')}`, lakh: `${(major / 100_000).toFixed(2)} Lakh` };
}

function sourceBadgeLabel(c: CarListingDTO): string {
  return c.sourceType === 'FACEBOOK_POST_IMPORT' ? `FB: ${c.sourceName}` : c.sourceName;
}

export default function GariMarketPage() {
  const [q, setQ] = useState('Axio');
  const [location, setLocation] = useState('All');
  const [maxPriceLakh, setMaxPriceLakh] = useState('');
  const [includeWeb, setIncludeWeb] = useState(true);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [comparisonOverride, setComparisonOverride] = useState<SearchResponse['comparison'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showImport, setShowImport] = useState(false);
  const [fbText, setFbText] = useState('');
  const [fbSeller, setFbSeller] = useState('');
  const [importMsg, setImportMsg] = useState<string | null>(null);

  const [aiQuestion, setAiQuestion] = useState('');
  const [chatHistory, setChatHistory] = useState<ChatTurn[]>([]);
  const [aiLoading, setAiLoading] = useState(false);

  async function runSearch(overrides?: { q?: string; location?: string }) {
    setLoading(true);
    setError(null);
    setComparisonOverride(null);
    try {
      const res = await searchBdCars({
        q: overrides?.q ?? q,
        location: overrides?.location ?? location,
        maxPriceLakh,
        includeWeb,
      });
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load listings');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleImportPost(e: React.FormEvent) {
    e.preventDefault();
    setImportMsg(null);
    try {
      const created = await importFbPost({ rawText: fbText, sellerOrPageName: fbSeller || undefined });
      setImportMsg(`Added ${created.title} (${formatBdt(created.priceMajor).lakh}) from ${created.sourceName}`);
      setFbText('');
      setFbSeller('');
      await runSearch();
    } catch (err) {
      setImportMsg(err instanceof Error ? err.message : 'Could not parse Facebook post');
    }
  }

  async function sendChatPrompt(text: string) {
    const trimmed = text.trim();
    if (!trimmed || aiLoading) return;
    const priorHistory = chatHistory.map((m) => ({ role: m.role, content: m.content }));
    setChatHistory((prev) => [...prev, { role: 'USER', content: trimmed }]);
    setAiQuestion('');
    setAiLoading(true);
    setError(null);
    try {
      const res = await askCarAdvisor({ question: trimmed, history: priorHistory, includeWeb });
      setChatHistory((prev) => [
        ...prev,
        {
          role: 'ASSISTANT',
          content: res.verified.answerMarkdown,
          citations: res.verified.citations,
          providerLabel: `${res.providerName} · ${res.modelVersion}`,
        },
      ]);
      if (res.comparison.bestCheapest) setComparisonOverride(res.comparison);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI request failed');
    } finally {
      setAiLoading(false);
    }
  }

  const activeComparison = comparisonOverride ?? data?.comparison;
  const best = activeComparison?.bestCheapest ?? null;
  const alts = activeComparison?.closePriceAlternatives ?? [];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-[rgb(142,168,195)]/50 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[rgb(244,115,33)] text-slate-950 shadow-xs">
            <Car className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">GariMarket AI</h1>
            <p className="text-xs text-slate-700">Any Car in Bangladesh · Live Portal Search & Verified Price Comparison</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowImport((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[rgb(142,168,195)] bg-[rgb(255,238,179)]/70 px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-[rgb(255,238,179)]"
        >
          <Plus className="h-4 w-4" />
          Paste FB Post
        </button>
      </header>

      {/* Search Controls */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        className="mb-6 grid grid-cols-1 gap-3 rounded-xl border border-[rgb(142,168,195)]/60 bg-white p-4 shadow-xs sm:grid-cols-12"
      >
        <div className="sm:col-span-5">
          <label className="mb-1 block text-xs font-medium text-slate-700">Any Car Brand / Model</label>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="e.g. Toyota Harrier, Suzuki Swift, Honda Vezel"
            className="w-full rounded-lg border border-[rgb(142,168,195)] px-3 py-2 text-sm focus:border-[rgb(244,115,33)] focus:outline-none"
          />
        </div>
        <div className="sm:col-span-3">
          <label className="mb-1 block text-xs font-medium text-slate-700">Bangladesh Location</label>
          <select
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="w-full rounded-lg border border-[rgb(142,168,195)] bg-white px-3 py-2 text-sm focus:border-[rgb(244,115,33)] focus:outline-none"
          >
            {BD_LOCATIONS.map((loc) => (
              <option key={loc} value={loc}>
                {loc === 'All' ? 'All Bangladesh' : loc}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium text-slate-700">Max Lakh (BDT)</label>
          <input
            type="number"
            step="0.5"
            min="1"
            value={maxPriceLakh}
            onChange={(e) => setMaxPriceLakh(e.target.value)}
            placeholder="e.g. 45"
            className="w-full rounded-lg border border-[rgb(142,168,195)] px-3 py-2 text-sm tabular-nums focus:border-[rgb(244,115,33)] focus:outline-none"
          />
        </div>
        <div className="flex items-end sm:col-span-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[rgb(244,115,33)] px-4 py-2 text-sm font-bold text-slate-950 hover:brightness-95 disabled:opacity-60"
          >
            <Search className="h-4 w-4" />
            {loading ? 'Searching...' : 'Search'}
          </button>
        </div>
        <div className="flex items-center justify-between pt-1 sm:col-span-12">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={includeWeb}
              onChange={(e) => setIncludeWeb(e.target.checked)}
              className="rounded border-[rgb(142,168,195)] accent-[rgb(244,115,33)]"
            />
            Search live Bangladesh portals (bikroy, bhalogari, garirbazar, cars45, carupdatebd via Tavily)
          </label>
          <button
            type="button"
            onClick={() => {
              setQ('');
              setLocation('All');
              setMaxPriceLakh('');
              void runSearch({ q: '', location: 'All' });
            }}
            className="text-xs font-semibold text-slate-700 hover:text-[rgb(244,115,33)]"
          >
            Show all BD cars
          </button>
        </div>
      </form>

      {/* Paste Facebook Post Drawer */}
      {showImport && (
        <form onSubmit={handleImportPost} className="mb-6 rounded-xl border border-[rgb(142,168,195)] bg-[rgb(255,238,179)]/35 p-4 shadow-xs">
          <h2 className="text-sm font-semibold text-slate-900">Import Facebook Marketplace / Group Post</h2>
          <p className="mb-3 text-xs text-slate-700">
            Facebook blocks automated login-walled scraping. Paste the post text here to extract price, BD location, seller/page name, and phone number.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              value={fbSeller}
              onChange={(e) => setFbSeller(e.target.value)}
              placeholder="Seller or FB Page Name (e.g. Dhaka Auto Deals)"
              className="rounded-lg border border-[rgb(142,168,195)] bg-white px-3 py-2 text-sm sm:col-span-1"
            />
            <textarea
              required
              rows={2}
              value={fbText}
              onChange={(e) => setFbText(e.target.value)}
              placeholder="Paste post text: e.g. Toyota Harrier 2018 Uttara Price 54 lakh Call 01711-223344"
              className="rounded-lg border border-[rgb(142,168,195)] bg-white px-3 py-2 text-sm sm:col-span-2"
            />
          </div>
          <div className="mt-3 flex items-center justify-between">
            <span className="text-xs text-slate-800">{importMsg ?? ''}</span>
            <button type="submit" className="rounded-lg bg-[rgb(244,115,33)] px-4 py-1.5 text-xs font-bold text-slate-950 hover:brightness-95">
              Extract & Add to Comparison
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>
      )}

      {/* UPPER COMPARISON PANEL */}
      {best && (
        <section className="mb-6 rounded-xl border border-[rgb(142,168,195)]/60 bg-white p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-900">
              Upper Price Comparison · Best Cheapest vs. 3–4 Close-Price Models
            </h2>
            <span className="text-xs text-slate-600">Canonical integer BDT</span>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="rounded-xl border-2 border-[rgb(244,115,33)] bg-[rgb(255,238,179)]/45 p-4 lg:col-span-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="rounded-full bg-[rgb(244,115,33)] px-2.5 py-0.5 text-xs font-bold text-slate-950">
                  Best Cheapest Match
                </span>
                {best.savingsVsAvgMajor > 0 && (
                  <span className="text-xs font-bold text-slate-900 tabular-nums">
                    Save {formatBdt(best.savingsVsAvgMajor).lakh} vs avg
                  </span>
                )}
              </div>
              <h3 className="text-base font-bold text-slate-900">{best.title}</h3>
              <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">{formatBdt(best.priceMajor).bdt}</p>
              <p className="text-xs font-medium text-slate-700 tabular-nums">
                ({formatBdt(best.priceMajor).lakh}) · {best.year} · {best.fuelType}
              </p>

              <dl className="mt-3 space-y-1.5 border-t border-[rgb(244,115,33)]/30 pt-3 text-xs text-slate-800">
                <div className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-600" />
                  <span>{best.location}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Store className="h-3.5 w-3.5 text-slate-600" />
                  <span className="font-semibold">{sourceBadgeLabel(best)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 text-slate-600" />
                    <span className="font-semibold text-slate-950">{best.contactPhone}</span>
                  </span>
                  {best.sourceUrl && (
                    <a href={best.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-slate-950 underline decoration-[rgb(244,115,33)] hover:text-[rgb(244,115,33)]">
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              </dl>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-8">
              {alts.map((alt) => {
                const { bdt, lakh } = formatBdt(alt.priceMajor);
                const diffLakh = (alt.priceDiffMajor / 100_000).toFixed(2);
                const diffLabel = alt.priceDiffMajor >= 0 ? `+${diffLakh}L` : `${diffLakh}L`;
                return (
                  <div key={alt.id} className="flex flex-col justify-between rounded-xl border border-[rgb(180,215,205)] bg-[rgb(180,215,205)]/25 p-3.5">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded bg-[rgb(180,215,205)] px-2 py-0.5 text-[11px] font-bold text-slate-900">
                          {alt.brand} {alt.model}
                        </span>
                        <span className="text-xs font-bold text-slate-700 tabular-nums">{diffLabel}</span>
                      </div>
                      <h4 className="mt-1.5 text-sm font-semibold text-slate-900">{alt.title}</h4>
                      <p className="mt-0.5 text-base font-bold text-slate-950 tabular-nums">
                        {bdt} <span className="text-xs font-normal text-slate-700">({lakh})</span>
                      </p>
                    </div>
                    <div className="mt-2.5 space-y-1 border-t border-[rgb(180,215,205)] pt-2 text-xs text-slate-700">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{alt.location}</span>
                        <span className="font-semibold text-slate-900">{sourceBadgeLabel(alt)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                          <Phone className="h-3 w-3" />{alt.contactPhone}
                        </span>
                        {alt.sourceUrl && (
                          <a href={alt.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:text-[rgb(244,115,33)]">
                            Listing <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Conversational AI Advisor */}
      <section className="mb-6 rounded-xl border border-[rgb(142,168,195)]/60 bg-white p-4 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[rgb(244,115,33)]" />
            <h2 className="text-sm font-bold text-slate-900">AI Car Market Advisor (Live Web + Verified Grounding)</h2>
          </div>
          {chatHistory.length > 0 && (
            <button
              type="button"
              onClick={() => setChatHistory([])}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-950"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear chat
            </button>
          )}
        </div>

        {chatHistory.length === 0 ? (
          <div className="mb-3 flex flex-wrap gap-2">
            {SAMPLE_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => void sendChatPrompt(p)}
                className="rounded-full border border-[rgb(142,168,195)] bg-[rgb(255,238,179)]/45 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-[rgb(255,238,179)]"
              >
                {p}
              </button>
            ))}
          </div>
        ) : (
          <div className="mb-4 max-h-96 space-y-3 overflow-y-auto rounded-lg border border-[rgb(142,168,195)]/50 bg-[rgb(180,215,205)]/15 p-3">
            {chatHistory.map((turn, idx) => (
              <div key={idx} className={turn.role === 'USER' ? 'flex justify-end' : 'flex justify-start'}>
                <div
                  className={
                    turn.role === 'USER'
                      ? 'max-w-[85%] rounded-2xl bg-[rgb(142,168,195)] px-4 py-2.5 text-sm font-medium text-slate-950'
                      : 'w-full max-w-3xl rounded-2xl border border-[rgb(142,168,195)]/60 bg-white px-4 py-3 text-sm text-slate-900 shadow-2xs'
                  }
                >
                  {turn.role === 'USER' ? (
                    <p>{turn.content}</p>
                  ) : (
                    <>
                      <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-ul:my-1.5">
                        <ReactMarkdown skipHtml>{turn.content}</ReactMarkdown>
                      </div>
                      {turn.citations && turn.citations.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[rgb(180,215,205)] pt-2">
                          {turn.citations.map((c) =>
                            c.url ? (
                              <a
                                key={c.evidenceId}
                                href={c.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded bg-[rgb(255,238,179)]/65 px-2 py-0.5 text-xs font-medium text-slate-900 ring-1 ring-[rgb(142,168,195)] hover:bg-[rgb(255,238,179)]"
                              >
                                [{c.evidenceId}] {c.title}
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span key={c.evidenceId} className="rounded bg-[rgb(180,215,205)]/50 px-2 py-0.5 text-xs text-slate-900 ring-1 ring-[rgb(142,168,195)]">
                                [{c.evidenceId}] {c.title}
                              </span>
                            ),
                          )}
                        </div>
                      )}
                      {turn.providerLabel && (
                        <p className="mt-1.5 text-[11px] text-slate-500">Engine: {turn.providerLabel}</p>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendChatPrompt(aiQuestion);
          }}
          className="flex gap-2"
        >
          <input
            value={aiQuestion}
            onChange={(e) => setAiQuestion(e.target.value)}
            placeholder="Ask about ANY car in Bangladesh (e.g. Cheapest Toyota Harrier in Dhaka)..."
            className="flex-1 rounded-lg border border-[rgb(142,168,195)] px-3 py-2 text-sm focus:border-[rgb(244,115,33)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={aiLoading || !aiQuestion.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[rgb(244,115,33)] px-4 py-2 text-sm font-bold text-slate-950 hover:brightness-95 disabled:opacity-60"
          >
            <Send className="h-4 w-4" />
            {aiLoading ? 'Searching...' : 'Ask AI'}
          </button>
        </form>
      </section>

      {/* Matching Listings Grid */}
      <section>
        <h2 className="mb-3 text-sm font-bold text-slate-900">
          Matching Bangladesh Listings ({data?.listings.length ?? 0})
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {(data?.listings ?? []).map((car) => {
            const { bdt, lakh } = formatBdt(car.priceMajor);
            return (
              <article key={car.id} className="flex flex-col justify-between rounded-xl border border-[rgb(142,168,195)]/60 bg-white p-4 shadow-xs">
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="rounded bg-[rgb(180,215,205)]/65 px-2 py-0.5 font-semibold text-slate-900">{sourceBadgeLabel(car)}</span>
                    <span className="text-slate-600">{car.year} · {car.transmission}</span>
                  </div>
                  <h3 className="mt-2 text-sm font-bold text-slate-900">{car.title}</h3>
                  <p className="mt-1 text-lg font-extrabold text-slate-950 tabular-nums">
                    {bdt} <span className="text-xs font-medium text-slate-600">({lakh})</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-600">{car.description}</p>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-[rgb(142,168,195)]/40 pt-2.5 text-xs">
                  <span className="inline-flex items-center gap-1 text-slate-700">
                    <MapPin className="h-3.5 w-3.5 text-slate-500" />
                    {car.location}
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <Phone className="h-3.5 w-3.5 text-[rgb(244,115,33)]" />
                      {car.contactPhone}
                    </span>
                    {car.sourceUrl && (
                      <a href={car.sourceUrl} target="_blank" rel="noreferrer" className="text-slate-600 hover:text-[rgb(244,115,33)]">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {(data?.webListings.length ?? 0) > 0 && (
          <div className="mt-6">
            <h3 className="mb-2 text-sm font-bold text-slate-900">BD Portal Pages Found (Tavily)</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {data!.webListings.map((w) => (
                <a key={w.url} href={w.url} target="_blank" rel="noreferrer" className="block rounded-xl border border-[rgb(142,168,195)]/60 bg-[rgb(255,238,179)]/25 p-3.5 hover:border-[rgb(244,115,33)]">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">{w.sourceName}</span>
                    <span>{w.detectedLocation ?? 'Bangladesh'}</span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{w.title}</p>
                  <p className="mt-1 text-xs text-slate-700">{w.snippet}</p>
                  {(w.detectedPriceMajor || w.detectedPhone) && (
                    <p className="mt-1.5 text-xs font-bold text-slate-900 tabular-nums">
                      {w.detectedPriceMajor ? formatBdt(w.detectedPriceMajor).bdt : ''} {w.detectedPhone ? `· ${w.detectedPhone}` : ''}
                    </p>
                  )}
                </a>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
