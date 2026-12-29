#!/usr/bin/env node
// Signs docker in to a container registry with the credentials
// `wrangler containers registries credentials --json` prints, read from stdin.
// tools/builder-deploy.sh runs it.
//
//   wrangler containers registries credentials <registry> … --json | node tools/registry-login.mjs <registry>
//
// The credentials are read and masked in this one step: the first thing it writes is the
// `::add-mask::` line for the password, before anything else holds the value. The password
// reaches docker on its stdin alone, never in an argument. Whatever goes wrong, it writes a fixed
// line and never what it read, nor docker's own output, which it keeps to itself.
import { spawn } from 'node:child_process';

const registry = process.argv[2];
const fail = (line) => {
  process.stderr.write(`registry-login: ${line}\n`);
  process.exit(1);
};
if (!registry) fail('usage: registry-login.mjs <registry>');

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

let username;
let password;
try {
  ({ username, password } = JSON.parse(Buffer.concat(chunks).toString('utf8')));
} catch {
  fail('the registry credentials are not one JSON object');
}
if (typeof password !== 'string' || password === '' || /[\r\n]/.test(password)) {
  fail('the registry credentials carry no password on one line');
}
if (typeof username !== 'string' || username === '' || /[\r\n]/.test(username)) {
  fail('the registry credentials carry no username on one line');
}
// The runner decodes %25, %0D and %0A in a command's value, so `%` is written as %25 and the mask
// is the password itself (CR and LF are refused above). The leading newline starts the command on
// a line of its own, whatever was written before it.
process.stdout.write(`\n::add-mask::${password.replaceAll('%', '%25')}\n`);

const login = spawn('docker', ['login', '--username', username, '--password-stdin', registry], {
  stdio: ['pipe', 'ignore', 'ignore'],
});
login.on('error', () => fail('docker could not be started'));
login.stdin.on('error', () => {});
login.stdin.end(password);
login.on('close', (code) => {
  if (code !== 0) fail(`docker login to ${registry} failed (exit ${code ?? 'signal'})`);
  process.stdout.write(`registry-login: signed in to ${registry}\n`);
});
