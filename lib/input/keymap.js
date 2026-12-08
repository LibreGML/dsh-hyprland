/**
 * The key codes Linux reports, by the names this plugin uses.
 *
 * The table is the subset a caller names: letters, digits, function keys, the
 * arrows, the modifiers and the punctuation. A code outside it is still reported
 * by number, because a key whose name this table does not know is not a key that
 * did not happen.
 * @module dsh-hyprland/input/keymap
 */

/** code -> name, from linux/input-event-codes.h. */
const NAMES = {
  1: 'KEY_ESC',
  2: 'KEY_1', 3: 'KEY_2', 4: 'KEY_3', 5: 'KEY_4', 6: 'KEY_5', 7: 'KEY_6', 8: 'KEY_7', 9: 'KEY_8', 10: 'KEY_9', 11: 'KEY_0',
  12: 'KEY_MINUS', 13: 'KEY_EQUAL', 14: 'KEY_BACKSPACE', 15: 'KEY_TAB',
  16: 'KEY_Q', 17: 'KEY_W', 18: 'KEY_E', 19: 'KEY_R', 20: 'KEY_T', 21: 'KEY_Y', 22: 'KEY_U', 23: 'KEY_I', 24: 'KEY_O', 25: 'KEY_P',
  26: 'KEY_LEFTBRACE', 27: 'KEY_RIGHTBRACE', 28: 'KEY_ENTER', 29: 'KEY_LEFTCTRL',
  30: 'KEY_A', 31: 'KEY_S', 32: 'KEY_D', 33: 'KEY_F', 34: 'KEY_G', 35: 'KEY_H', 36: 'KEY_J', 37: 'KEY_K', 38: 'KEY_L',
  39: 'KEY_SEMICOLON', 40: 'KEY_APOSTROPHE', 41: 'KEY_GRAVE', 42: 'KEY_LEFTSHIFT', 43: 'KEY_BACKSLASH',
  44: 'KEY_Z', 45: 'KEY_X', 46: 'KEY_C', 47: 'KEY_V', 48: 'KEY_B', 49: 'KEY_N', 50: 'KEY_M',
  51: 'KEY_COMMA', 52: 'KEY_DOT', 53: 'KEY_SLASH', 54: 'KEY_RIGHTSHIFT', 55: 'KEY_KPASTERISK', 56: 'KEY_LEFTALT', 57: 'KEY_SPACE',
  58: 'KEY_CAPSLOCK', 59: 'KEY_F1', 60: 'KEY_F2', 61: 'KEY_F3', 62: 'KEY_F4', 63: 'KEY_F5', 64: 'KEY_F6', 65: 'KEY_F7',
  66: 'KEY_F8', 67: 'KEY_F9', 68: 'KEY_F10', 69: 'KEY_NUMLOCK', 70: 'KEY_SCROLLLOCK',
  87: 'KEY_F11', 88: 'KEY_F12',
  96: 'KEY_KPENTER', 97: 'KEY_RIGHTCTRL', 98: 'KEY_KPSLASH', 99: 'KEY_SYSRQ', 100: 'KEY_RIGHTALT',
  102: 'KEY_HOME', 103: 'KEY_UP', 104: 'KEY_PAGEUP', 105: 'KEY_LEFT', 106: 'KEY_RIGHT', 107: 'KEY_END',
  108: 'KEY_DOWN', 109: 'KEY_PAGEDOWN', 110: 'KEY_INSERT', 111: 'KEY_DELETE',
  113: 'KEY_MUTE', 114: 'KEY_VOLUMEDOWN', 115: 'KEY_VOLUMEUP',
  116: 'KEY_POWER', 119: 'KEY_PAUSE', 121: 'KEY_KPCOMMA', 122: 'KEY_HANGEUL', 123: 'KEY_HANJA', 124: 'KEY_YEN',
  125: 'KEY_LEFTMETA', 126: 'KEY_RIGHTMETA', 127: 'KEY_COMPOSE',
  128: 'KEY_STOP', 129: 'KEY_AGAIN', 130: 'KEY_PROPS', 131: 'KEY_UNDO', 132: 'KEY_FRONT', 133: 'KEY_COPY',
  134: 'KEY_OPEN', 135: 'KEY_PASTE', 136: 'KEY_FIND', 137: 'KEY_CUT', 138: 'KEY_HELP', 139: 'KEY_MENU',
  140: 'KEY_CALC', 141: 'KEY_SETUP', 142: 'KEY_SLEEP', 143: 'KEY_WAKEUP', 144: 'KEY_FILE', 145: 'KEY_SENDFILE',
  146: 'KEY_DELETEFILE', 147: 'KEY_XFER', 148: 'KEY_PROG1', 149: 'KEY_PROG2', 150: 'KEY_WWW', 151: 'KEY_MSDOS',
  152: 'KEY_COFFEE', 153: 'KEY_ROTATE_DISPLAY', 154: 'KEY_CYCLEWINDOWS', 155: 'KEY_MAIL', 156: 'KEY_BOOKMARKS',
  157: 'KEY_COMPUTER', 158: 'KEY_BACK', 159: 'KEY_FORWARD', 160: 'KEY_CLOSECD', 161: 'KEY_EJECTCD',
  163: 'KEY_NEXTSONG', 164: 'KEY_PLAYPAUSE', 165: 'KEY_PREVIOUSSONG', 166: 'KEY_STOPCD', 167: 'KEY_RECORD',
  168: 'KEY_REWIND', 169: 'KEY_PHONE', 170: 'KEY_ISO', 171: 'KEY_CONFIG', 172: 'KEY_HOMEPAGE', 173: 'KEY_REFRESH',
  174: 'KEY_EXIT', 175: 'KEY_MOVE', 176: 'KEY_EDIT', 177: 'KEY_SCROLLUP', 178: 'KEY_SCROLLDOWN',
  179: 'KEY_KPLEFTPAREN', 180: 'KEY_KPRIGHTPAREN', 183: 'KEY_F13', 184: 'KEY_F14', 185: 'KEY_F15',
  186: 'KEY_F16', 187: 'KEY_F17', 188: 'KEY_F18', 189: 'KEY_F19', 190: 'KEY_F20', 191: 'KEY_F21',
  192: 'KEY_F22', 193: 'KEY_F23', 194: 'KEY_F24',
  200: 'KEY_PLAYCD', 201: 'KEY_PAUSECD', 204: 'KEY_PLAY', 207: 'KEY_PLAYPAUSE', 208: 'KEY_FASTFORWARD',
  212: 'KEY_CAMERA', 213: 'KEY_CAMERA', 217: 'KEY_SEARCH', 219: 'KEY_BRIGHTNESSUP', 225: 'KEY_BRIGHTNESSDOWN',
  226: 'KEY_MEDIA', 240: 'KEY_UNKNOWN',
  248: 'KEY_BRIGHTNESS_AUTO', 256: 'KEY_BRIGHTNESS_TOGGLE',
}

