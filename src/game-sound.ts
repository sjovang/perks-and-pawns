type Cue = 'move' | 'capture' | 'win' | 'loss' | 'draw';
type Note = readonly [start: number, duration: number, pitch: number, endPitch?: number];

const cues: Record<Cue, readonly Note[]> = {
  move: [[0, .085, 420, 295]],
  capture: [[0, .13, 195, 85], [.018, .078, 675, 320]],
  win: [[0, .095, 392], [.085, .11, 523], [.18, .22, 659], [.18, .19, 784]],
  loss: [[0, .13, 330], [.115, .15, 262], [.25, .19, 196]],
  draw: [[0, .11, 330], [.1, .21, 392], [.1, .19, 494]],
};

export class GameSound {
  private audio?: AudioContext;
  private volume?: GainNode;
  private unavailable = false;

  constructor(private enabled: boolean) {}

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (this.audio && this.volume) this.volume.gain.setValueAtTime(enabled ? 1 : 0, this.audio.currentTime);
  }

  unlock() {
    if (!this.enabled || this.unavailable || typeof AudioContext === 'undefined') return;
    try {
      if (!this.audio) {
        this.audio = new AudioContext();
        this.volume = this.audio.createGain();
        this.volume.connect(this.audio.destination);
      }
      if (this.audio.state !== 'running') {
        void this.audio.resume().catch(error => console.warn('Could not start game audio', error));
      }
    } catch (error) {
      this.unavailable = true;
      console.warn('Game audio is unavailable', error);
    }
  }

  play(cue: Cue, delay = 0) {
    const { audio, volume } = this;
    if (!this.enabled || !audio || audio.state !== 'running' || !volume || document.hidden) return;
    const start = audio.currentTime + delay;
    for (const [offset, duration, pitch, endPitch] of cues[cue]) {
      const at = start + offset;
      const oscillator = audio.createOscillator();
      const envelope = audio.createGain();
      oscillator.type = cue === 'capture' ? 'triangle' : 'sine';
      oscillator.frequency.setValueAtTime(pitch, at);
      if (endPitch) oscillator.frequency.exponentialRampToValueAtTime(endPitch, at + duration);
      envelope.gain.setValueAtTime(.001, at);
      envelope.gain.exponentialRampToValueAtTime(cue === 'move' ? .055 : .1, at + .009);
      envelope.gain.exponentialRampToValueAtTime(.001, at + duration);
      oscillator.connect(envelope);
      envelope.connect(volume);
      oscillator.addEventListener('ended', () => { oscillator.disconnect(); envelope.disconnect(); }, { once: true });
      oscillator.start(at);
      oscillator.stop(at + duration);
    }
  }
}
