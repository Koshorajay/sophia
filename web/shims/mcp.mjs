/** An MCP server needs a server: the static site has none. Run `npm start` for the MCP endpoint. */
export const createMcpHandler = () => async () => ({ status: 404, headers: {}, body: '' });