/** name -> code, built once from the table above. */
const CODES = new Map(Object.entries(NAMES).map(([code, name]) => [name, Number(code)]))

/**
 * The name of one key code.
 *
 * A code the table does not carry is named by its number, because a key whose
 * name is unknown is still a key that happened.
 * @param {number} code
 */
export function keyName(code) {
  const number = Number(code)
  if (!Number.isFinite(number)) return null
  return NAMES[number] ?? 'KEY_' + number
}

/**
 * The code of one key name.
 *
 * A name that is not in the table and not of the form KEY_<number> answers null,
 * which is what lets a caller see the typo instead of a silent miss.
 * @param {string} name
 */
export function keyCode(name) {
  const text = String(name ?? '').trim()
  if (text === '') return null
  const known = CODES.get(text)
  if (known !== undefined) return known
  // KEY_260 is a real way to name a code the table does not carry.
  const numeric = /^KEY_(\d+)$/.exec(text)
  if (numeric !== null) {
    const value = Number(numeric[1])
    return Number.isFinite(value) && value >= 0 && value <= 0x2ff ? value : null
  }
  // A bare number is accepted too, which is what a caller reads from an event.
  if (/^\d+$/.test(text)) return Number(text)
  return null
}

/** Every name this table carries, sorted by code. */
export function keyNames() {
  return Object.keys(NAMES).map(Number).sort((a, b) => a - b).map((code) => NAMES[code])
}

/** The table itself, read-only. */
export const KEY_NAMES = Object.freeze({ ...NAMES })
