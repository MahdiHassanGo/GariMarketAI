import { z } from 'zod';

const boolFlag = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be at least 32 characters'),
  ADMIN_MFA_ENCRYPTION_KEY: z.string().min(32, 'ADMIN_MFA_ENCRYPTION_KEY must be at least 32 characters'),

  ADMIN_REQUIRE_MFA: boolFlag,
  ALLOW_SYNTHETIC_DEMO: boolFlag,
  AI_MODE: z.enum(['mock', 'live']).default('mock'),
  LOCAL_LLM_OUTPUT_MODE: z.enum(['json', 'cited_text']).default('cited_text'),
  EMBEDDING_PROVIDER: z.enum(['mock', 'local_minilm', 'openai']).default('mock'),
  EMBEDDING_MODEL: z.string().min(1).default('sentence-transformers/all-MiniLM-L6-v2'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(64).max(4096).default(384),
  LOCAL_EMBEDDINGS_BASE_URL: z.string().url().default('http://127.0.0.1:8001/v1'),
  SIMILARITY_THRESHOLD: z.coerce.number().min(-1).max(1).default(0.25),

  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  LOCAL_LLM_BASE_URL: z.string().url().default('http://127.0.0.1:8000/v1'),
  LOCAL_LLM_MODEL: z.string().min(1).default('unsloth/Qwen3-4B-unsloth-bnb-4bit'),
  LOCAL_LLM_API_KEY: z.string().optional().default(''),
  LANCEDB_DIR: z.string().min(1).default('./lancedb_data'),

  TAVILY_API_KEY: z.string().optional().default(''),
  TAVILY_ALLOWED_DOMAINS: z
    .string()
    .default('bikroy.com,bhalogari.com,garirbazar.com,cars45.com.bd,carupdatebd.com'),
});

export type AppEnv = z.infer<typeof envSchema> & {
  allowedOrigins: string[];
  tavilyAllowedDomains: string[];
};

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const ALLOWED_OPENAI_HOSTS = new Set(['api.openai.com', 'openrouter.ai']);

export function validateEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const allowedOrigins = data.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
  if (allowedOrigins.length === 0 || allowedOrigins.includes('*')) {
    throw new Error('CORS_ORIGIN must list explicit origins and never contain "*"');
  }
  for (const origin of allowedOrigins) {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error(`CORS_ORIGIN invalid protocol: ${origin}`);
    }
  }

  const openaiUrl = new URL(data.OPENAI_BASE_URL);
  if (openaiUrl.protocol !== 'https:' || !ALLOWED_OPENAI_HOSTS.has(openaiUrl.hostname)) {
    throw new Error(`OPENAI_BASE_URL host not allowlisted: ${openaiUrl.hostname}`);
  }

  const localUrl = new URL(data.LOCAL_LLM_BASE_URL);
  if (
    data.NODE_ENV === 'production' &&
    localUrl.protocol !== 'https:' &&
    !ALLOWED_LOCAL_HOSTS.has(localUrl.hostname)
  ) {
    throw new Error('LOCAL_LLM_BASE_URL in production must use HTTPS or loopback host');
  }

  if (data.NODE_ENV === 'production') {
    if (!data.ALLOW_SYNTHETIC_DEMO) {
      if (data.AI_MODE === 'mock') throw new Error('Production mode refuses AI_MODE=mock');
      if (data.EMBEDDING_PROVIDER === 'mock') throw new Error('Production mode refuses EMBEDDING_PROVIDER=mock');
      if (!data.ADMIN_REQUIRE_MFA) throw new Error('Production mode requires ADMIN_REQUIRE_MFA=true');
    }
    if (
      data.SESSION_SECRET.includes('dev-') ||
      data.SESSION_SECRET.includes('replace-with') ||
      data.CSRF_SECRET.includes('dev-') ||
      data.CSRF_SECRET.includes('replace-with') ||
      data.ADMIN_MFA_ENCRYPTION_KEY.includes('replace-with')
    ) {
      throw new Error('Production mode refuses placeholder development secrets');
    }
  }

  return {
    ...data,
    allowedOrigins,
    tavilyAllowedDomains: data.TAVILY_ALLOWED_DOMAINS.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
  };
}

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) cachedEnv = validateEnv();
  return cachedEnv;
}

export function resetEnvCacheForTest(): void {
  cachedEnv = null;
}
