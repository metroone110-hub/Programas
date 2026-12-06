/**
 * Real-time audio and speech synthesizer for the CROU Wave-style turnstile scanner.
 * Uses Web Audio API (zero external audio file dependency) and SpeechSynthesis.
 */

class SoundSynthesizer {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Prime and unlock Web Audio on iOS Safari user gesture
   */
  public unlockAudio(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    } catch {
      // Ignore
    }
  }

  /**
   * Authentic iPhone crystal "Cline" chime 🔔 (Apple Pay / iOS confirmation style)
   * High-definition multi-harmonic glass bell chime with exponential crystal decay.
   */
  public playSuccessBeep(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;

      // Note 1: Initiation soft glass chime (E6 ~ 1318.5 Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(1318.5, now);
      gain1.gain.setValueAtTime(0, now);
      gain1.gain.linearRampToValueAtTime(0.40, now + 0.006);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.3);

      // Note 2: Main bright crystal chime ("Cline! 🔔" - C7 ~ 2093.0 Hz)
      const tMain = now + 0.065;
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(2093.0, tMain);
      gain2.gain.setValueAtTime(0, tMain);
      gain2.gain.linearRampToValueAtTime(0.55, tMain + 0.005);
      gain2.gain.exponentialRampToValueAtTime(0.0001, tMain + 0.75);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(tMain);
      osc2.stop(tMain + 0.78);

      // Note 3: Shimmer crystal harmonic overtone (C8 ~ 4186.0 Hz)
      const osc3 = ctx.createOscillator();
      const gain3 = ctx.createGain();
      osc3.type = 'sine';
      osc3.frequency.setValueAtTime(4186.0, tMain);
      gain3.gain.setValueAtTime(0, tMain);
      gain3.gain.linearRampToValueAtTime(0.18, tMain + 0.004);
      gain3.gain.exponentialRampToValueAtTime(0.0001, tMain + 0.48);
      osc3.connect(gain3);
      gain3.connect(ctx.destination);
      osc3.start(tMain);
      osc3.stop(tMain + 0.50);

      // Note 4: Warm mid bell resonance (G6 ~ 1567.98 Hz)
      const osc4 = ctx.createOscillator();
      const gain4 = ctx.createGain();
      osc4.type = 'sine';
      osc4.frequency.setValueAtTime(1567.98, tMain);
      gain4.gain.setValueAtTime(0, tMain);
      gain4.gain.linearRampToValueAtTime(0.22, tMain + 0.005);
      gain4.gain.exponentialRampToValueAtTime(0.0001, tMain + 0.58);
      osc4.connect(gain4);
      gain4.connect(ctx.destination);
      osc4.start(tMain);
      osc4.stop(tMain + 0.60);

      // Note 5: High sparkle harmonic (E8 ~ 5274.0 Hz)
      const osc5 = ctx.createOscillator();
      const gain5 = ctx.createGain();
      osc5.type = 'sine';
      osc5.frequency.setValueAtTime(5274.0, tMain);
      gain5.gain.setValueAtTime(0, tMain);
      gain5.gain.linearRampToValueAtTime(0.09, tMain + 0.004);
      gain5.gain.exponentialRampToValueAtTime(0.0001, tMain + 0.35);
      osc5.connect(gain5);
      gain5.connect(ctx.destination);
      osc5.start(tMain);
      osc5.stop(tMain + 0.38);

      // Apple Taptic style haptic feedback
      if (typeof window !== 'undefined' && typeof (window as any).haptic === 'function') {
        (window as any).haptic(35);
      } else if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([40, 25, 50]);
      }
    } catch {
      // Audio fallback silent
    }
  }

  /**
   * Low discordant buzzer (220Hz -> 140Hz) for fraud or invalid ticket
   */
  public playFraudBeep(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const now = ctx.currentTime;

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.setValueAtTime(160, now + 0.12);
      osc.frequency.setValueAtTime(130, now + 0.24);

      gain.gain.setValueAtTime(0.4, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.4);

      // Heavy haptic vibration for alert
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([150, 80, 150, 80, 200]);
      }
    } catch {
      // Audio fallback silent
    }
  }

  /**
   * French voice announcement using browser speech synthesis
   */
  public speak(text: string): void {
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel(); // Stop ongoing speech

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'fr-FR';
      utterance.rate = 1.1; // energetic and brisk
      utterance.pitch = 1.05;

      // Prefer French voice if available
      const voices = window.speechSynthesis.getVoices();
      const frVoice = voices.find(v => v.lang.startsWith('fr'));
      if (frVoice) {
        utterance.voice = frVoice;
      }

      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore speech errors
    }
  }

  private noiseBuffer: AudioBuffer | null = null;

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.035);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  /**
   * Crisp iOS/smartphone keyboard tap with subtle melodic key resonance per digit
   */
  public playKeypadTap(digit?: string): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;

      // 1. Crisp mechanical/glass key transient (filtered micro noise)
      const noise = ctx.createBufferSource();
      noise.buffer = this.getNoiseBuffer(ctx);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1950, now);
      filter.Q.setValueAtTime(1.6, now);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.32, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);

      noise.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.026);

      // 2. Subtle warm rounded body click + gentle key pitch per digit
      const digitPitches: Record<string, number> = {
        '1': 523.25,
        '2': 587.33,
        '3': 659.25,
        '4': 698.46,
        '5': 783.99,
        '6': 880.0,
        '7': 987.77,
        '8': 1046.5,
        '9': 1174.66,
        '0': 493.88,
      };
      const toneFreq = (digit && digitPitches[digit]) || 659.25;

      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(190, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(85, now + 0.024);

      bodyGain.gain.setValueAtTime(0.24, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);

      bodyOsc.connect(bodyGain);
      bodyGain.connect(ctx.destination);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.028);

      // 3. Soft resonant key chime
      const chimeOsc = ctx.createOscillator();
      const chimeGain = ctx.createGain();
      chimeOsc.type = 'sine';
      chimeOsc.frequency.setValueAtTime(toneFreq, now);
      chimeGain.gain.setValueAtTime(0.085, now);
      chimeGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);

      chimeOsc.connect(chimeGain);
      chimeGain.connect(ctx.destination);
      chimeOsc.start(now);
      chimeOsc.stop(now + 0.06);
    } catch {
      // Ignore audio errors
    }
  }

  /**
   * Softer, slightly lower key tap for backspace / delete
   */
  public playKeypadBackspace(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;

      const noise = ctx.createBufferSource();
      noise.buffer = this.getNoiseBuffer(ctx);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1250, now);
      filter.Q.setValueAtTime(1.4, now);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.24, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);

      noise.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.025);

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(380, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.032);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.038);
    } catch {
      // Ignore
    }
  }

  /**
   * Subtle double ascending chime on PIN unlock / setup confirmation
   */
  public playPinSuccess(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const notes = [880, 1174.66];
      notes.forEach((freq, idx) => {
        const t = now + idx * 0.065;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.16, t + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.2);
      });
    } catch {
      // Ignore
    }
  }

  /**
   * Short, polite double thud on wrong PIN
   */
  public playPinError(): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      [0, 0.095].forEach((offset, idx) => {
        const t = now + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(idx === 0 ? 220 : 165, t);
        osc.frequency.exponentialRampToValueAtTime(110, t + 0.075);
        gain.gain.setValueAtTime(0.22, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.09);
      });
    } catch {
      // Ignore
    }
  }
}

export const soundSynthesizer = new SoundSynthesizer();

// Automatically prime and unlock audio on first user touch anywhere in iOS / Android
if (typeof window !== 'undefined') {
  const unlock = () => {
    soundSynthesizer.unlockAudio();
  };
  window.addEventListener('touchstart', unlock, { passive: true, once: true });
  window.addEventListener('pointerdown', unlock, { passive: true, once: true });
  window.addEventListener('click', unlock, { passive: true, once: true });
}
