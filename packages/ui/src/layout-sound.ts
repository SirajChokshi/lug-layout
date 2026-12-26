import { STUD_LDU, type IEditor, type ITrainPlay, type PlaySnapshot } from "@brr/client";

const SOUND_KEY = "brr.sound";
const CLICK_NOISE_SECONDS = 0.04;
const CLICK_BAND_HZ = 2600;
const CLICK_NOISE_GAIN = 0.32;
const CLICK_TONE_FROM_HZ = 1700;
const CLICK_TONE_TO_HZ = 700;
const CLICK_TONE_SECONDS = 0.06;
const CLICK_TONE_GAIN = 0.14;
const SILENCE = 0.0001;
const RUMBLE_SECONDS = 1;
const RUMBLE_FADE_SECONDS = 0.3;
const RUMBLE_CUTOFF_HZ = 420;
const RUMBLE_GAIN = 0.22;
const WHEEL_BAND_HZ = 1400;
const WHEEL_GAIN = 0.16;
const WHEEL_PAIR_SECONDS = 0.09;
const WHEEL_SPACING_LDU = 16 * STUD_LDU;
const SCHEDULE_AHEAD_SECONDS = 0.25;
const SCHEDULE_EVERY_MS = 100;
const MOVING_LDU_PER_S = 1;

export interface SoundState {
  readonly on: boolean;
  readonly joins: number;
  readonly train: number;
}

function readSoundOn(): boolean {
  try {
    return globalThis.localStorage?.getItem(SOUND_KEY) === "on";
  } catch {
    return false;
  }
}

function saveSoundOn(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {
    return;
  }
}

function noiseBuffer(context: AudioContext, seconds: number, decay: boolean): AudioBuffer {
  const length = Math.ceil(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const fade = decay ? (1 - i / length) ** 3 : 1;
    data[i] = (Math.random() * 2 - 1) * fade;
  }
  return buffer;
}

function fastestTrain(snapshot: PlaySnapshot): number {
  if (snapshot.status !== "running") return 0;
  let fastest = 0;
  for (const train of snapshot.trains) fastest = Math.max(fastest, Math.abs(train.speedLduPerS));
  return fastest;
}

