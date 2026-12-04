/** Browser stand-in for node:crypto. The static site has no access code, so only randomUUID is ever used. */
export const randomUUID = () => globalThis.crypto.randomUUID();
const serverOnly = () => {
  throw new Error('Access codes need the server version of Sophia.');
};
export { serverOnly as createHmac, serverOnly as createHash, serverOnly as timingSafeEqual };
