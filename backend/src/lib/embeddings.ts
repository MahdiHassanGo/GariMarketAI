import { getEnv } from '../config/env';

export interface EmbeddingsProvider {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  embedText(text: string, signal?: AbortSignal): Promise<number[]>;
  embedBatch(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

/** Deterministic signed feature-hashing embeddings (FNV-1a + char trigrams) for offline tests. */
export class MockEmbeddingsProvider implements EmbeddingsProvider {
  public readonly name = 'mock-hash-embeddings';
  public readonly model = 'mock-hash-v1';

  constructor(public readonly dimensions: number) {}

  private hashToken(token: string): { index: number; sign: number } {
    let h = 2166136261;
    for (let i = 0; i < token.length; i += 1) {
      h ^= token.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return { index: (h >>> 0) % this.dimensions, sign: (h & 1) === 0 ? 1 : -1 };
  }

  private encodeSingle(text: string): number[] {
    const vec = new Array<number>(this.dimensions).fill(0);
    const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const w = this.hashToken(`w:${tok}`);
      vec[w.index] = (vec[w.index] ?? 0) + w.sign * 2;
      for (let i = 0; i <= tok.length - 3; i += 1) {
        const g = this.hashToken(`g:${tok.slice(i, i + 3)}`);
        vec[g.index] = (vec[g.index] ?? 0) + g.sign * 0.5;
      }
    }
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
    if (norm === 0) {
      vec[0] = 1;
      return vec;
    }
    return vec.map((v) => v / norm);
  }

  async embedText(text: string, signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) throw new Error('Embedding aborted');
    return this.encodeSingle(text);
  }

  async embedBatch(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (signal?.aborted) throw new Error('Embedding batch aborted');
    return texts.map((t) => this.encodeSingle(t));
  }
}

export class OpenAICompatibleEmbeddingsProvider implements EmbeddingsProvider {
  public readonly name: string;
  public readonly model: string;
  public readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(params: { name: string; baseUrl: string; apiKey: string; model: string; dimensions: number }) {
    this.name = params.name;
    this.baseUrl = params.baseUrl.replace(/\/$/, '');
    this.apiKey = params.apiKey;
    this.model = params.model;
    this.dimensions = params.dimensions;
  }

  async embedText(text: string, signal?: AbortSignal): Promise<number[]> {
    const [vec] = await this.embedBatch([text], signal);
    if (!vec) throw new Error(`${this.name} returned empty vector`);
    return vec;
  }

  async embedBatch(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeout);
        throw new Error('Embedding batch aborted');
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: this.model, input: texts }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Embeddings HTTP ${res.status}`);
      const json = (await res.json()) as { data?: Array<{ embedding: number[]; index: number }> };
      return (json.data ?? []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

export function createEmbeddingsProvider(): EmbeddingsProvider {
  const env = getEnv();
  if (env.EMBEDDING_PROVIDER === 'mock') return new MockEmbeddingsProvider(env.EMBEDDING_DIMENSIONS);
  if (env.EMBEDDING_PROVIDER === 'local_minilm') {
    return new OpenAICompatibleEmbeddingsProvider({
      name: 'local-minilm',
      baseUrl: env.LOCAL_EMBEDDINGS_BASE_URL,
      apiKey: env.LOCAL_LLM_API_KEY,
      model: env.EMBEDDING_MODEL,
      dimensions: env.EMBEDDING_DIMENSIONS,
    });
  }
  return new OpenAICompatibleEmbeddingsProvider({
    name: 'openai',
    baseUrl: env.OPENAI_BASE_URL,
    apiKey: env.OPENAI_API_KEY,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
  });
}
