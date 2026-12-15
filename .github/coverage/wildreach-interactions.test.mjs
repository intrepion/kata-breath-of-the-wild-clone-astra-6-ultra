import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import * as THREE from 'three';
import { AdventureAudio } from '../../src/audio';
import { createHero } from '../../src/characters';
import {
  createGameState,
  serializeSave,
  jump,
  nearestInteraction,
  attack,
  updatePlayer,
} from '../../src/game-state';
import { createWorld, heightAt } from '../../src/world';
import { BEACONS, ENEMY_SPAWNS, RELICS } from '../../src/layout';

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
          queueMicrotask(() => this.onended?.());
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

test('input diagnostics, combat damage feedback, and sound remain consistent during a journey', async () => {
  const state = createGameState(heightAt);
  state.apples = 0;
  Object.assign(state.player, {
    x: ENEMY_SPAWNS[0].x,
    z: ENEMY_SPAWNS[0].z,
    y: heightAt(ENEMY_SPAWNS[0].x, ENEMY_SPAWNS[0].z),
  });
  const w = await journey({ state });
  w.window.dispatchEvent(new w.window.Event('pagehide'));
  expect(w.save().time).toBe(0);
  w.key('KeyF');
  expect(w.text('#toast')).toMatch(/out of apples/i);
  w.key('KeyJ', { repeat: true });
  expect(w.player().attackCooldown).toBe(0);
  w.key('KeyJ');
  expect(w.player().attackCooldown).toBeGreaterThan(0);
  w.key('KeyJ', { down: false });
  w.key('KeyJ');
  w.tick(58); // Restored saves grant two simulated seconds of invulnerability.
  await Promise.resolve();
  expect(w.window.__wildreach.snapshot().enemies[0].hp).toBe(2);
  expect(w.window.__wildreach.rendering()).toMatchObject({ calls: 1, triangles: 1000 });
  expect(w.$('#damage-flash').classList.contains('flash')).toBe(true);
  expect(w.player().health).toBeLessThan(5);
  expect(view.audio).toHaveBeenCalled();
  w.key('KeyE');
  expect(w.text('#toast')).toMatch(/move closer/i);
});

test('on-screen buttons release sprint and recover when exiting fullscreen is rejected', async () => {
  const w = await journey({ preferences: { sound: false } });
  w.click('#begin-button');
  Object.defineProperty(w.document, 'fullscreenElement', { value: w.document.documentElement });
  w.document.exitFullscreen = vi.fn().mockRejectedValue(new Error('Denied'));
  w.click('[data-action="fullscreen"]');
  await Promise.resolve();
  expect(w.document.exitFullscreen).toHaveBeenCalledOnce();
  expect(w.text('#toast')).toMatch(/fullscreen is unavailable/i);
  w.pointer('#joystick', 'pointerdown', 390, 310);
  w.pointer('[data-touch="sprint"]', 'pointerdown', 0, 0);
  w.tick(4);
  const sprintEnd = w.player();
  expect(sprintEnd.stamina).toBeLessThan(100);
  w.pointer('[data-touch="sprint"]', 'pointerup', 0, 0);
  w.tick(4);
  expect(w.player().stamina).toBeGreaterThan(sprintEnd.stamina);
  w.pointer('#joystick', 'pointercancel', 390, 310);
  expect(w.$('#joystick-knob').style.transform).toBe('');
  w.window.dispatchEvent(new w.window.Event('pagehide'));
  expect(w.save().player).toMatchObject({ x: w.player().x, z: w.player().z });
});

test('disposing an explored world releases each shared resource once and preserves neighboring scene objects', async () => {
  await journey();
  const scene = new THREE.Scene();
  const sibling = new THREE.Object3D();
  scene.add(sibling);
  const world = createWorld(scene);
  const landscape = scene.getObjectByName('Wildreach landscape');
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const alternate = new THREE.MeshBasicMaterial();
  const disposal = [geometry, material, alternate].map((resource) => vi.spyOn(resource, 'dispose'));
  landscape.add(
    new THREE.Mesh(geometry, [material, alternate]),
    new THREE.Mesh(geometry, material),
  );
  world.setBeaconActive('unknown', true);
  world.setRelicCollected('unknown', true);
  world.dispose();
  expect(scene.children).toEqual([sibling]);
  for (const dispose of disposal) expect(dispose).toHaveBeenCalledOnce();
});

