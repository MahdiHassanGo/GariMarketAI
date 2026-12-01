import { AsyncLocalStorage } from 'node:async_hooks';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { CarListing } from '@prisma/client';
import type { EmbeddingsProvider } from '../lib/embeddings';
import { searchCarVectorIndex } from '../lib/vectorDB';
import { listAvailableCars } from '../services/carCatalog';
import { buildUpperCarComparison, type CarComparisonSummary } from '../services/carComparison';
import { redactPiiAndSecrets } from '../utils/redact';
import {
  createLLMProvider,
  MockCarLLMProvider,
  type EvidenceCarRecord,
  type EvidenceWebCarRecord,
  type LLMCarChatOutput,
  type LLMProvider,
} from './model';
import {
  extractCarQueryIntent,
  passesCarHardConstraints,
  searchBdCarPortals,
  searchClosePriceBdAlternatives,
  type ExtractedCarIntent,
} from './tools';
import {
  inspectCarOutputGrounding,
  verifyAndGroundCarOutput,
  type VerifiedCarChatResult,
} from './verification/verifier';

interface GraphCtx {
  signal?: AbortSignal;
  embeddingsProvider?: EmbeddingsProvider;
  vectorDbDir?: string;
  includeWeb?: boolean;
  carsOverride?: CarListing[];
}

const requestCtx = new AsyncLocalStorage<GraphCtx>();

function throwIfAborted(): void {
  if (requestCtx.getStore()?.signal?.aborted) throw new Error('Request aborted by caller');
}

const GraphState = Annotation.Root({
  rawQuestion: Annotation<string>,
  sanitizedQuestion: Annotation<string>,
  history: Annotation<Array<{ role: 'USER' | 'ASSISTANT'; content: string }>>,
  intent: Annotation<ExtractedCarIntent | null>,
  eligibleCarIds: Annotation<string[]>,
  vectorHitIds: Annotation<string[]>,
  webExtractedCars: Annotation<CarListing[]>,
  webAltCars: Annotation<CarListing[]>,
  evidenceCars: Annotation<EvidenceCarRecord[]>,
  closeAlternatives: Annotation<EvidenceCarRecord[]>,
  comparison: Annotation<CarComparisonSummary | null>,
  evidenceWeb: Annotation<EvidenceWebCarRecord[]>,
  rawOutput: Annotation<LLMCarChatOutput | null>,
  verifiedResult: Annotation<VerifiedCarChatResult | null>,
});

function toEvidenceCar(c: CarListing, evidenceId: string): EvidenceCarRecord {
  return {
    evidenceId,
    carId: c.id,
    title: c.title,
    brand: c.brand,
    model: c.model,
    year: c.year,
    priceMajor: Math.round(c.priceMinor / 100),
    location: c.location,
    sourceName: c.sourceName,
    sourceUrl: c.sourceUrl,
    contactPhone: c.contactPhone,
  };
}

