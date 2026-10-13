import { z } from 'zod';

/** Shared retained-map and typed candidate transfer boundary; no host/Java objects. */
export const scriptValueSchema = z.json();
