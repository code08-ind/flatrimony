/** Typing the 6-digit code on the app's own keypad (docs/06 §8.2). */
export const CODE_LENGTH = 6;

/** Digits only, at most six (paste-safe: "123 456" → "123456"). */
export const sanitiseCode = (input: string): string =>
  input.replace(/\D/g, '').slice(0, CODE_LENGTH);

/** Applies one keypad key ('0'–'9' or 'backspace'). */
export function applyKey(current: string, key: string): string {
  if (key === 'backspace') return current.slice(0, -1);
  if (/^\d$/.test(key) && current.length < CODE_LENGTH) return current + key;
  return current;
}
