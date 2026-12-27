import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

export async function withClient(run) {
  const client = new Client({ name:'bas-check', version:'1.0.0' });
  const transport = new StdioClientTransport({
    command:process.execPath, args:[fileURLToPath(new URL('./server.mjs',import.meta.url))],
    env:Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:BAS_RUNTIME|BAS_AUTOPILOT_RUNTIME|BAS_RESOURCE_\w+)$/i.test(k)))
  });
  const call = async (name, args = {}) => {
    const r = await client.callTool({name, arguments:args});
    if (r.isError) throw Error(r.content[0].text);
    return r.structuredContent;
  };
  try { await client.connect(transport); return await run(call, client); }
  finally { await client.close(); }
}
