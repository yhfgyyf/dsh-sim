import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Reuse the desktop SenseVoice installation and its pinned Silero asset.
// A single 512 ms window is independent of every other caller's recording.
export function createSpeechDetector(lifetime) {
  let detector;
  lifetime?.addEventListener('abort', () => {
    detector?.free?.();
    detector = undefined;
  }, { once: true });
  return encoded => {
    lifetime?.throwIfAborted();
    if (!detector) {
      const runtime = createRequire(join(process.env.DSH_DESKTOP_RUNTIME_ROOT, 'package.json'));
      const owner = runtime.resolve('@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/package.json');
      const resources = join(dirname(owner), 'runtime');
      const asset = JSON.parse(readFileSync(join(resources, 'assets.json'), 'utf8')).vad;
      // The Kylin provider ships both the scalar WASM backend and its offline model.
      const portable = join(resources, 'sherpa-onnx', 'index.js');
      const bundled = existsSync(portable);
      const modelRoot = bundled ? resources : join(process.env.DSH_HOME, 'speech-to-text', 'sensevoice');
      const model = join(modelRoot, 'models', 'silero', asset.name);
      if (createHash('sha256').update(readFileSync(model)).digest('hex') !== asset.sha256) {
        throw Error('本机人声检测模型校验失败');
      }
      const config = {
        sileroVad: { model, threshold: 0.5, windowSize: 512, minSpeechDuration: 0.08,
          minSilenceDuration: 0.12, maxSpeechDuration: 10 },
        sampleRate: 16000, numThreads: 1, provider: 'cpu', debug: 0,
      };
      const requireProvider = createRequire(owner);
      detector = bundled
        ? requireProvider(portable).createVad({ ...config, bufferSizeInSeconds: 2 })
        : new (requireProvider('sherpa-onnx-node').Vad)(config, 2);
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length !== 16384) throw Error('人声检测音频长度无效');
    const samples = Float32Array.from({ length: 8192 }, (_, i) => bytes.readInt16LE(i * 2) / 32768);
    detector.reset();
    for (let i = 0; i < samples.length; i += 512) detector.acceptWaveform(samples.subarray(i, i + 512));
    return detector.isDetected();
  };
}
