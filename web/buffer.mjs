/** The application only measures sizes with Buffer; give the browser that much of it. */
globalThis.Buffer ||= { byteLength: text => new TextEncoder().encode(text).length };
