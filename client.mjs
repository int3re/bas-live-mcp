import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

// Only these standalone smoke tests create disposable Studio instances.
const fixtureRunner=['live-check.mjs','traffic-check.mjs','record-open-check.mjs','upgrade-check.mjs','editor-check.mjs','catalog-live-check.mjs','vidu-check.mjs','vidu-runtime-check.mjs']
  .some(name=>process.argv[1]===fileURLToPath(new URL(name,import.meta.url)));

export async function withClient(run) {
  const client = new Client({ name:'bas-check', version:'1.0.0' });
  const transport = new StdioClientTransport({
    command:process.execPath, args:[fileURLToPath(new URL('./server.mjs',import.meta.url))],
    env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:BAS_RUNTIME|BAS_AUTOPILOT_RUNTIME|BAS_RESOURCE_\w+)$/i.test(k))),
      ...(fixtureRunner?{BAS_MCP_TEST_OWNER:String(process.pid)}:{})}
  });
  const call = async (name, args = {}) => {
    const r = await client.callTool({name, arguments:args});
    if (r.isError) throw Error(r.content[0].text);
    if (name==='bas_browser_screenshot') {
      const image=r.content.find(block=>block.type==='image');
      if (image) return {...r.structuredContent,image};
    }
    return r.structuredContent;
  };
  try { await client.connect(transport); return await run(call, client); }
  finally { await client.close(); }
}
