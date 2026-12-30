// Small HTTP entry point for the pipeline-insights MCP server.
// Runs on your own machine (not the Codespace) at POST /mcp on port 8090.
const http = require('http');
const { createMcpTransport } = require('./mcpTools');

const PORT = 8090;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/mcp') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  try {
    const transport = await createMcpTransport();
    await transport.handleRequest(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
    }
    res.end(err && err.message ? err.message : 'Internal error');
  }
});

server.listen(PORT, () => {
  console.log(`pipeline-insights MCP server listening on http://localhost:${PORT}/mcp`);
});
