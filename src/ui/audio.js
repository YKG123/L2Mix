// Plays the emulated sound hardware through Web Audio, one game frame at a time.
import { SoundMixer } from '../emu/mixer.js';

export class AudioOut {
  constructor() {
    this.ctx = null; this.mixer = null; this.gain = null;
    this.nextTime = 0; this.lastT = null;
    this.muted = localStorage.getItem('l2mix-muted') === '1';
  }
  // Must be called from a user gesture (browsers only allow audio after one).
  ensure(machine) {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.muted ? 0 : 0.8;
      this.gain.connect(this.ctx.destination);
      this.mixer = new SoundMixer(this.ctx.sampleRate);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (machine) machine.sound.logEnabled = true;
  }
  setMuted(m) {
    this.muted = m; localStorage.setItem('l2mix-muted', m ? '1' : '0');
    if (this.gain) this.gain.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.02);
  }
  // Call after the emulator ran (or jumped). play=false: catch up silently.
  frame(machine, play) {
    const log = machine.sound.takeLog();
    if (!this.mixer) { this.lastT = machine.t; return; }
    const t = machine.t;
    if (!play || this.lastT === null || t < this.lastT || t - this.lastT > 300000) {
      this.mixer.resync(machine); this.lastT = t; return;
    }
    if (t === this.lastT) return;
    const buf = this.mixer.render(log, this.lastT, t);
    this.lastT = t;
    if (!buf.length || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (this.nextTime < now + 0.015) this.nextTime = now + 0.05;  // underrun: leave a little headroom
    if (this.nextTime > now + 0.2) return;                        // too far ahead (lagging the picture): drop this chunk
    const b = this.ctx.createBuffer(1, buf.length, this.ctx.sampleRate);
    b.copyToChannel(buf, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = b; src.connect(this.gain); src.start(this.nextTime);
    this.nextTime += buf.length / this.ctx.sampleRate;
  }
}
