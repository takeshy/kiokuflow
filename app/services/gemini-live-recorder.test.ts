import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { DEFAULT_USER_SETTINGS } from "~/types/settings";
import { getLiveProviders } from "./live-session";
const worklet = readFileSync(new URL("../../public/audio/gemini-live-recorder.js", import.meta.url), "utf8");

test("microphone worklet resamples 48 kHz and 44.1 kHz across render quanta into 16 kHz PCM16 frames", () => {
  for (const rate of [48000, 44100, 16000]) {
    const frames: ArrayBuffer[] = [];
    let Recorder: new () => { process(inputs: Float32Array[][]): boolean; port: { onmessage(): void } };
    runInNewContext(worklet, { sampleRate: rate, AudioWorkletProcessor: class { port = { onmessage: null, postMessage: (frame: ArrayBuffer) => frames.push(frame) }; }, registerProcessor: (name: string, value: typeof Recorder) => { assert.equal(name, "gemini-live-recorder"); Recorder = value; } });
    const recorder = new Recorder!();
    for (let offset = 0; offset < rate; offset += 128) recorder.process([[new Float32Array(Math.min(128, rate - offset)).fill(0.5)]]);
    assert.equal(frames.length, 25); assert.ok(frames.every(frame => frame.byteLength === 1280));
    for (const frame of frames) assert.equal(new DataView(frame).getInt16(0, true), 16384);
    recorder.process([[new Float32Array(64).fill(1)]]); recorder.port.onmessage();
    const before = frames.length;
    for (let offset = 0; offset < rate * 0.04; offset += 1) recorder.process([[new Float32Array(1).fill(-1)]]);
    assert.equal(frames.length, before + 1); assert.equal(new DataView(frames.at(-1)!).getInt16(0, true), -32768);
  }
});

test("Live lists personal keys independently of text models, preferring the chat provider", () => {
  const both = { ...DEFAULT_USER_SETTINGS, encryptedApiKey: "saved", openai: { encryptedApiKey: "saved", salt: "", enabledModels: [] } };
  assert.deepEqual(getLiveProviders(DEFAULT_USER_SETTINGS), []);
  assert.deepEqual(getLiveProviders(DEFAULT_USER_SETTINGS, null, true), ["gemini"]);
  assert.deepEqual(getLiveProviders({ ...both, encryptedApiKey: "" }), ["openai"]);
  assert.deepEqual(getLiveProviders({ ...both, openai: undefined, selectedModel: "gpt-6.1-sol" }), ["gemini"]);
  assert.deepEqual(getLiveProviders(both), ["gemini", "openai"]);
  assert.deepEqual(getLiveProviders({ ...both, selectedModel: "gpt-6.1-sol" }), ["openai", "gemini"]);
  assert.deepEqual(getLiveProviders({ ...both, selectedModel: "openrouter:vendor/model" }), ["gemini", "openai"]);
  assert.deepEqual(getLiveProviders({ ...both, usePersonalVertex: true }), ["gemini", "openai"]);
  assert.deepEqual(getLiveProviders(both, { orgId: "org", projectId: "project" }), []);
});