export function buildGariMarketGraph(customProvider?: LLMProvider) {
  const provider = customProvider ?? createLLMProvider();
  const fallbackSynth = new MockCarLLMProvider();

  return new StateGraph(GraphState)
    .addNode('validateAndRedact', async (state) => {
      throwIfAborted();
      return {
        sanitizedQuestion: redactPiiAndSecrets(state.rawQuestion.trim()),
        history: state.history.slice(-12).map((m) => ({
          role: m.role,
          content: redactPiiAndSecrets(m.content),
        })),
      };
    })
    .addNode('extractIntent', async (state) => {
      throwIfAborted();
      return { intent: extractCarQueryIntent(state.sanitizedQuestion) };
    })
    .addNode('sqlHardFilter', async (state) => {
      throwIfAborted();
      const intent = state.intent!;
      if (intent.refusalReason) return { eligibleCarIds: [] };
      const all = requestCtx.getStore()!.carsOverride ?? listAvailableCars();
      const eligible = all.filter((c) => passesCarHardConstraints(c, intent));
      return { eligibleCarIds: eligible.map((c) => c.id) };
    })
    .addNode('vectorSearch', async (state) => {
      throwIfAborted();
      if (state.eligibleCarIds.length === 0) return { vectorHitIds: [] };
      const ctx = requestCtx.getStore()!;
      const hits = await searchCarVectorIndex({
        queryText: state.sanitizedQuestion,
        eligibleCarIds: state.eligibleCarIds,
        topK: 8,
        embeddings: ctx.embeddingsProvider,
        dbDir: ctx.vectorDbDir,
        signal: ctx.signal,
      });
      return { vectorHitIds: hits.length > 0 ? hits.map((h) => h.carId) : state.eligibleCarIds.slice(0, 8) };
    })
    .addNode('bdWebSearch', async (state) => {
      throwIfAborted();
      const ctx = requestCtx.getStore()!;
      if (state.intent?.refusalReason || !ctx.includeWeb) {
        return { evidenceWeb: [], webExtractedCars: [], webAltCars: [] };
      }
      const searchTerms = state.intent?.keywords.join(' ') || state.sanitizedQuestion;
      const web = await searchBdCarPortals(searchTerms, {
        location: state.intent?.location,
        forceLive: true,
        signal: ctx.signal,
      });
      const relaxedLocIntent = state.intent ? { ...state.intent, location: undefined } : state.intent!;
      const webExtractedCars = web
        .flatMap((w) => w.extractedListings)
        .filter((c) => {
          const locOk =
            !state.intent?.location ||
            c.location === 'Bangladesh' ||
            c.location.toLowerCase().includes(state.intent.location.toLowerCase());
          return locOk && passesCarHardConstraints(c, relaxedLocIntent);
        });

      let webAltCars: CarListing[] = [];
      const cheapestWeb = [...webExtractedCars].sort((a, b) => a.priceMinor - b.priceMinor)[0];
      if (cheapestWeb) {
        webAltCars = await searchClosePriceBdAlternatives(
          Math.round(cheapestWeb.priceMinor / 100),
          cheapestWeb.model,
          ctx.signal,
        );
      }

      return {
        evidenceWeb: web.map((w, i) => ({ evidenceId: `W${i + 1}`, ...w })),
        webExtractedCars,
        webAltCars,
      };
    })
    .addNode('assembleEvidence', async (state) => {
      throwIfAborted();
      if (state.intent?.refusalReason) {
        return { evidenceCars: [], closeAlternatives: [], comparison: { bestCheapest: null, closePriceAlternatives: [] } };
      }
      const localAll = requestCtx.getStore()!.carsOverride ?? listAvailableCars();
      const hitSet = new Set(state.vectorHitIds);
      const localMatched = localAll.filter((c) => hitSet.has(c.id));
      const matched = [...localMatched, ...state.webExtractedCars].sort((a, b) => a.priceMinor - b.priceMinor);
      const combinedPool = [...localAll, ...state.webExtractedCars, ...state.webAltCars];
      const comparison = buildUpperCarComparison(matched, combinedPool);

      const evidenceCars = matched.slice(0, 8).map((c, i) => toEvidenceCar(c, `C${i + 1}`));
      const altOffset = evidenceCars.length;
      const closeAlternatives = comparison.closePriceAlternatives.map((c, i) =>
        toEvidenceCar(c, `C${altOffset + i + 1}`),
      );
      return { evidenceCars, closeAlternatives, comparison };
    })
    .addNode('generateAnswer', async (state) => {
      throwIfAborted();
      const input = {
        question: state.sanitizedQuestion,
        history: state.history,
        cars: state.evidenceCars,
        closeAlternatives: state.closeAlternatives,
        webResults: state.evidenceWeb,
        refusalReason: state.intent?.refusalReason ?? null,
      };
      try {
        const rawOutput = await provider.generateChat(input, requestCtx.getStore()?.signal);
        return { rawOutput };
      } catch {
        // If OpenRouter free tier rate-limits or times out, synthesize cleanly from grounded evidence.
        const rawOutput = await fallbackSynth.generateChat(input, requestCtx.getStore()?.signal);
        return { rawOutput };
      }
    })
    .addNode('verifyOrFallback', async (state) => {
      throwIfAborted();
      let candidate = state.rawOutput!;
      let hadRepairAttempt = false;
      const initial = inspectCarOutputGrounding({
        rawOutput: candidate,
        cars: state.evidenceCars,
        closeAlternatives: state.closeAlternatives,
        webResults: state.evidenceWeb,
      });
      if (initial.issues.length > 0 && provider.repairChat) {
        hadRepairAttempt = true;
        try {
          candidate = await provider.repairChat(
            {
              question: state.sanitizedQuestion,
              history: state.history,
              cars: state.evidenceCars,
              closeAlternatives: state.closeAlternatives,
              webResults: state.evidenceWeb,
              refusalReason: state.intent?.refusalReason ?? null,
            },
            initial.issues,
            requestCtx.getStore()?.signal,
          );
        } catch {
          // Fall through to deterministic verified summary.
        }
      }
      return {
        verifiedResult: verifyAndGroundCarOutput({
          rawOutput: candidate,
          cars: state.evidenceCars,
          closeAlternatives: state.closeAlternatives,
          webResults: state.evidenceWeb,
          hadRepairAttempt,
        }),
      };
    })
    .addEdge(START, 'validateAndRedact')
    .addEdge('validateAndRedact', 'extractIntent')
    .addEdge('extractIntent', 'sqlHardFilter')
    .addEdge('sqlHardFilter', 'vectorSearch')
    .addEdge('vectorSearch', 'bdWebSearch')
    .addEdge('bdWebSearch', 'assembleEvidence')
    .addEdge('assembleEvidence', 'generateAnswer')
    .addEdge('generateAnswer', 'verifyOrFallback')
    .addEdge('verifyOrFallback', END)
    .compile();
}

export async function runGariMarketGraph(params: {
  question: string;
  history?: Array<{ role: 'USER' | 'ASSISTANT'; content: string }>;
  includeWeb?: boolean;
  llmProvider?: LLMProvider;
  embeddingsProvider?: EmbeddingsProvider;
  vectorDbDir?: string;
  signal?: AbortSignal;
  carsOverride?: CarListing[];
}) {
  const provider = params.llmProvider ?? createLLMProvider();
  const compiled = buildGariMarketGraph(provider);
  const finalState = await requestCtx.run(
    {
      signal: params.signal,
      embeddingsProvider: params.embeddingsProvider,
      vectorDbDir: params.vectorDbDir,
      includeWeb: params.includeWeb,
      carsOverride: params.carsOverride,
    },
    () =>
      compiled.invoke({
        rawQuestion: params.question,
        sanitizedQuestion: '',
        history: (params.history ?? []).slice(-12),
        intent: null,
        eligibleCarIds: [],
        vectorHitIds: [],
        webExtractedCars: [],
        webAltCars: [],
        evidenceCars: [],
        closeAlternatives: [],
        comparison: null,
        evidenceWeb: [],
        rawOutput: null,
        verifiedResult: null,
      }),
  );

  return {
    verified: finalState.verifiedResult!,
    comparison: finalState.comparison ?? { bestCheapest: null, closePriceAlternatives: [] },
    webResults: finalState.evidenceWeb,
    providerName: provider.providerName,
    modelVersion: provider.modelVersion,
  };
}
