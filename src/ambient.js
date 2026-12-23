// Procedural ambience in the slowroads spirit: soft wind through the
// valley, birdsong by day, crickets at night. All synthesised with
// WebAudio (no assets), created lazily after a user gesture, following
// the same mute as the car sound.

export class AmbientAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.day = 1; // 0 night .. 1 day
    this._birdAt = 0;
    this._cricketAt = 0;
  }

  start() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // looping noise buffer shared by wind layers
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // pinkish: leaky integrator over white noise
      const white = Math.random() * 2 - 1;
      last = last * 0.96 + white * 0.04;
      data[i] = last * 6;
    }
    const noise = () => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = 0.7 + Math.random() * 0.5;
      return src;
    };

    // wind: lowpassed noise, slow LFO on gain + filter (gusts)
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.05;
    const windLp = ctx.createBiquadFilter();
    windLp.type = "lowpass";
    windLp.frequency.value = 420;
    noise().connect(windLp).connect(this.windGain).connect(this.master);
    const gust = ctx.createOscillator();
    gust.frequency.value = 0.07;
    const gustAmt = ctx.createGain();
    gustAmt.gain.value = 0.025;
    gust.connect(gustAmt).connect(this.windGain.gain);
    gust.start();
    const gust2 = ctx.createOscillator();
    gust2.frequency.value = 0.013;
    const gust2Amt = ctx.createGain();
    gust2Amt.gain.value = 160;
    gust2.connect(gust2Amt).connect(windLp.frequency);
    gust2.start();

    // high leaf-rustle layer, quieter, bandpassed
    this.leafGain = ctx.createGain();
    this.leafGain.gain.value = 0.012;
    const leafBp = ctx.createBiquadFilter();
    leafBp.type = "bandpass";
    leafBp.frequency.value = 5200;
    leafBp.Q.value = 0.6;
    noise().connect(leafBp).connect(this.leafGain).connect(this.master);
  }

  // one birdsong phrase: a few descending chirps with vibrato
  _bird() {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.05;
    const pan = ctx.createStereoPanner
      ? ctx.createStereoPanner()
      : ctx.createGain();
    if (pan.pan) pan.pan.value = Math.random() * 1.6 - 0.8;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.connect(pan).connect(this.master);
    const base = 2600 + Math.random() * 1600;
    const notes = 2 + Math.floor(Math.random() * 4);
    let t = t0;
    for (let i = 0; i < notes; i++) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      const f = base * (0.9 + Math.random() * 0.35);
      osc.frequency.setValueAtTime(f * 1.25, t);
      osc.frequency.exponentialRampToValueAtTime(f, t + 0.07);
      osc.frequency.exponentialRampToValueAtTime(f * 0.82, t + 0.14);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0, t);
      ng.gain.linearRampToValueAtTime(0.035, t + 0.02);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(ng).connect(g);
      osc.start(t);
      osc.stop(t + 0.2);
      t += 0.16 + Math.random() * 0.14;
    }
    g.gain.value = 1;
  }

  // crickets: short high pulses in a loose rhythm
  _cricket() {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.05;
    const pan = ctx.createStereoPanner
      ? ctx.createStereoPanner()
      : ctx.createGain();
    if (pan.pan) pan.pan.value = Math.random() * 1.8 - 0.9;
    pan.connect(this.master);
    const f = 4200 + Math.random() * 600;
    const pulses = 6 + Math.floor(Math.random() * 10);
    for (let i = 0; i < pulses; i++) {
      const t = t0 + i * 0.09;
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.012, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      osc.connect(g).connect(pan);
      osc.start(t);
      osc.stop(t + 0.07);
    }
  }

  // day: 0 night .. 1 day; speed: m/s (wind rises a little with motion)
  update(day, speed = 0) {
    if (!this.ctx) return;
    this.day = day;
    const t = this.ctx.currentTime;
    const target = this.muted ? 0 : 0.9;
    this.master.gain.setTargetAtTime(target, t, 0.6);
    if (this.windGain)
      this.windGain.gain.setTargetAtTime(
        0.04 + Math.min(0.05, speed * 0.0012) + (1 - day) * 0.012,
        t, 1.2,
      );
    if (this.leafGain)
      this.leafGain.gain.setTargetAtTime(0.004 + day * 0.01, t, 1.2);
    if (this.muted) return;
    const now = performance.now() / 1000;
    if (day > 0.35 && now >= this._birdAt) {
      this._bird();
      this._birdAt = now + 2.5 + Math.random() * 7 / Math.max(0.2, day);
    }
    if (day < 0.45 && now >= this._cricketAt) {
      this._cricket();
      this._cricketAt = now + 1.5 + Math.random() * 4;
    }
  }
}
