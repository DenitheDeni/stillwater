/* ==========================================================================
   StillwaterAudio — Procedural Web Audio Engine (Zero external assets)
   - Tactile pentatonic sandbox chimes that subtly dull & fade as boredom rises
   - Warm brown-noise focus soundscape for the 5-minute sprint
   - Gentle harmonic bell chime on 5-minute completion
   ========================================================================== */

(function (global) {
  'use strict';

  // C major / A minor warm pentatonic frequencies across two octaves
  const PENTATONIC = [
    261.63, 293.66, 329.63, 392.00, 440.00,
    523.25, 587.33, 659.25, 783.99, 880.00
  ];

  class StillwaterAudio {
    constructor() {
      this.ctx = null;
      this.sandboxMuted = false;
      this.boredom = 0; // 0 = bright/vivid, 1 = completely dull/silent
      this.lastPluckAt = 0;

      // Brown noise focus state
      this.noiseActive = false;
      this.noiseSource = null;
      this.noiseGain = null;
      this.noiseFilter = null;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () {});
      }
      return this.ctx;
    }

    setBoredom(b) {
      this.boredom = Math.max(0, Math.min(1, b));
    }

    setSandboxMuted(muted) {
      this.sandboxMuted = Boolean(muted);
    }

    /**
     * Gentle velocity-reactive tactile chime during fluid interaction.
     * Progressively low-passes, lowers pitch, and fades out completely by boredom >= 0.72.
     */
    playFluidPluck(intensity, normX) {
      if (this.sandboxMuted) return;
      if (this.boredom >= 0.72) return;

      const nowMs = performance.now();
      // Gradually throttle chime rate as stimulation drains
      const minGap = 95 + this.boredom * 340;
      if (nowMs - this.lastPluckAt < minGap) return;
      this.lastPluckAt = nowMs;

      const ctx = this.ensureContext();
      if (!ctx) return;

      const stim = Math.max(0, 1 - this.boredom / 0.72);
      const t0 = ctx.currentTime;

      // Pick note based on horizontal cursor position, drifting downward as boredom increases
      const maxIndex = Math.max(2, Math.floor((PENTATONIC.length - 1) * (0.45 + 0.55 * stim)));
      const idx = Math.max(0, Math.min(maxIndex, Math.floor((normX || 0.5) * (maxIndex + 1))));
      const baseFreq = PENTATONIC[idx] * (0.88 + 0.12 * stim);

      const osc = ctx.createOscillator();
      const overtone = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, t0);

      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(baseFreq * 2, t0);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.setValueAtTime(0.14 * stim * stim, t0);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(320 + stim * 3600, t0);
      filter.Q.setValueAtTime(1.2, t0);

      const amp = Math.min(0.12, (0.025 + Math.min(1, intensity || 0.4) * 0.065) * stim * stim);
      const decay = 0.24 + stim * 0.55;

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);

      osc.connect(filter);
      overtone.connect(overtoneGain);
      overtoneGain.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(t0);
      overtone.start(t0);
      osc.stop(t0 + decay + 0.03);
      overtone.stop(t0 + decay + 0.03);
    }

    /**
     * Sparkly chord shimmer when user hits "Burst" or dissolves distracting links.
     */
    playBurstChord() {
      if (this.sandboxMuted || this.boredom > 0.55) return;
      const ctx = this.ensureContext();
      if (!ctx) return;

      const stim = Math.max(0, 1 - this.boredom / 0.55);
      const notes = [329.63, 392.00, 523.25, 659.25];
      const base = ctx.currentTime;

      notes.forEach(function (freq, i) {
        const t0 = base + i * 0.035;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);

        const peak = 0.045 * stim;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.65);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.7);
      });
    }

    /**
     * Toggle warm brown noise for the 5-minute focus sprint.
     */
    toggleFocusNoise(enable) {
      const wantOn = typeof enable === 'boolean' ? enable : !this.noiseActive;
      if (wantOn === this.noiseActive) return this.noiseActive;

      if (wantOn) {
        const ctx = this.ensureContext();
        if (!ctx) return false;

        // Generate 4 seconds of smooth brownian noise
        const sampleRate = ctx.sampleRate;
        const length = sampleRate * 4;
        const buffer = ctx.createBuffer(2, length, sampleRate);

        for (let ch = 0; ch < 2; ch++) {
          const data = buffer.getChannelData(ch);
          let lastOut = 0.0;
          for (let i = 0; i < length; i++) {
            const white = Math.random() * 2 - 1;
            lastOut = (lastOut + 0.022 * white) / 1.022;
            data[i] = lastOut * 3.1;
          }
          // Crossfade edges for seamless loop
          const fadeSamples = Math.floor(sampleRate * 0.08);
          for (let i = 0; i < fadeSamples; i++) {
            const w = i / fadeSamples;
            const endIdx = length - fadeSamples + i;
            data[i] = data[i] * w + data[endIdx] * (1 - w);
          }
        }

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(420, ctx.currentTime);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 1.2);

        source.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        source.start();

        this.noiseSource = source;
        this.noiseFilter = filter;
        this.noiseGain = gain;
        this.noiseActive = true;
      } else {
        this.stopFocusNoise();
      }
      return this.noiseActive;
    }

    stopFocusNoise() {
      if (!this.noiseActive) return;
      this.noiseActive = false;
      const src = this.noiseSource;
      const gain = this.noiseGain;
      this.noiseSource = null;
      this.noiseGain = null;
      this.noiseFilter = null;

      if (this.ctx && gain && src) {
        const t0 = this.ctx.currentTime;
        try {
          gain.gain.cancelScheduledValues(t0);
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), t0);
          gain.gain.linearRampToValueAtTime(0.0001, t0 + 0.45);
          setTimeout(function () {
            try { src.stop(); } catch (e) {}
          }, 520);
        } catch (e) {
          try { src.stop(); } catch (err) {}
        }
      }
    }

    /**
     * Warm acoustic singing-bowl chime when the 5-minute sprint finishes.
     */
    playCompletionChime() {
      const ctx = this.ensureContext();
      if (!ctx) return;

      const freqs = [392.00, 493.88, 587.33, 783.99]; // G major warm lift
      const base = ctx.currentTime;

      freqs.forEach(function (f, i) {
        const t0 = base + i * 0.11;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, t0);

        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.085, t0 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.1);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 2.2);
      });
    }
  }

  global.StillwaterAudio = StillwaterAudio;
})(window);
