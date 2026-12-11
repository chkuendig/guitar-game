import { track } from '../telemetry';

/** Safari before 14.1 exposes only webkitAudioContext. Create it directly
 * from the Start gesture, without subclassing a browser-native constructor. */
export function createAudioContext(): AudioContext {
  const Audio = window.AudioContext ?? (window as Window & {
    webkitAudioContext?: typeof AudioContext;
  }).webkitAudioContext;
  if (!Audio) throw new Error('Web Audio unavailable');
  const ctx = new Audio();
  if (import.meta.env.DEV) {
    track('audio.context', { state: ctx.state, sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency });
    ctx.addEventListener?.('statechange', () => track('audio.state', { state: ctx.state }));
  }
  return ctx;
}
