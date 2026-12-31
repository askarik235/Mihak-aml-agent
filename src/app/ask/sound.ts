// Sound in the officer's browser: play an answer while it streams in, and
// record a question.
import { SAMPLE_RATE } from "@/lib/ai/voice-format";

/** The shop used the voice too often today. */
export class VoiceLimit extends Error {}

let stopPlaying = () => {};
/** Only one voice at a time, and none while the officer is talking. */
export const silence = () => stopPlaying();

/** Call it from a click: browsers only allow sound that a person started. */
export async function playAnswer(questionId: string, onSound: () => void): Promise<void> {
  silence();
  const abort = new AbortController();
  // At Napster's own rate, so the pieces join without clicks.
  const speaker = new AudioContext({ sampleRate: SAMPLE_RATE });
  let over = () => {};
  const stopped = new Promise<void>((resolve) => (over = resolve));
  const stop = () => {
    abort.abort();
    if (speaker.state !== "closed") void speaker.close();
    over();
  };
  stopPlaying = stop;
  try {
    const res = await fetch(`/ask/speech/${questionId}`, { method: "POST", signal: abort.signal });
    if (res.status === 429) throw new VoiceLimit();
    // Redirected means signed out: that is the login page, not a voice.
    if (!res.ok || res.redirected || !res.body) throw new Error(`No sound: ${res.status}`);
    const reader = res.body.getReader();
    let left = new Uint8Array(0); // half a number, when a piece ends in the middle
    let until = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = new Uint8Array(left.length + value.length);
      bytes.set(left);
      bytes.set(value, left.length);
      const count = bytes.length >> 1;
      left = bytes.slice(count * 2);
      if (count === 0) continue;
      const view = new DataView(bytes.buffer);
      const piece = speaker.createBuffer(1, count, SAMPLE_RATE);
      const samples = piece.getChannelData(0);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      const source = speaker.createBufferSource();
      source.buffer = piece;
      source.connect(speaker.destination);
      if (until === 0) onSound();
      // Each piece starts exactly where the one before ends.
      until = Math.max(until, speaker.currentTime + 0.05);
      source.start(until);
      until += piece.duration;
    }
    if (until === 0) throw new Error("No sound came");
    const rest = setTimeout(over, (until - speaker.currentTime) * 1000 + 150);
    await stopped;
    clearTimeout(rest);
  } catch (err) {
    if (!abort.signal.aborted) throw err;
  } finally {
    stop();
  }
}

export type Recording = { level: () => number; finish: () => Promise<Blob>; cancel: () => void };

/** Starts the microphone. Rejects if the officer or the browser says no. */
export async function record(): Promise<Recording> {
  silence();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const listening = new AudioContext();
  const meter = listening.createAnalyser();
  meter.fftSize = 512;
  listening.createMediaStreamSource(stream).connect(meter);
  const wave = new Float32Array(meter.fftSize);

  const recorder = new MediaRecorder(stream);
  const pieces: Blob[] = [];
  recorder.ondataavailable = (e) => pieces.push(e.data);
  const stopped = new Promise((resolve) => (recorder.onstop = resolve));
  recorder.start();

  const release = () => {
    if (recorder.state !== "inactive") recorder.stop();
    stream.getTracks().forEach((t) => t.stop()); // turns the browser's red dot off
    if (listening.state !== "closed") void listening.close();
  };
  return {
    level() {
      meter.getFloatTimeDomainData(wave);
      return Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) * 8);
    },
    async finish() {
      release();
      await stopped;
      // Every browser records its own format; decoding brings them all to ours.
      const heard = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await new Blob(pieces).arrayBuffer());
      const samples = heard.getChannelData(0);
      const sound = new DataView(new ArrayBuffer(samples.length * 2));
      samples.forEach((v, i) => sound.setInt16(i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
      return new Blob([sound]);
    },
    cancel: release,
  };
}
