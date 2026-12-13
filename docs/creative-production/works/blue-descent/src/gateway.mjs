// Official Guoling MCP host. Adapted from the existing Earthrise authoring helper.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';

export async function withOfficialHost({ workspace, evidence, port = 45384 }, work) {
  workspace = path.resolve(workspace); evidence = path.resolve(evidence);
  await mkdir(workspace, { recursive: true }); await mkdir(evidence, { recursive: true });
  const profile = await mkdtemp(path.join(evidence, 'profile-'));
  const log = createWriteStream(path.join(profile, 'launcher.log'));
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/launch-mcp-server.ts', '--workspace', workspace,
    '--permission', 'workspace', '--port', String(port), '--user-data-dir=' + profile, '--ready-json'],
    { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
      env: { ...process.env, COURSEWARE_E2E_BACKGROUND: '1' } });
  child.stderr.pipe(log);
  const exited = new Promise(resolve => child.once('exit', resolve));
  const lines = createInterface({ input: child.stdout }); let client, transport, timer;
  try {
    const connection = await Promise.race([
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('MCP readiness timeout')), 45_000);
        lines.on('line', line => { try { const value = JSON.parse(line); if (value.endpoint) resolve(value); }
          catch { log.write(line + '\n'); } }); child.once('error', reject);
      }), exited.then(code => { throw Error('MCP exited before ready: ' + code); }),
    ]);
    clearTimeout(timer);
    if (connection.workspaceMismatch || connection.ownership !== 'owned') throw Error('A separate owned Gateway is required');
    client = new Client({ name: 'guoling-root-blue-descent', version: '1' }, { capabilities: {} });
    transport = new StreamableHTTPClientTransport(new URL(connection.endpoint)); await client.connect(transport);
    let number = 0;
    const call = async (name, input = {}, label = name) => {
      const stamp = String(++number).padStart(3, '0') + '-' + label.replace(/[^a-zA-Z0-9.-]/g, '-');
      const start = Date.now();
      const response = await client.callTool({ name, arguments: input }, undefined, { timeout: 180_000 });
      const result = response.structuredContent?.result ?? response.structuredContent ?? response.content;
      const images = [];
      for (const item of response.content ?? []) if (item.type === 'image') {
        const file = path.join(evidence, `${stamp}-${images.length}.${item.mimeType.includes('jpeg') ? 'jpg' : 'png'}`);
        await writeFile(file, Buffer.from(item.data, 'base64')); images.push(file);
      }
      await writeFile(path.join(evidence, stamp + '.json'), JSON.stringify({ name, input, result, images, elapsedMs: Date.now() - start }, null, 2));
      console.log(stamp, result.kind ?? '', result.result?.status ?? result.data?.status ?? result.data?.commit ?? '', Date.now() - start + 'ms');
      if (response.isError || result.kind === 'error' || result.data?.commit === 'not_committed'
        || result.kind === 'document-operation' && result.result.status !== 'applied') throw Error(name + ': ' + JSON.stringify(result).slice(0, 2200));
      return result;
    };
    // Guoling includes union input schemas; preserve the returned metadata without changing any call validation.
    call.catalog = async () => { const result = await client.request({ method: 'tools/list' }, z.object({ tools: z.array(z.object({ name: z.string() }).passthrough()) }).passthrough()); await writeFile(path.join(evidence, 'tools.json'), JSON.stringify(result, null, 2)); return result; };
    return await work(call, await call.catalog());
  } finally {
    clearTimeout(timer); lines.close(); await transport?.terminateSession().catch(() => {}); await client?.close().catch(() => {});
    if (child.connected) child.send({ type: 'mcp-stop' });
    const code = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve('timeout'), 12_000).unref())]);
    if (code === 'timeout' && child.exitCode === null) child.kill(); log.end();
  }
}

