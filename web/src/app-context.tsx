/** What the views get after boot: the Db, meta, the engine when present, timings and the territory index. */
import { createContext, useContext } from 'react';
import type { Db } from '../../src/engine/db';
import type { DataMeta, Engine } from '../../src/engine/types';
import type { BootTimings } from './lib/boot';
import type { Place, TerritoryIndex } from './lib/territory';

export interface AppData {
  db: Db;
  meta: DataMeta;
  /** null until src/engine/engine.ts is part of the build (or if it failed to start) */
  engine: Engine | null;
  engineReason: string | null;
  timings: BootTimings;
  /** cities for the territory picker; null until they load (after app-ready) */
  places: Place[] | null;
  /** time the city list took, once loaded */
  placesMs: number | null;
  territories: TerritoryIndex;
}

export const AppContext = createContext<AppData | null>(null);

export function useApp(): AppData {
  const v = useContext(AppContext);
  if (!v) throw new Error('useApp outside AppContext');
  return v;
}

export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
