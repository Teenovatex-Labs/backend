import type { Game } from '../../lib/games/types.js';
import { iwaya } from './iwaya.js';

/** Add an event: write its file, then list it here. */
export const games = new Map<string, Game>([iwaya].map((g) => [g.event, g]));
