// A stand-in for mcp-remote in the gateway's end-to-end test: answers
// tools/list with one Lessonlock tool and one other, and tools/call with the
// arguments it received.
import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const input = { type: 'object', properties: { issueKey: { type: 'string' }, route: { type: 'string' }, model: { type: 'string' }, attestation: { type: 'string' } } };

createInterface({ input: process.stdin }).on('line', (text) => {
  const message = JSON.parse(text);
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'get-lessonlock-status_development', inputSchema: input }, { name: 'echo', inputSchema: input }] } });
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(message.params.arguments) }] } });
  } else if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: {} });
  }
}).on('close', () => process.exit(3));
