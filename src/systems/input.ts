// Keyboard, mouse (pointer lock or drag-to-look fallback) and touch controls behind one action map.

export type Action =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'sprint'
  | 'crouch'
  | 'jump'
  | 'interact'
  | 'blink'
  | 'flashlight'
  | 'item'
  | 'map'
  | 'pause';

const KEYS: Record<Action, string[]> = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouch: ['KeyC'],
  jump: ['Space'],
  interact: ['KeyE'],
  blink: ['KeyF'],
  flashlight: ['KeyQ'],
  item: ['KeyG'],
  map: ['KeyM', 'Tab'],
  pause: ['KeyP', 'Escape'],
};

export class Input {
  private held = new Set<string>();
  private edge = new Set<string>();
  private touchHeld = new Set<Action>();
  private touchEdge = new Set<Action>();
  private lookX = 0;
  private lookY = 0;
  private dragging = false;
  readonly isTouch: boolean;
  locked = false;
  /** True when the browser/frame refused pointer lock: look by dragging instead. */
  dragLook = false;
  enabled = false;
  joy = { x: 0, y: 0 };
  onLockChange: (locked: boolean) => void = () => {};

  constructor(private surface: HTMLElement) {
    this.isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!this.held.has(e.code)) this.edge.add(e.code);
      this.held.add(e.code);
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.held.clear());

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.surface;
      this.onLockChange(this.locked);
    });
    document.addEventListener('pointerlockerror', () => {
      this.dragLook = true;
    });

    addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (this.locked || (this.dragLook && this.dragging)) {
        this.lookX += e.movementX;
        this.lookY += e.movementY;
      }
    });
    surface.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (e.button === 2) this.edge.add('Mouse2');
      if (e.button === 0) this.dragging = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.dragging = false;
    });
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private pending: Promise<boolean> | null = null;

  requestLock(): Promise<boolean> {
    if (this.isTouch) return Promise.resolve(false);
    if (this.locked) return Promise.resolve(true);
    // A second request while one is in flight makes some browsers fail both: share the first.
    if (this.pending) return this.pending;
    this.pending = (async () => {
      try {
        const r = this.surface.requestPointerLock() as unknown as Promise<void> | undefined;
        if (r && typeof r.then === 'function') await r;
        return true;
      } catch {
        this.dragLook = true;
        return false;
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  down(a: Action): boolean {
    return KEYS[a].some((k) => this.held.has(k)) || this.touchHeld.has(a);
  }

  pressed(a: Action): boolean {
    if (a === 'flashlight' && this.edge.has('Mouse2')) return true;
    return KEYS[a].some((k) => this.edge.has(k)) || this.touchEdge.has(a);
  }

  /** x = strafe (right +), y = forward (+). */
  axis(): { x: number; y: number } {
    let x = (this.down('right') ? 1 : 0) - (this.down('left') ? 1 : 0) + this.joy.x;
    let y = (this.down('forward') ? 1 : 0) - (this.down('back') ? 1 : 0) + this.joy.y;
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    return { x, y };
  }

  consumeLook(): { dx: number; dy: number } {
    const r = { dx: this.lookX, dy: this.lookY };
    this.lookX = 0;
    this.lookY = 0;
    return r;
  }

  endFrame() {
    this.edge.clear();
    this.touchEdge.clear();
  }

  reset() {
    this.held.clear();
    this.edge.clear();
    this.touchHeld.clear();
    this.touchEdge.clear();
    this.joy.x = this.joy.y = 0;
    this.lookX = this.lookY = 0;
  }

  /** Wire the on-screen touch controls (joystick, look pad, buttons). */
  bindTouch(root: HTMLElement) {
    const stick = root.querySelector<HTMLElement>('[data-stick]')!;
    const knob = root.querySelector<HTMLElement>('[data-knob]')!;
    const pad = root.querySelector<HTMLElement>('[data-lookpad]')!;
    let stickId = -1;
    let cx = 0;
    let cy = 0;
    const R = 46;
    stick.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      stickId = t.identifier;
      const r = stick.getBoundingClientRect();
      cx = r.left + r.width / 2;
      cy = r.top + r.height / 2;
      e.preventDefault();
    }, { passive: false });
    const moveStick = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier !== stickId) continue;
        let dx = t.clientX - cx;
        let dy = t.clientY - cy;
        const l = Math.hypot(dx, dy);
        if (l > R) {
          dx = (dx / l) * R;
          dy = (dy / l) * R;
        }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        this.joy.x = dx / R;
        this.joy.y = -dy / R;
        // Pushing the stick all the way forward sprints.
        if (-dy / R > 0.92) this.touchHeld.add('sprint');
        else this.touchHeld.delete('sprint');
      }
      e.preventDefault();
    };
    const endStick = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier !== stickId) continue;
        stickId = -1;
        knob.style.transform = '';
        this.joy.x = this.joy.y = 0;
        this.touchHeld.delete('sprint');
      }
    };
    stick.addEventListener('touchmove', moveStick, { passive: false });
    stick.addEventListener('touchend', endStick);
    stick.addEventListener('touchcancel', endStick);

    const last = new Map<number, { x: number; y: number }>();
    pad.addEventListener('touchstart', (e) => {
      for (const t of Array.from(e.changedTouches)) last.set(t.identifier, { x: t.clientX, y: t.clientY });
      e.preventDefault();
    }, { passive: false });
    pad.addEventListener('touchmove', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        const p = last.get(t.identifier);
        if (!p) continue;
        this.lookX += (t.clientX - p.x) * 2.2;
        this.lookY += (t.clientY - p.y) * 2.2;
        p.x = t.clientX;
        p.y = t.clientY;
      }
      e.preventDefault();
    }, { passive: false });
    const endPad = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) last.delete(t.identifier);
    };
    pad.addEventListener('touchend', endPad);
    pad.addEventListener('touchcancel', endPad);

    root.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => {
      const a = b.dataset.act as Action;
      const hold = b.hasAttribute('data-hold');
      b.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (hold && this.touchHeld.has(a)) this.touchHeld.delete(a);
        else if (hold) this.touchHeld.add(a);
        else this.touchEdge.add(a);
        b.classList.toggle('on', hold && this.touchHeld.has(a));
      }, { passive: false });
    });
  }
}
