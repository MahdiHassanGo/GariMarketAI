import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as lancedb from '@lancedb/lancedb';
import type { CarListing } from '@prisma/client';
import { getEnv } from '../config/env';
import { createEmbeddingsProvider, type EmbeddingsProvider } from './embeddings';

export const VECTOR_TABLE_NAME = 'public_cars';
export const VECTOR_SCHEMA_VERSION = 1;

export interface VectorManifest {
  schemaVersion: number;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingDimensions: number;
  calibratedThreshold: number;
  metric: 'cosine';
  docCount: number;
  indexedAt: string;
}

export interface VectorSearchHit {
  carId: string;
  similarity: number;
  distance: number;
}

export function buildCarListingDocText(c: CarListing): string {
  const priceMajor = Math.round(c.priceMinor / 100);
  return [
    `${c.title} (${c.brand} ${c.model}, ${c.year}) in ${c.location}.`,
    `Price: BDT ${priceMajor}. Fuel: ${c.fuelType}. Transmission: ${c.transmission}.`,
    `Source: ${c.sourceName}. ${c.description}`,
  ].join(' ');
}

export function readVectorManifest(dbDir: string): VectorManifest | null {
  const p = resolve(dbDir, 'manifest.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as VectorManifest;
  } catch {
    return null;
  }
}

/** Rebuilds derived LanceDB index from AVAILABLE Bangladesh car listings only. */
export async function rebuildCarVectorIndex(
  cars: CarListing[],
  embeddings: EmbeddingsProvider = createEmbeddingsProvider(),
  dbDir = resolve(process.cwd(), getEnv().LANCEDB_DIR),
  signal?: AbortSignal,
): Promise<VectorManifest> {
  mkdirSync(dbDir, { recursive: true });
  const available = cars.filter((c) => c.status === 'AVAILABLE');
  const texts = available.map(buildCarListingDocText);
  const vectors = texts.length > 0 ? await embeddings.embedBatch(texts, signal) : [];

  const docs = available.map((c, i) => {
    const vector = vectors[i];
    if (!vector || vector.length !== embeddings.dimensions) {
      throw new Error(`Invalid embedding dimension for car ${c.id}`);
    }
    return {
      docId: `${c.id}:v${c.version}`,
      carId: c.id,
      version: c.version,
      location: c.location,
      text: texts[i]!,
      vector,
    };
  });

  const db = await lancedb.connect(dbDir);
  if (docs.length > 0) {
    await db.createTable(VECTOR_TABLE_NAME, docs, { mode: 'overwrite' });
  }

  const manifest: VectorManifest = {
    schemaVersion: VECTOR_SCHEMA_VERSION,
    embeddingProvider: embeddings.name,
    embeddingModel: embeddings.model,
    embeddingDimensions: embeddings.dimensions,
    calibratedThreshold:
      embeddings.name === 'mock-hash-embeddings' ? 0.05 : getEnv().SIMILARITY_THRESHOLD,
    metric: 'cosine',
    docCount: docs.length,
    indexedAt: new Date().toISOString(),
  };
  writeFileSync(resolve(dbDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  return manifest;
}

/** Searches LanceDB strictly across SQL-eligible car IDs; refuses mismatched embedding spaces. */
export async function searchCarVectorIndex(params: {
  queryText: string;
  eligibleCarIds: string[];
  topK?: number;
  minSimilarity?: number;
  embeddings?: EmbeddingsProvider;
  dbDir?: string;
  signal?: AbortSignal;
}): Promise<VectorSearchHit[]> {
  if (params.signal?.aborted) throw new Error('Vector search aborted');
  const dbDir = params.dbDir ?? resolve(process.cwd(), getEnv().LANCEDB_DIR);
  const manifest = readVectorManifest(dbDir);
  if (!manifest || manifest.docCount === 0 || params.eligibleCarIds.length === 0) return [];

  const embeddings = params.embeddings ?? createEmbeddingsProvider();
  if (
    embeddings.dimensions !== manifest.embeddingDimensions ||
    embeddings.name !== manifest.embeddingProvider ||
    embeddings.model !== manifest.embeddingModel
  ) {
    throw new Error(
      `Vector index mismatch (runtime=${embeddings.name}:${embeddings.model}:${embeddings.dimensions}, manifest=${manifest.embeddingProvider}:${manifest.embeddingModel}:${manifest.embeddingDimensions})`,
    );
  }

  const db = await lancedb.connect(dbDir);
  if (!(await db.tableNames()).includes(VECTOR_TABLE_NAME)) return [];
  const table = await db.openTable(VECTOR_TABLE_NAME);
  const queryVec = await embeddings.embedText(params.queryText, params.signal);
  const topK = params.topK ?? 8;
  const pool = Math.min(5000, Math.max(manifest.docCount, topK * 8, 50));
  const rows = await table.vectorSearch(queryVec).distanceType('cosine').limit(pool).toArray();

  const eligibleSet = new Set(params.eligibleCarIds);
  const minSim = params.minSimilarity ?? manifest.calibratedThreshold;
  const hits: VectorSearchHit[] = [];

  for (const row of rows) {
    const carId = typeof row.carId === 'string' ? row.carId : '';
    if (!eligibleSet.has(carId)) continue;
    const distance = typeof row._distance === 'number' && Number.isFinite(row._distance) ? row._distance : 1;
    const similarity = Math.max(-1, Math.min(1, 1 - distance));
    if (similarity < minSim) continue;
    hits.push({ carId, similarity: Number(similarity.toFixed(4)), distance: Number(distance.toFixed(4)) });
    if (hits.length >= topK) break;
  }
  return hits;
}
