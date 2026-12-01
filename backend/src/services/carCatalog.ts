import type { CarListing } from '@prisma/client';
import { BD_CARS_SEED } from '../data/bdCarsSeed';

// shortcut: in-memory BD car catalog seeded from BD_CARS_SEED; swap to Prisma CarListing queries after DB migration
const catalog: CarListing[] = [...BD_CARS_SEED];

export function listAvailableCars(): CarListing[] {
  return catalog.filter((c) => c.status === 'AVAILABLE');
}

const MAX_CATALOG_SIZE = 200;

export function addImportedCar(car: CarListing): CarListing {
  catalog.unshift(car);
  if (catalog.length > MAX_CATALOG_SIZE) catalog.length = MAX_CATALOG_SIZE;
  return car;
}