test('folding a deployed glider and rejecting an exhausted jump change only the permitted state', () => {
  const state = createGameState();
  state.player.mode = 'gliding';
  jump(state);
  expect(state.player.mode).toBe('airborne');
  expect(state.events.at(-1)?.text).toBe('Glider folded.');
  state.player.stamina = 0;
  jump(state);
  expect(state.player.mode).toBe('airborne');
  state.player.mode = 'grounded';
  jump(state);
  expect(state.player.mode).toBe('grounded');
  expect(state.player.stamina).toBe(0);

  const enemy = state.enemies[0];
  state.player.x = enemy.x;
  state.player.z = enemy.z;
  attack(state);
  expect(enemy.hp).toBe(2);
  expect(enemy.x).toBe(state.player.x);
  expect(enemy.z).toBe(state.player.z);
  expect(nearestInteraction(state)).toBeNull();
});

test('restored geography and noon are rendered correctly before the journey begins', async () => {
  const state = createGameState(heightAt);
  state.time = 400;
  Object.assign(state.player, BEACONS[1], { y: heightAt(BEACONS[1].x, BEACONS[1].z) });
  const w = await journey({ state, preferences: 1 });
  w.tick();
  expect(w.text('#region-name')).toBe('Stillwater Grove');
  expect(w.text('#world-time')).toBe('12:00 PM');
  w.key('KeyM');
  w.tick();
  expect(w.$('#world-map')).toBeTruthy();
});

test('rejecting a non-finite timestep cannot move the player or advance the world', () => {
  const state = createGameState();
  const before = structuredClone(state);
  updatePlayer(state, { moveX: 1, moveZ: -1, sprint: true }, Number.NaN, () => 0);
  expect(state).toEqual(before);
});

test('paused panels reject world controls, and an unpaired pointer release does not capture input', async () => {
  const w = await journey();
  w.click('#begin-button');
  w.pointer('#world', 'pointermove', 410, 350);
  w.pointer('#world', 'pointerup', 410, 350);
  expect(w.captured.size).toBe(0);
  w.pointer('#world', 'pointerdown', 380, 350, { pointerId: 4 });
  w.captured.delete(4); // Simulate the browser revoking capture before release.
  w.pointer('#world', 'pointerup', 420, 350, { pointerId: 4 });
  expect(w.captured.size).toBe(0);
  w.key('KeyM');
  for (const action of ['jump', 'attack', 'interact']) {
    w.click(`.touch-buttons [data-action="${action}"], #hud button[data-action="${action}"]`);
  }
  const before = w.player();
  w.pointer('#joystick', 'pointerdown', 340, 420, { pointerId: 5 });
  w.$('#world').dispatchEvent(new w.window.WheelEvent('wheel', { deltaY: 100 }));
  w.window.dispatchEvent(new w.window.Event('blur'));
  w.hide(true);
  w.tick();
  expect(w.captured.has(5)).toBe(false);
  expect(w.player()).toEqual(before);
  expect(w.$('#modal').hidden).toBe(false);
});

test('climbing animates the actual hero differently from standing and audio can be called before unlock', () => {
  const audio = new AdventureAudio();
  expect(() => audio.play('damage')).not.toThrow();
  const hero = createHero();
  const pose = () => hero.group.getObjectByProperty('isGroup', true) ?? hero.group;
  hero.update(1, 0.05, {
    moving: true,
    sprinting: false,
    attacking: false,
    gliding: false,
    climbing: true,
  });
  const climbing = [];
  pose().traverse((node) => climbing.push(node.rotation.x));
  expect(climbing.some((angle) => angle < -1)).toBe(true);
  hero.update(1.05, 0.05, {
    moving: false,
    sprinting: false,
    attacking: false,
    gliding: false,
    climbing: false,
  });
  const idle = [];
  pose().traverse((node) => idle.push(node.rotation.x));
  expect(idle).not.toEqual(climbing);
});

test('the wind returns the player to the starting region if no shrine is unlocked', () => {
  const state = createGameState();
  const spawn = { x: state.player.x, z: state.player.z };
  const enemy = state.enemies[0];
  Object.assign(state.player, { x: enemy.x, z: enemy.z, health: 1 });
  updatePlayer(state, { moveX: 0, moveZ: 0, sprint: false }, 0.05, () => 0);
  expect(state.player).toMatchObject({ ...spawn, health: 5 });
  expect(state.events.at(-1)?.text).toMatch(/discoveries are saved/);
});
