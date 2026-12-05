import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import { createGameState, serializeSave } from '../../src/game-state';
import { heightAt } from '../../src/world';
import { BEACONS, RELICS } from '../../src/layout';

const view = vi.hoisted(() => ({ draw: vi.fn(), ratio: vi.fn(), size: vi.fn(), audio: vi.fn() }));
vi.mock('three', async (original) => {
  const actual = await original();
  return {
    ...actual,
    WebGLRenderer: class {
      constructor() {
        if (view.denied) throw new Error('No WebGL');
      }
      shadowMap = {};
      info = { render: { calls: 1, triangles: 1000 } };
      setPixelRatio = view.ratio;
      setSize = view.size;
      render = view.draw;
    },
  };
});

let dom;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  dom?.window.close();
});

const SAVE = 'wildreach.journey.v1';
const SETTINGS = 'wildreach.settings.v1';
async function journey({ state, denied = false, storageDenied = false, preferences } = {}) {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  dom = new JSDOM('<div id="app"></div>', { url: 'http://127.0.0.1/' });
  const { window } = dom;
  const { document, localStorage } = window;
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  if (state) localStorage.setItem(SAVE, serializeSave(state));
  if (preferences) localStorage.setItem(SETTINGS, JSON.stringify(preferences));
  const failed = () => {
    throw new window.DOMException('Storage denied', 'SecurityError');
  };
  if (storageDenied) vi.spyOn(window.Storage.prototype, 'getItem').mockImplementation(failed);
  const ctx = {
    createImageData(w, h) {
      return { data: new Uint8ClampedArray(w * h * 4) };
    },
  };
  for (const name of [
    'arc',
    'beginPath',
    'bezierCurveTo',
    'clearRect',
    'clip',
    'closePath',
    'drawImage',
    'fill',
    'fillRect',
    'fillText',
    'lineTo',
    'moveTo',
    'putImageData',
    'restore',
    'rotate',
    'save',
    'setLineDash',
    'stroke',
    'strokeRect',
    'translate',
  ])
    ctx[name] = () => {};
  window.HTMLCanvasElement.prototype.getContext = () => ctx;
  window.HTMLElement.prototype.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 700,
    height: 700,
  });
  const captured = new Set();
  window.HTMLElement.prototype.setPointerCapture = (id) => captured.add(id);
  window.HTMLElement.prototype.hasPointerCapture = (id) => captured.has(id);
  window.HTMLElement.prototype.releasePointerCapture = (id) => captured.delete(id);
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  class Audio {
    state = 'suspended';
    currentTime = 0;
    sampleRate = 200;
    async resume() {
      this.state = 'running';
    }
    createGain() {
      return {
        gain: {
          setTargetAtTime() {},
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
      };
    }
    createBuffer(_, size) {
      return { getChannelData: () => new Float32Array(size) };
    }
    createBiquadFilter() {
      return { frequency: {}, connect() {} };
    }
    createBufferSource() {
      return { connect() {}, start() {} };
    }
    createOscillator() {
      return {
        frequency: {},
        connect() {},
        stop() {
          this.onended?.();
        },
        disconnect() {},
        start: view.audio,
      };
    }
  }
  let now = 100,
    frames = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  for (const [key, value] of Object.entries({
    window,
    document,
    localStorage,
    AudioContext: Audio,
    devicePixelRatio: 2,
    innerWidth: 1000,
    innerHeight: 800,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    requestAnimationFrame(callback) {
      frames.push(callback);
    },
  }))
    vi.stubGlobal(key, value);
  for (const key of ['draw', 'ratio', 'size', 'audio']) view[key].mockClear();
  view.denied = denied;
  await import('../../src/main');
  const $ = (s) => document.querySelector(s);
  return {
    $,
    window,
    document,
    captured,
    text(s) {
      return $(s).textContent;
    },
    click(s) {
      $(s).click();
    },
    key(code, { down = true, repeat = false, shiftKey = false, target = document.body } = {}) {
      const event = new window.KeyboardEvent(down ? 'keydown' : 'keyup', {
        code,
        repeat,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    },
    pointer(s, type, x, y, options = {}) {
      $(s).dispatchEvent(
        new window.PointerEvent(type, {
          pointerId: 1,
          button: 0,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
          ...options,
        }),
      );
    },
    tick(count = 3) {
      for (let i = 0; i < count; i++) {
        const current = frames;
        frames = [];
        now += 50;
        for (const callback of current) callback(now);
      }
    },
    player: () => window.__wildreach.player(),
    save: () => JSON.parse(localStorage.getItem(SAVE)),
    settings: () => JSON.parse(localStorage.getItem(SETTINGS)),
    denyWrite() {
      vi.spyOn(window.Storage.prototype, 'setItem').mockImplementation(failed);
    },
    hide(value) {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new window.Event('visibilitychange'));
    },
  };
}

test('keyboard, drag, touch, focus loss and photo mode preserve interactive exploration', async () => {
  const w = await journey();
  w.tick();
  expect(view.draw).toHaveBeenCalled();
  expect(w.key('Space', { target: w.$('#begin-button') })).toBe(false);
  const start = w.player();
  w.key('KeyW');
  w.key('ShiftLeft');
  w.tick(10);
  w.key('KeyW', { down: false });
  w.key('ShiftLeft', { down: false });
  expect(w.player().z).toBeLessThan(start.z);
  for (const key of [
    'KeyA',
    'KeyS',
    'KeyD',
    'ArrowUp',
    'ArrowLeft',
    'ArrowDown',
    'ArrowRight',
    'KeyQ',
    'KeyR',
  ]) {
    w.key(key);
    w.tick();
    w.key(key, { down: false });
  }
  w.key('Space');
  w.tick(5);
  w.key('Space', { down: false });
  w.key('Space');
  w.tick();
  w.pointer('#world', 'pointerdown', 330, 310, { button: 2 });
  w.pointer('#world', 'pointerdown', 330, 310);
  w.pointer('#world', 'pointermove', 490, 350);
  w.pointer('#world', 'pointerup', 490, 350);
  w.pointer('#world', 'pointerdown', 490, 350);
  w.pointer('#world', 'pointerup', 490, 350);
  w.pointer('#world', 'pointercancel', 490, 350);
  w.$('#world').dispatchEvent(new w.window.WheelEvent('wheel', { deltaY: 80 }));
  w.$('#world').dispatchEvent(new w.window.MouseEvent('contextmenu', { cancelable: true }));
  w.pointer('#joystick', 'pointerdown', 350, 350);
  w.pointer('#joystick', 'pointermove', 400, 310);
  w.pointer('#joystick', 'pointermove', 402, 305, { pointerId: 2 });
  w.pointer('[data-touch="sprint"]', 'pointerdown', 0, 0);
  w.tick(6);
  expect(w.$('#joystick-knob').style.transform).not.toBe('');
  w.pointer('[data-touch="sprint"]', 'pointercancel', 0, 0);
  w.pointer('#joystick', 'pointerup', 400, 310);
  expect(w.$('#joystick-knob').style.transform).toBe('');
  w.key('KeyP');
  expect(w.$('#hud').hidden).toBe(true);
  w.key('Escape');
  expect(w.$('#hud').hidden).toBe(false);
  w.window.dispatchEvent(new w.window.Event('blur'));
  expect(w.$('#modal').hidden).toBe(false);
  const before = w.player();
  w.key('KeyD');
  w.tick(8);
  expect(w.player()).toEqual(before);
  w.key('Escape', { repeat: true });
  expect(w.$('#modal').hidden).toBe(false);
  w.key('Escape');
  w.hide(true);
  expect(w.$('#modal').hidden).toBe(false);
  w.hide(false);
  w.window.dispatchEvent(new w.window.Event('pagehide'));
  expect(w.save().player).toBeTruthy();
  w.$('#world').dispatchEvent(new w.window.Event('webglcontextlost', { cancelable: true }));
  expect(w.text('#toast')).toMatch(/graphics were interrupted/i);
});

test('map waypoints, modal keyboard focus, preferences and fullscreen failures stay recoverable', async () => {
  const w = await journey({ preferences: { sound: false, quality: 'low' } });
  expect(view.ratio).toHaveBeenLastCalledWith(1);
  w.click('#begin-button');
  w.key('KeyM');
  w.click('[data-action="waypoint"][data-value="stillwater"]');
  expect(w.text('#toast')).toMatch(/stillwater/i);
  w.key('KeyM');
  w.$('#world-map').dispatchEvent(
    new w.window.MouseEvent('click', { clientX: 350, clientY: 350, bubbles: true }),
  );
  expect(w.text('#toast')).toMatch(/waypoint/i);
  w.key('KeyM');
  w.click('[data-action="clear-waypoint"]');
  expect(w.text('#toast')).toMatch(/cleared/i);
  w.$('#modal').click();
  expect(w.$('#modal').hidden).toBe(true);
  w.key('KeyH');
  expect(w.text('#panel-title')).toMatch(/follow your curiosity/i);
  w.key('Tab', { shiftKey: true, target: w.document.activeElement });
  w.key('Tab', { target: w.document.activeElement });
  w.key('Escape');
  w.click('[data-action="fullscreen"]');
  expect(w.text('#toast')).toMatch(/browser.s fullscreen control/i);
  w.document.documentElement.requestFullscreen = async () => {
    throw new Error('Unavailable');
  };
  w.click('[data-action="fullscreen"]');
  await Promise.resolve();
  expect(w.text('#toast')).toMatch(/fullscreen is unavailable/i);
  w.click('button[data-action="settings"]');
  w.click('#panel-content [data-action="sound"]');
  expect(w.settings().sound).toBe(true);
  const quality = w.$('#quality-select');
  quality.value = 'high';
  quality.dispatchEvent(new w.window.Event('change', { bubbles: true }));
  expect(w.settings().quality).toBe('high');
  expect(view.ratio).toHaveBeenLastCalledWith(1.75);
  expect(w.key('KeyW', { target: quality })).toBe(false);
  w.denyWrite();
  w.click('#panel-content [data-action="sound"]');
  w.window.dispatchEvent(new w.window.Event('resize'));
  expect(view.size).toHaveBeenCalled();
});

test('restored low health uses the satchel and a fresh journey resets the saved discoveries', async () => {
  const state = createGameState(heightAt);
  state.player.health = 2;
  state.beacons = ['windward'];
  state.collected = ['r1'];
  state.time = 90;
  const w = await journey({ state });
  expect(w.text('#begin-button')).toMatch(/continue/i);
  w.click('#begin-button');
  w.key('KeyI');
  w.click('#panel-content [data-action="eat"]');
  expect(w.$('#hearts').getAttribute('aria-label')).toBe('4 of 5 hearts');
  w.key('KeyF');
  expect(w.$('#hearts').getAttribute('aria-label')).toBe('5 of 5 hearts');
  expect(w.$('#panel-content [data-action="eat"]').disabled).toBe(true);
  w.key('KeyF');
  expect(w.text('#toast')).toMatch(/already full/i);
  w.key('Escape');
  w.click('button[data-action="settings"]');
  w.click('[data-action="reset"]');
  expect(w.text('#panel-title')).toMatch(/new journey/i);
  w.click('[data-action="confirm-reset"]');
  expect(w.save()).toMatchObject({ beacons: [], collected: [], time: 0 });
  w.tick(105);
  expect(w.save().time).toBeGreaterThan(5);
});

test('the final shrine opens the victory panel and saves its exact progression', async () => {
  const state = createGameState(heightAt);
  state.beacons = ['windward', 'stillwater'];
  Object.assign(state.player, { x: BEACONS[2].x, z: BEACONS[2].z + 5 });
  const w = await journey({ state });
  w.click('#begin-button');
  w.tick();
  expect(w.text('#interaction-prompt')).toMatch(/sunspire/i);
  w.click('.touch-buttons [data-action="interact"]');
  expect(w.save().beacons).toEqual(['windward', 'stillwater', 'sunspire']);
  w.tick();
  vi.advanceTimersByTime(900);
  expect(w.text('#panel-title')).toMatch(/valley remembers/i);
  w.click('#panel-content [data-action="close"]');
  expect(w.$('#modal').hidden).toBe(true);
  w.tick();
  expect(w.text('#quest-description')).toMatch(/light has returned/i);
  expect(view.audio).toHaveBeenCalled();
});

test('a gathered relic saves and a blocked browser safely retains the active session', async () => {
  const state = createGameState(heightAt);
  Object.assign(state.player, { x: RELICS[0].x, z: RELICS[0].z + 2 });
  const w = await journey({ state });
  w.click('#begin-button');
  w.click('.touch-buttons [data-action="interact"]');
  expect(w.save().collected).toContain(RELICS[0].id);
  w.denyWrite();
  w.key('Escape');
  expect(w.text('#save-indicator')).toMatch(/saving unavailable/i);
});

test('blocked storage and unavailable graphics present the documented fallback', async () => {
  const w = await journey({ denied: true, storageDenied: true });
  expect(w.text('.error-screen')).toMatch(/needs WebGL 2/i);
  expect(view.draw).not.toHaveBeenCalled();
});
