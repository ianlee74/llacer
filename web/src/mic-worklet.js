// Runs on the browser's audio thread: hands the microphone's sound to mic.ts in frames of 512 samples.
registerProcessor("llacer-mic", class extends AudioWorkletProcessor {
  frame = new Float32Array(512);
  at = 0;
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (let i = 0; i < samples.length; i++) {
      this.frame[this.at++] = samples[i];
      if (this.at < this.frame.length) continue;
      this.port.postMessage(this.frame);
      this.frame = new Float32Array(512);
      this.at = 0;
    }
    return true;
  }
});
