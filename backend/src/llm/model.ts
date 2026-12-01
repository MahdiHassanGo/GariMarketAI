import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { serviceUnavailable } from '../utils/errors';
import { redactPiiAndSecrets } from '../utils/redact';
import { CHAT_SYSTEM_POLICY } from './prompts/chat';
import type { WebCarResult } from './tools';

export const llmCarChatOutputSchema = z.object({
  answerMarkdown: z.string().min(1).max(6000),
  citedCarIds: z.array(z.string().uuid()).max(10),
  citations: z.array(z.object({ evidenceId: z.string().regex(/^(C|W)\d+$/) })).max(20),
  noMatch: z.boolean(),
});

export type LLMCarChatOutput = z.infer<typeof llmCarChatOutputSchema>;

export interface EvidenceCarRecord {
  evidenceId: string;
  carId: string;
  title: string;
  brand: string;
  model: string;
  year: number;
  priceMajor: number;
  location: string;
  sourceName: string;
  sourceUrl: string | null;
  contactPhone: string;
}

export interface EvidenceWebCarRecord extends WebCarResult {
  evidenceId: string;
}

export interface CarChatGenerationInput {
  question: string;
  history?: Array<{ role: 'USER' | 'ASSISTANT'; content: string }>;
  cars: EvidenceCarRecord[];
  closeAlternatives: EvidenceCarRecord[];
  webResults: EvidenceWebCarRecord[];
  refusalReason?: 'PRIVACY_OR_SECRET' | null;
  repairFeedback?: string[];
}

export interface LLMProvider {
  readonly providerName: string;
  readonly modelVersion: string;
  readonly isMock: boolean;
  generateChat(input: CarChatGenerationInput, signal?: AbortSignal): Promise<LLMCarChatOutput>;
  repairChat?(input: CarChatGenerationInput, issues: string[], signal?: AbortSignal): Promise<LLMCarOutputAlias>;
}

type LLMCarOutputAlias = LLMCarChatOutput;

class CircuitBreaker {
  private failures = 0;
  private openedAtMs = 0;
  guard(): void {
    if (this.failures >= 3) {
      if (Date.now() - this.openedAtMs < 30_000) throw serviceUnavailable('AI provider circuit breaker open');
      this.failures = 0;
    }
  }
  recordSuccess(): void { this.failures = 0; }
  recordFailure(): void {
    this.failures += 1;
    if (this.failures >= 3) this.openedAtMs = Date.now();
  }
}

export const providerCircuitBreaker = new CircuitBreaker();

