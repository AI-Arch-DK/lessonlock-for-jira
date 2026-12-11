#!/usr/bin/env node
// lessonlock-gateway keygen --out <file> [--force]
//   writes a new Ed25519 key pair: the private key to <file> (mode 600), the
//   public key, for the admin page, to standard output.
// lessonlock-gateway --config <file> -- <upstream command> [args…]
//
// Started by an MCP client in place of the upstream command (for example
// `npx -y mcp-remote@0.18.1 https://mcp.atlassian.com/forge/<appId> --header
// MCP-Protocol-Version:2025-03-26`), which it starts
// itself. Messages go both ways unchanged except for the Lessonlock tools (see
// src/proxy.js). Standard output is the protocol; the gateway writes only to
// standard error, and never the private key or an attestation.
import { spawn } from 'node:child_process';
import { ConfigError, keygen, loadConfig, parseArgs, parseKeygenArgs, upstreamWarnings } from '../src/config.js';
import { createProxy, lineSplitter } from '../src/proxy.js';

const say = (text) => process.stderr.write(`lessonlock-gateway: ${text}\n`);

if (process.argv[2] === 'keygen') {
  try {
    const options = parseKeygenArgs(process.argv.slice(3));
    const publicKey = keygen(options);
    process.stdout.write(`${publicKey}\n`);
    say(`private key written to ${options.out} (mode 600); add the public key above on the Lessonlock admin page`);
    process.exit(0);
  } catch (error) {
    say(error instanceof ConfigError ? error.message : 'could not write the key');
    process.exit(2);
  }
}

let setup;
try {
  const { configPath, upstream } = parseArgs(process.argv.slice(2));
  const { config, warnings } = loadConfig(configPath);
  setup = { config, upstream };
  for (const warning of [...warnings, ...upstreamWarnings(upstream)]) say(`warning: ${warning}`);
} catch (error) {
  say(error instanceof ConfigError ? error.message : 'could not start');
  process.exit(2);
}

const { config, upstream } = setup;
say(`route ${config.route}, model ${config.model || '(not named)'}; starting ${upstream[0]}`);

const child = spawn(upstream[0], upstream.slice(1), {
  stdio: ['pipe', 'pipe', 'inherit'],
  // npx and uvx are .cmd files on Windows.
  shell: process.platform === 'win32',
});
const proxy = createProxy(config);

const toUpstream = lineSplitter((line) => child.stdin.write(`${proxy.fromClient(line)}\n`));
const toClient = lineSplitter((line) => process.stdout.write(`${proxy.fromUpstream(line)}\n`));

process.stdin.setEncoding('utf8');
child.stdout.setEncoding('utf8');
process.stdin.on('data', (chunk) => toUpstream.push(chunk));
process.stdin.on('end', () => {
  toUpstream.end();
  child.stdin.end();
});
child.stdout.on('data', (chunk) => toClient.push(chunk));
child.stdout.on('end', () => toClient.end());
// The client closing the pipe or the upstream exiting first is not an error here.
child.stdin.on('error', () => {});

child.on('error', (error) => {
  say(`cannot start ${upstream[0]}: ${error.code ?? 'error'}`);
  process.exit(127);
});
child.on('exit', (code, signal) => {
  if (signal) say(`upstream stopped by ${signal}`);
  process.exitCode = code ?? 1;
});
child.on('close', () => process.exit(process.exitCode ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
