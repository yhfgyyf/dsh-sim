// Tap the analyser on DSH's existing recorder. Its AudioContext, selected
// microphone, and permission lifetime remain owned by the native voice plugin.
function openSpeechWindow(capture, detect) {
  const source = capture.analyser;
  if (!source?.context || !detect) return;
  const analyser = source.context.createAnalyser();
  const rate = source.context.sampleRate;
  analyser.fftSize = Math.min(32768, 2 ** Math.ceil(Math.log2(rate * 0.512)));
  const samples = new Float32Array(analyser.fftSize);
  const pcm = new DataView(new ArrayBuffer(16384));
  const bytes = new Uint8Array(pcm.buffer);
  source.connect(analyser);
  return {
    close() {
      try { source.disconnect(analyser); } catch { /* The recorder may already have closed its context. */ }
    },
    async read(signal) {
      analyser.getFloatTimeDomainData(samples);
      const ratio = rate / 16000, start = samples.length - 8192 * ratio;
      let peak = 0;
      for (let i = 0; i < 8192; i++) {
        const left = Math.round(start + i * ratio);
        const right = Math.max(left + 1, Math.round(start + (i + 1) * ratio));
        let sum = 0;
        for (let j = Math.max(0, left); j < Math.min(right, samples.length); j++) sum += samples[j];
        const value = Math.max(-32768, Math.min(32767, Math.round(32768 * sum / (right - left))));
        peak = Math.max(peak, Math.abs(value));
        pcm.setInt16(i * 2, value, true);
      }
      if (peak < 4) return false;
      const result = await detect(btoa(String.fromCharCode(...bytes)), signal);
      if (!result.ok) throw result.error;
      return result.value;
    },
  };
}