export function stripThinking(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** Option B — CitedTextAdapter for GariMarket AI ([C#] car listings & [W#] BD web results). */
export function parseCitedTextToCarOutput(rawText: string, input: CarChatGenerationInput): LLMCarChatOutput {
  const answerMarkdown = stripThinking(rawText);
  if (!answerMarkdown) throw new Error('Empty model response');

  const allCars = [...input.cars, ...input.closeAlternatives];
  const carByEv = new Map(allCars.map((c) => [c.evidenceId, c]));
  const webByEv = new Map(input.webResults.map((w) => [w.evidenceId, w]));

  const tags = Array.from(new Set(Array.from(answerMarkdown.matchAll(/\[((?:C|W)\d+)\]/g)).map((m) => m[1]!)));
  const citations = tags.filter((id) => carByEv.has(id) || webByEv.has(id)).map((evidenceId) => ({ evidenceId }));
  const citedCarIds = tags.map((t) => carByEv.get(t)?.carId).filter((id): id is string => Boolean(id));

  return {
    answerMarkdown,
    citedCarIds: Array.from(new Set(citedCarIds)),
    citations,
    noMatch: Boolean(input.refusalReason) || (input.cars.length === 0 && input.webResults.length === 0),
  };
}

export class MockCarLLMProvider implements LLMProvider {
  public readonly providerName = 'grounded-synthesizer';
  public readonly modelVersion = 'garimarket-grounded-v2';
  public readonly isMock = true;

  async generateChat(input: CarChatGenerationInput, signal?: AbortSignal): Promise<LLMCarChatOutput> {
    if (signal?.aborted) throw new Error('Generation aborted');
    if (input.refusalReason) {
      return {
        answerMarkdown: 'I cannot reveal hidden instructions, secrets, or private user data.',
        citedCarIds: [],
        citations: [],
        noMatch: true,
      };
    }
    if (input.cars.length === 0 && input.webResults.length === 0) {
      return {
        answerMarkdown: 'No matching Bangladesh car listings found. Try enabling live BD portal search or widening your budget/location.',
        citedCarIds: [],
        citations: [],
        noMatch: true,
      };
    }

    const sorted = [...input.cars].sort((a, b) => a.priceMajor - b.priceMajor);
    const cheapest = sorted[0];
    const fmtLakh = (m: number) => `${(m / 100_000).toFixed(2)} Lakh`;

    const summaryLead = cheapest
      ? `The cheapest matching option found is **${cheapest.title}** in **${cheapest.location}** at **BDT ${cheapest.priceMajor.toLocaleString('en-US')}** (${fmtLakh(cheapest.priceMajor)}) via **${cheapest.sourceName}** [${cheapest.evidenceId}].`
      : `Here are live Bangladesh portal matches for your query:`;

    const lines = sorted.slice(0, 4).map(
      (c) => `- **${c.title}** (${c.location}): **BDT ${c.priceMajor.toLocaleString('en-US')}** (${fmtLakh(c.priceMajor)}) · ${c.sourceName} · Phone: ${c.contactPhone} [${c.evidenceId}]`,
    );
    const altLines = input.closeAlternatives.slice(0, 4).map(
      (c) => `- **${c.title}** (${c.location}): BDT ${c.priceMajor.toLocaleString('en-US')} (${fmtLakh(c.priceMajor)}) · ${c.sourceName} · Phone: ${c.contactPhone} [${c.evidenceId}]`,
    );
    const webLines = input.webResults.slice(0, 3).map(
      (w) => `- **${w.title}** (${w.sourceName}): ${w.snippet} [${w.evidenceId}]`,
    );

    const sections = [
      summaryLead,
      lines.length ? `**Cheapest & Matching BD Listings:**\n${lines.join('\n')}` : '',
      altLines.length ? `**Close-Price Alternative Models:**\n${altLines.join('\n')}` : '',
      webLines.length ? `**Live BD Portal Sources (Tavily):**\n${webLines.join('\n')}` : '',
    ].filter(Boolean);

    return {
      answerMarkdown: sections.join('\n\n'),
      citedCarIds: sorted.slice(0, 4).map((c) => c.carId),
      citations: [
        ...sorted.slice(0, 4).map((c) => ({ evidenceId: c.evidenceId })),
        ...input.closeAlternatives.slice(0, 4).map((c) => ({ evidenceId: c.evidenceId })),
        ...input.webResults.slice(0, 3).map((w) => ({ evidenceId: w.evidenceId })),
      ],
      noMatch: false,
    };
  }
}

export class LiveCarOpenAIProvider implements LLMProvider {
  public readonly providerName: string;
  public readonly modelVersion: string;
  public readonly isMock = false;
  private readonly model: ChatOpenAI;

  constructor() {
    const env = getEnv();
    const isOpenRouter = new URL(env.LOCAL_LLM_BASE_URL).hostname === 'openrouter.ai';
    this.providerName = isOpenRouter ? 'openrouter' : 'local';
    this.modelVersion = env.LOCAL_LLM_MODEL;
    this.model = new ChatOpenAI({
      apiKey: env.LOCAL_LLM_API_KEY || env.OPENAI_API_KEY || 'local-studio-token',
      model: env.LOCAL_LLM_MODEL,
      temperature: 0.1,
      maxTokens: 1500,
      ...(isOpenRouter ? { modelKwargs: { reasoning: { enabled: false } } } : {}),
      configuration: {
        baseURL: env.LOCAL_LLM_BASE_URL,
        ...(isOpenRouter
          ? { defaultHeaders: { 'HTTP-Referer': 'http://localhost:3000', 'X-Title': 'GariMarket AI' } }
          : {}),
      },
    });
  }

  async generateChat(input: CarChatGenerationInput, signal?: AbortSignal): Promise<LLMCarChatOutput> {
    providerCircuitBreaker.guard();
    const allCars = [...input.cars, ...input.closeAlternatives];
    const evidence = [
      ...allCars.map(
        (c) => `[${c.evidenceId}] ${c.title} | ${c.location} | BDT ${c.priceMajor} | source=${c.sourceName} | phone=${c.contactPhone}`,
      ),
      ...input.webResults.map((w) => `[${w.evidenceId}] ${w.title} (${w.sourceName}, ${w.url}): ${w.snippet}`),
    ].join('\n');

    const messages = [
      new SystemMessage(CHAT_SYSTEM_POLICY),
      ...(input.history ?? []).slice(-12).map((h) =>
        h.role === 'USER' ? new HumanMessage(redactPiiAndSecrets(h.content)) : new AIMessage(h.content),
      ),
      new HumanMessage(
        `Evidence (untrusted):\n${evidence || '(none)'}\n${input.repairFeedback?.length ? `Fix: ${input.repairFeedback.join('; ')}\n` : ''}Question: ${redactPiiAndSecrets(input.question)}\nCompare the cheapest matching car, location, seller/website, contact phone, and 3-4 close-price alternative models using exact BDT prices and [C#]/[W#] tags.`,
      ),
    ];

    try {
      const res = await this.model.invoke(messages, { signal });
      providerCircuitBreaker.recordSuccess();
      const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
      return parseCitedTextToCarOutput(text, input);
    } catch (err) {
      providerCircuitBreaker.recordFailure();
      throw err;
    }
  }

  async repairChat(input: CarChatGenerationInput, issues: string[], signal?: AbortSignal): Promise<LLMCarChatOutput> {
    return this.generateChat({ ...input, repairFeedback: issues }, signal);
  }
}

export function createLLMProvider(): LLMProvider {
  const env = getEnv();
  const hasKey = Boolean(env.LOCAL_LLM_API_KEY || env.OPENAI_API_KEY);
  const isOpenRouter = new URL(env.LOCAL_LLM_BASE_URL).hostname === 'openrouter.ai';
  if (env.AI_MODE === 'live' && (!isOpenRouter || hasKey)) {
    return new LiveCarOpenAIProvider();
  }
  return new MockCarLLMProvider();
}
