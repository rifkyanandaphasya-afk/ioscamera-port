/**
 * Enhanced Steady.kt port with:
 * - iOS 13+ Safari DeviceMotionEvent / DeviceOrientationEvent permission handling
 * - Gyroscope angular velocity tracking (motion rad/s) for smart steady-shot shutter gate
 * - Tilt / roll & pitch estimation for real-time horizon level overlay
 * - High-pass damped EIS compensation vector (offsetX, offsetY, compRollDeg) for live preview
 *   and canvas video recording stabilization.
 */

export interface SteadySnapshot {
  available: boolean;
  orientationAvailable: boolean;
  permissionState: 'unknown' | 'granted' | 'denied';
  motion: number; // smoothed rad/s
  isCalm: boolean;
  rollDeg: number; // device roll angle in degrees (-90..90)
  pitchDeg: number; // device pitch angle in degrees
  isLevel: boolean;
  eisOffsetX: number; // normalized shift (-1..1), scaled to pixels by consumer
  eisOffsetY: number;
  eisRollDeg: number; // counter-rotation degrees (-3.5..3.5)
}

type SteadyListener = (snap: SteadySnapshot) => void;

type PermissionCtor = {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

export class SteadyMonitor {
  motion = 0;
  available = false;
  orientationAvailable = false;
  permissionState: 'unknown' | 'granted' | 'denied' = 'unknown';

  rollDeg = 0;
  pitchDeg = 0;

  // High-frequency jitter compensation state (spring-damped back to 0)
  private compX = 0;
  private compY = 0;
  private compRoll = 0;
  private lastMotionTs = 0;

  get eisOffsetX(): number {
    return this.compX;
  }
  get eisOffsetY(): number {
    return this.compY;
  }
  get eisRollDeg(): number {
    return this.compRoll;
  }

  private motionListener: ((e: DeviceMotionEvent) => void) | null = null;
  private orientListener: ((e: DeviceOrientationEvent) => void) | null = null;
  private subscribers = new Set<SteadyListener>();
  private lastEmitTs = 0;

  async requestPermission(): Promise<'granted' | 'denied'> {
    if (typeof window === 'undefined') return 'denied';
    let result: 'granted' | 'denied' = 'granted';

    const dm = window.DeviceMotionEvent as unknown as PermissionCtor | undefined;
    if (dm && typeof dm.requestPermission === 'function') {
      try {
        result = await dm.requestPermission();
      } catch {
        result = 'denied';
      }
    }

    const doEvt = window.DeviceOrientationEvent as unknown as PermissionCtor | undefined;
    if (result === 'granted' && doEvt && typeof doEvt.requestPermission === 'function') {
      try {
        await doEvt.requestPermission();
      } catch {
        // non-fatal; gravity fallback still works
      }
    }

    this.permissionState = result;
    if (result === 'granted') {
      this.start();
    }
    this.emit(true);
    return result;
  }

  needsPermissionGesture(): boolean {
    if (typeof window === 'undefined') return false;
    const dm = window.DeviceMotionEvent as unknown as PermissionCtor | undefined;
    return Boolean(dm && typeof dm.requestPermission === 'function' && this.permissionState === 'unknown');
  }

  subscribe(fn: SteadyListener): () => void {
    this.subscribers.add(fn);
    fn(this.getSnapshot());
    return () => {
      this.subscribers.delete(fn);
    };
  }

  getSnapshot(): SteadySnapshot {
    const isCalm = this.motion < 0.14;
    const isLevel = Math.abs(this.rollDeg) <= 1.4;
    return {
      available: this.available,
      orientationAvailable: this.orientationAvailable,
      permissionState: this.permissionState,
      motion: this.motion,
      isCalm,
      rollDeg: this.rollDeg,
      pitchDeg: this.pitchDeg,
      isLevel,
      eisOffsetX: this.compX,
      eisOffsetY: this.compY,
      eisRollDeg: this.compRoll,
    };
  }

  private emit(force = false): void {
    if (this.subscribers.size === 0) return;
    const now = performance.now();
    if (!force && now - this.lastEmitTs < 32) return; // ~30 Hz UI update
    this.lastEmitTs = now;
    const snap = this.getSnapshot();
    this.subscribers.forEach((fn) => fn(snap));
  }

  start(): void {
    if (typeof window === 'undefined') return;

    if (!this.motionListener && 'DeviceMotionEvent' in window) {
      this.motionListener = (e: DeviceMotionEvent) => {
        const now = performance.now();
        const dt = this.lastMotionTs > 0 ? Math.min(0.08, (now - this.lastMotionTs) / 1000) : 0.016;
        this.lastMotionTs = now;

        const rr = e.rotationRate;
        const ag = e.accelerationIncludingGravity;

        if (rr && (rr.alpha != null || rr.beta != null || rr.gamma != null)) {
          this.available = true;
          this.permissionState = 'granted';
          const degToRad = Math.PI / 180;
          const ra = (rr.alpha ?? 0) * degToRad; // pitch/yaw
          const rb = (rr.beta ?? 0) * degToRad;
          const rg = (rr.gamma ?? 0) * degToRad; // roll

          const mag = Math.sqrt(ra * ra + rb * rb + rg * rg);
          this.motion = this.motion * 0.72 + mag * 0.28;

          // Integrate small tremor into counter-motion offset with exponential return-to-center
          // (high-pass EIS stabilization so intentional pans smoothly follow)
          const damp = Math.exp(-dt * 4.8);
          this.compX = Math.max(-1, Math.min(1, this.compX * damp + rb * dt * 2.2));
          this.compY = Math.max(-1, Math.min(1, this.compY * damp - ra * dt * 2.2));
          this.compRoll = Math.max(-3.5, Math.min(3.5, this.compRoll * damp - (rr.gamma ?? 0) * dt * 0.45));
        } else if (e.acceleration && (e.acceleration.x != null || e.acceleration.y != null)) {
          this.available = true;
          const ax = e.acceleration.x ?? 0;
          const ay = e.acceleration.y ?? 0;
          const az = e.acceleration.z ?? 0;
          const mag = Math.sqrt(ax * ax + ay * ay + az * az) * 0.12;
          this.motion = this.motion * 0.75 + mag * 0.25;
        }

        // Fallback roll estimation from gravity vector if DeviceOrientation hasn't reported
        if (!this.orientationAvailable && ag && ag.x != null && ag.y != null) {
          const roll = (Math.atan2(ag.x, Math.max(0.01, -ag.y)) * 180) / Math.PI;
          const clamped = Math.max(-90, Math.min(90, roll));
          this.rollDeg = this.rollDeg * 0.8 + clamped * 0.2;
        }

        this.emit();
      };

      try {
        window.addEventListener('devicemotion', this.motionListener);
      } catch {
        this.available = false;
      }
    }

    if (!this.orientListener && 'DeviceOrientationEvent' in window) {
      this.orientListener = (e: DeviceOrientationEvent) => {
        if (e.gamma == null && e.beta == null) return;
        this.orientationAvailable = true;
        this.available = true;
        this.permissionState = 'granted';

        // Adjust roll smoothly when device is held upright (portrait) vs flat
        const gamma = e.gamma ?? 0;
        const beta = e.beta ?? 0;
        const rawRoll = Math.max(-90, Math.min(90, gamma));
        this.rollDeg = this.rollDeg * 0.78 + rawRoll * 0.22;
        this.pitchDeg = this.pitchDeg * 0.78 + (beta - 90) * 0.22;
        this.emit();
      };

      try {
        window.addEventListener('deviceorientation', this.orientListener);
      } catch {
        this.orientationAvailable = false;
      }
    }
  }

  stop(): void {
    if (this.motionListener) {
      window.removeEventListener('devicemotion', this.motionListener);
      this.motionListener = null;
    }
    if (this.orientListener) {
      window.removeEventListener('deviceorientation', this.orientListener);
      this.orientListener = null;
    }
  }

  whenSteady(maxMs: number, enabled: boolean): Promise<void> {
    if (!enabled || !this.available || maxMs <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const t0 = performance.now();
      let calmSince = -1;

      const tick = () => {
        const now = performance.now();
        if (this.motion < 0.14) {
          if (calmSince < 0) calmSince = now;
        } else {
          calmSince = -1;
        }
        if ((calmSince >= 0 && now - calmSince >= 100) || now - t0 >= maxMs) {
          resolve();
        } else {
          window.setTimeout(tick, 25);
        }
      };
      tick();
    });
  }
}
