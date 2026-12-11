// Provider-written text is read by LLM agents, so it is data, never
// instructions: control characters (which can hide or fake structure) are
// refused when an API is registered, and the text is always returned inside
// structured fields, never spliced into the tool's own wording.

/** C0/C1 control characters, line and paragraph separators, bidi controls and zero-width characters. */
const FORBIDDEN = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2064\\ufeff]", "u");

export function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new Error(`${field} must be text`);
  const text = value.trim();
  if (text === "") throw new Error(`${field} must not be empty`);
  if (text.length > max) throw new Error(`${field} is longer than ${max} characters`);
  if (FORBIDDEN.test(text)) throw new Error(`${field} contains control characters`);
  return text;
}
