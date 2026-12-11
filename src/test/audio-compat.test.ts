import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudioContext } from '../audio/context';
import { MicInput } from '../audio/mic';
import { PluckSynth } from '../audio/pluck';
import { playTunedChime, playAllTunedChime } from '../audio/chime';
import { playFanfare } from '../audio/fanfare';
import { FRAME_SIZE } from '../config';
import { detectPitch } from '../pitch/detect';
import { rms } from '../pitch/synth';

vi.mock('../telemetry', () => ({ track: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AudioContext compatibility', () => {
  it('prefers the standard constructor and falls back to webkitAudioContext', () => {
    const modern = { sampleRate: 48000, addEventListener: vi.fn() };
    const legacy = { sampleRate: 44100, addEventListener: vi.fn() };
    const globals = {
      AudioContext: vi.fn(function () { return modern; }) as unknown,
      webkitAudioContext: vi.fn(function () { return legacy; }),
    };
    vi.stubGlobal('window', globals);
    expect(createAudioContext()).toBe(modern);
    expect(globals.webkitAudioContext).not.toHaveBeenCalled();
    globals.AudioContext = undefined;
    expect(createAudioContext()).toBe(legacy);
  });
});

const SR = 44100;

function mockMic(legacy: boolean) {
  // Quieter than the resolution of the old 8-bit AnalyserNode.
  const input = Float32Array.from({ length: FRAME_SIZE }, (_, i) =>
    0.003 * Math.sin(2 * Math.PI * 196 * i / SR),
  );
  const output = new Float32Array(FRAME_SIZE).fill(1);
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  const analyser = {
    fftSize: 0,
    getFloatTimeDomainData: legacy ? undefined : vi.fn((frame: Float32Array) => frame.set(input)),
  };
  const processor = {
    onaudioprocess: null as ScriptProcessorNode['onaudioprocess'],
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const ctx = {
    sampleRate: SR,
    destination: {},
    createMediaStreamSource: vi.fn(() => source),
    createAnalyser: vi.fn(() => analyser),
    createScriptProcessor: vi.fn(() => processor),
  };
  const event = {
    inputBuffer: { getChannelData: () => input },
    outputBuffer: { getChannelData: () => output },
  } as unknown as AudioProcessingEvent;
  return { ctx, analyser, source, processor, track, input, output, event };
}

describe('microphone compatibility', () => {
  it('keeps the analyser path on modern browsers', async () => {
    const m = mockMic(false);
    const mic = await MicInput.create(m.ctx as unknown as AudioContext);
    expect(m.analyser.fftSize).toBe(FRAME_SIZE);
    expect(m.source.connect).toHaveBeenCalledWith(m.analyser);
    expect(m.ctx.createScriptProcessor).not.toHaveBeenCalled();
    expect(mic.readFrame()).toEqual(m.input);
    mic.close();
    expect(m.track.stop).toHaveBeenCalledOnce();
  });

  it('captures full-precision samples on old Safari without playing the microphone', async () => {
    const m = mockMic(true);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const mic = await MicInput.create(m.ctx as unknown as AudioContext);
    expect(m.ctx.createScriptProcessor).toHaveBeenCalledWith(FRAME_SIZE, 1, 1);
    expect(m.source.connect).toHaveBeenCalledWith(m.processor);
    expect(m.processor.connect).toHaveBeenCalledWith(m.ctx.destination);
    expect(rms(mic.readFrame())).toBe(0);
    m.processor.onaudioprocess!.call(m.processor as unknown as ScriptProcessorNode, m.event);
    const frame = mic.readFrame();
    expect(frame).toEqual(m.input);
    expect(rms(frame)).toBeGreaterThan(0.0015);
    expect(detectPitch(frame, mic.sampleRate)?.frequency).toBeCloseTo(196, 0);
    expect(rms(m.output)).toBe(0);
    expect(mic.readFrame()).toBe(frame); // same reusable buffer
    clock.mockReturnValue(1300);
    expect(rms(mic.readFrame())).toBe(0); // callbacks stopped
    mic.close();
    expect(m.processor.onaudioprocess).toBeNull();
    expect(m.processor.disconnect).toHaveBeenCalledOnce();
    expect(m.track.stop).toHaveBeenCalledOnce();
  });

  it('releases the granted microphone if legacy capture setup fails', async () => {
    const m = mockMic(true);
    m.ctx.createScriptProcessor.mockImplementation(() => { throw new Error('unavailable'); });
    await expect(MicInput.create(m.ctx as unknown as AudioContext)).rejects.toThrow('unavailable');
    expect(m.track.stop).toHaveBeenCalledOnce();
  });
});

describe('legacy Web Audio playback', () => {
  it('does not rely on connect() returning the next node', () => {
    // Older Safari returns undefined from AudioNode.connect().
    const node = () => ({
      connect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: { value: 0 },
      gain: { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    });
    const ctx = {
      currentTime: 0, sampleRate: SR, destination: {},
      createGain: node, createOscillator: node, createBufferSource: node, createBiquadFilter: node,
      createBuffer: (_channels: number, length: number, sampleRate: number) => ({
        duration: length / sampleRate, getChannelData: () => new Float32Array(length),
      }),
    } as unknown as AudioContext;
    expect(new PluckSynth(ctx).playFrequency(196, 0, 0.8, 0.5)).toBeCloseTo(1800);
    expect(playTunedChime(ctx)).toBeGreaterThan(0);
    expect(playAllTunedChime(ctx)).toBeGreaterThan(0);
    expect(playFanfare(ctx)).toBeGreaterThan(0);
  });
});
