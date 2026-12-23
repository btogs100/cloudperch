// Input for the stream: the controller if one is connected, otherwise the keyboard.
const BUTTONS = ['A', 'B', 'X', 'Y', 'LeftShoulder', 'RightShoulder', 'LeftTrigger', 'RightTrigger', 'View', 'Menu', 'LeftThumb', 'RightThumb', 'DPadUp', 'DPadDown', 'DPadLeft', 'DPadRight', 'Nexus'];
const AXES = ['LeftThumbXAxis', 'LeftThumbYAxis', 'RightThumbXAxis', 'RightThumbYAxis'];
const ACTIONS = [
  ['LUp', 'Left stick up', 'KeyW'], ['LDown', 'Left stick down', 'KeyS'], ['LLeft', 'Left stick left', 'KeyA'], ['LRight', 'Left stick right', 'KeyD'],
  ['RUp', 'Right stick up', 'KeyI'], ['RDown', 'Right stick down', 'KeyK'], ['RLeft', 'Right stick left', 'KeyJ'], ['RRight', 'Right stick right', 'KeyL'],
  ['A', 'A', 'Space'], ['B', 'B', 'KeyC'], ['X', 'X', 'KeyR'], ['Y', 'Y', 'KeyF'],
  ['LeftShoulder', 'Left bumper', 'KeyQ'], ['RightShoulder', 'Right bumper', 'KeyE'], ['LeftTrigger', 'Left trigger', 'KeyU'], ['RightTrigger', 'Right trigger', 'KeyO'],
  ['LeftThumb', 'Left stick click', 'ShiftLeft'], ['RightThumb', 'Right stick click', 'KeyV'],
  ['DPadUp', 'D-pad up', 'ArrowUp'], ['DPadDown', 'D-pad down', 'ArrowDown'], ['DPadLeft', 'D-pad left', 'ArrowLeft'], ['DPadRight', 'D-pad right', 'ArrowRight'],
  ['Menu', 'Menu', 'Enter'], ['View', 'View', 'Tab'], ['Nexus', 'Xbox button', 'KeyN']];
const defaults = () => Object.fromEntries(ACTIONS.map(([id, , key]) => [id, key]));
let keys = defaults();
try { Object.assign(keys, JSON.parse(localStorage.getItem('keys'))); } catch {}
const storeKeys = () => { try { localStorage.setItem('keys', JSON.stringify(keys)); } catch {} };
function setKey(action, code) {
  const other = Object.keys(keys).find(k => keys[k] === code);
  if (other) keys[other] = keys[action]; // swap, so one key never does two things
  keys[action] = code; storeKeys();
}
const resetKeys = () => { keys = defaults(); storeKeys(); };
const keyName = code => code.replace(/^Key|^Digit/, '').replace('Arrow', 'Arrow ');

const held = new Set();
const streaming = () => !document.getElementById('stage').hidden;
for (const type of ['keydown', 'keyup']) addEventListener(type, e => {
  if (type === 'keyup') held.delete(e.code);
  if (!streaming() || !Object.values(keys).includes(e.code)) return;
  if (type === 'keydown') held.add(e.code);
  e.preventDefault(); // stops Space or Enter pressing the on-screen buttons
});
addEventListener('blur', () => held.clear());

function readInput() {
  const pad = [...navigator.getGamepads()].find(Boolean);
  const state = { GamepadIndex: 0 };
  if (pad) {
    BUTTONS.forEach((name, i) => { state[name] = pad.buttons[i]?.value || 0; });
    AXES.forEach((name, i) => { state[name] = pad.axes[i] || 0; });
    state.Nexus = state.Nexus || (state.View && state.Menu);
  } else {
    const on = action => held.has(keys[action]) ? 1 : 0;
    BUTTONS.forEach(name => { state[name] = on(name); });
    // Browser convention: up is negative.
    state.LeftThumbXAxis = on('LRight') - on('LLeft'); state.LeftThumbYAxis = on('LDown') - on('LUp');
    state.RightThumbXAxis = on('RRight') - on('RLeft'); state.RightThumbYAxis = on('RDown') - on('RUp');
  }
  return [state];
}

function inputDriver() {
  return { setApplication() {}, start() { held.clear(); }, stop() { held.clear(); }, run() {}, requestStates: readInput };
}
