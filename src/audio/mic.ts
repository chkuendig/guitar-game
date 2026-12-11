import { FRAME_SIZE } from '../config';

/**
 * Microphone capture for pitch analysis. Must be created from a user gesture
 * (the Start button) so iOS unlocks getUserMedia and audio playback.
 *
 * The microphone is never played back: the modern analyser is a dead end,
 * and the legacy capture node outputs only silence. Acoustic overlap with
 * the game's own playback is handled by the engine's playback-ignore window.
 */
export class MicInput {
  private readonly ctx: AudioContext;
  private readonly source: MediaStreamAudioSourceNode;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private readonly frame = new Float32Array(FRAME_SIZE);
  private lastFrameMs = -Infinity;
  private stream: MediaStream | null = null;

  private constructor(ctx: AudioContext, source: MediaStreamAudioSourceNode, stream: MediaStream) {
    this.ctx = ctx;
    this.source = source;
    this.stream = stream;
  }

  static async create(ctx: AudioContext): Promise<MicInput> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      const mic = new MicInput(ctx, source, stream);
      if (typeof analyser.getFloatTimeDomainData === 'function') {
        analyser.fftSize = FRAME_SIZE;
        source.connect(analyser);
        mic.analyser = analyser;
      } else {
        // Safari 12/13 lacks float analyser samples. Use its older PCM
        // callback, not 8-bit analyser samples: our quiet-pluck RMS gate is
        // well below the resolution of 8-bit audio. The callback needs a
        // connected output to run, but never copies the mic into that output.
        const processor = ctx.createScriptProcessor(FRAME_SIZE, 1, 1);
        processor.onaudioprocess = (event) => {
          mic.frame.set(event.inputBuffer.getChannelData(0));
          mic.lastFrameMs = performance.now();
          event.outputBuffer.getChannelData(0).fill(0);
        };
        source.connect(processor);
        processor.connect(ctx.destination);
        mic.processor = processor;
      }
      return mic;
    } catch (error) {
      // If setup fails after the permission prompt, release the mic before
      // letting the caller display the error and offer another Start tap.
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** Latest FRAME_SIZE time-domain samples. The returned buffer is reused. */
  readFrame(): Float32Array {
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.frame);
    } else if (performance.now() - this.lastFrameMs > 2 * FRAME_SIZE / this.sampleRate * 1000) {
      // Don't keep reporting a stale pitch if callbacks have stopped.
      this.frame.fill(0);
    }
    return this.frame;
  }

  close(): void {
    if (!this.stream) return;
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.source.disconnect();
    if (this.processor) {
      this.processor.onaudioprocess = null;
      this.processor.disconnect();
      this.processor = null;
    }
    this.analyser = null;
    this.lastFrameMs = -Infinity;
    this.frame.fill(0);
  }
}
