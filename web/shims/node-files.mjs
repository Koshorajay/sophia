/** Browser stand-in for node:fs/promises and node:path, which only the server's file store uses. */
const serverOnly = () => {
  throw new Error('Files are only available in the server version of Sophia.');
};
export { serverOnly as readFile, serverOnly as writeFile, serverOnly as mkdir, serverOnly as rename };
export { serverOnly as join };