export class LayoutSound {
  private state: SoundState = { on: readSoundOn(), joins: 0, train: 0 };
  private readonly listeners = new Set<() => void>();
  private context: AudioContext | null = null;
  private click: AudioBuffer | null = null;
  private rumbleSource: AudioBufferSourceNode | null = null;
  private rumble: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private wheel: AudioBuffer | null = null;
  private wheelTimer: ReturnType<typeof setInterval> | null = null;
  private nextWheelAt = 0;
  private speed = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): SoundState => this.state;

  setOn(on: boolean): void {
    if (on === this.state.on) return;
    saveSoundOn(on);
    this.publish({ ...this.state, on });
    if (on) {
      this.ready();
      this.followTrain();
    } else {
      this.stopTrain();
      void this.context?.suspend();
    }
  }

  wake = (): void => {
    if (this.state.on && this.context?.state !== "running") {
      this.ready();
      this.followTrain();
    }
  };

  join(): void {
    const context = this.ready();
    if (!context) return;
    this.click ??= noiseBuffer(context, CLICK_NOISE_SECONDS, true);
    this.burst(context, this.click, CLICK_BAND_HZ, CLICK_NOISE_GAIN, context.currentTime);
    const start = context.currentTime;
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.type = "triangle";
    tone.frequency.setValueAtTime(CLICK_TONE_FROM_HZ, start);
    tone.frequency.exponentialRampToValueAtTime(CLICK_TONE_TO_HZ, start + CLICK_TONE_SECONDS);
    gain.gain.setValueAtTime(CLICK_TONE_GAIN, start);
    gain.gain.exponentialRampToValueAtTime(SILENCE, start + CLICK_TONE_SECONDS);
    tone.connect(gain).connect(context.destination);
    tone.start(start);
    tone.stop(start + CLICK_TONE_SECONDS);
    this.publish({ ...this.state, joins: this.state.joins + 1 });
  }

  train(snapshot: PlaySnapshot): void {
    this.speed = fastestTrain(snapshot);
    this.followTrain();
  }

  dispose(): void {
    this.stopTrain();
    void this.context?.close();
    this.context = null;
    this.click = null;
    this.wheel = null;
  }

  private publish(next: SoundState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private ready(): AudioContext | null {
    if (!this.state.on || typeof AudioContext === "undefined") return null;
    this.context ??= new AudioContext();
    if (this.context.state !== "running" && this.context.state !== "closed") {
      void this.context.resume();
    }
    return this.context;
  }

  private burst(
    context: AudioContext,
    buffer: AudioBuffer,
    hz: number,
    level: number,
    at: number,
  ): void {
    const source = context.createBufferSource();
    source.buffer = buffer;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = hz;
    const gain = context.createGain();
    gain.gain.value = level;
    source.connect(band).connect(gain).connect(context.destination);
    source.start(at);
  }

  private followTrain(): void {
    if (!this.state.on || this.speed < MOVING_LDU_PER_S) {
      this.stopTrain();
      return;
    }
    const context = this.ready();
    if (!context) return;
    if (this.rumble === null) {
      const source = context.createBufferSource();
      source.buffer = noiseBuffer(context, RUMBLE_SECONDS, false);
      source.loop = true;
      const filter = context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = RUMBLE_CUTOFF_HZ;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(filter).connect(gain).connect(context.destination);
      source.start();
      this.rumbleSource = source;
      this.rumble = gain;
      this.rumbleFilter = filter;
      this.wheel ??= noiseBuffer(context, CLICK_NOISE_SECONDS, true);
      this.nextWheelAt = context.currentTime + 0.05;
      this.wheelTimer = setInterval(() => this.scheduleWheels(), SCHEDULE_EVERY_MS);
      this.publish({ ...this.state, train: this.state.train + 1 });
    }
    const pace = Math.min(1, this.speed / (WHEEL_SPACING_LDU * 2));
    this.rumble.gain.setTargetAtTime(RUMBLE_GAIN * (0.35 + 0.65 * pace), context.currentTime, 0.1);
    this.rumbleFilter?.frequency.setTargetAtTime(
      RUMBLE_CUTOFF_HZ * (0.6 + 0.8 * pace),
      context.currentTime,
      0.1,
    );
  }

  private scheduleWheels(): void {
    const context = this.context;
    const wheel = this.wheel;
    if (!context || !wheel || this.speed < MOVING_LDU_PER_S) return;
    const every = WHEEL_SPACING_LDU / this.speed;
    if (this.nextWheelAt < context.currentTime) this.nextWheelAt = context.currentTime;
    while (this.nextWheelAt < context.currentTime + SCHEDULE_AHEAD_SECONDS) {
      this.burst(context, wheel, WHEEL_BAND_HZ, WHEEL_GAIN, this.nextWheelAt);
      this.burst(
        context,
        wheel,
        WHEEL_BAND_HZ,
        WHEEL_GAIN * 0.7,
        this.nextWheelAt + WHEEL_PAIR_SECONDS,
      );
      this.nextWheelAt += every;
    }
  }

  private stopTrain(): void {
    if (this.wheelTimer !== null) clearInterval(this.wheelTimer);
    this.wheelTimer = null;
    if (this.rumble && this.rumbleSource && this.context) {
      this.rumble.gain.setTargetAtTime(0, this.context.currentTime, 0.05);
      this.rumbleSource.stop(this.context.currentTime + RUMBLE_FADE_SECONDS);
    }
    this.rumbleSource = null;
    this.rumble = null;
    this.rumbleFilter = null;
  }
}

export function attachLayoutSound(
  sound: LayoutSound,
  editor: IEditor,
  play: ITrainPlay,
): () => void {
  let seen = editor.snapshot().joinSerial;
  const onEditor = (): void => {
    const serial = editor.snapshot().joinSerial;
    if (serial === seen) return;
    seen = serial;
    sound.join();
  };
  const onPlay = (): void => sound.train(play.snapshot());
  const offEditor = editor.subscribe(onEditor);
  const offPlay = play.subscribe(onPlay);
  window.addEventListener("pointerdown", sound.wake, true);
  window.addEventListener("keydown", sound.wake, true);
  onPlay();
  return () => {
    offEditor();
    offPlay();
    window.removeEventListener("pointerdown", sound.wake, true);
    window.removeEventListener("keydown", sound.wake, true);
    sound.dispose();
  };
}
