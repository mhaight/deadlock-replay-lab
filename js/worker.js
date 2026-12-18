// Web Worker: parse one replay and analyze it. Runs entirely on this device.
// The replay File is read here as a stream; nothing is sent anywhere.
import '../vendor/deadem-deadlock.min.js'; // sets globalThis.deadem.deadlock
import { extractReplay } from './analysis/extract.js';
import { analyzeMatch } from './analysis/analyze.js';
import { decodePostMatch } from './analysis/postmatch.js';

let gamedata = null;
const post = m => self.postMessage(m);

self.onmessage = async ({ data }) => {
  const { id, file } = data;
  try {
    post({ id, type: 'stage', stage: 'read' });
    gamedata ||= await fetch(new URL('../data/gamedata.json', import.meta.url)).then(r => r.json());
    let last = 0;
    const raw = await extractReplay(file.stream(), {
      size: file.size,
      gamedata,
      onProgress: ({ frac }) => {
        const now = performance.now();
        if (now - last > 120 || frac >= 1) { last = now; post({ id, type: 'progress', stage: 'parse', frac }); }
      },
    });
    if (!raw.players.length) throw new Error('No players found. Is this a Deadlock replay (.dem)?');
    post({ id, type: 'stage', stage: 'valve' });
    const pm = raw.postMatch ? decodePostMatch(raw.postMatch) : {};
    if (!raw.postMatch) post({ id, type: 'warn', message: "This replay has no post-match summary, so Valve's mitigation and healing tables are missing." });
    const match = analyzeMatch(raw, pm, gamedata, stage => post({ id, type: 'stage', stage }));
    post({ id, type: 'done', match });
  } catch (err) {
    post({ id, type: 'error', message: err?.message || String(err) });
  }
};
