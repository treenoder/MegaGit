// Runs as GIT_ASKPASS / SSH_ASKPASS: forwards Git's question (user name, password, passphrase)
// to the MegaGit extension over a local pipe and prints the answer for Git.
import * as net from 'net';

const pipe = process.env.MEGAGIT_ASKPASS_PIPE;
const prompt = process.argv.slice(2).join(' ');
if (!pipe) process.exit(1);

const socket = net.connect(pipe, () => socket.write(JSON.stringify({ prompt }) + '\n'));
let data = '';
socket.setEncoding('utf8');
socket.on('data', d => (data += d));
socket.on('end', () => {
  try {
    const res = JSON.parse(data) as { value?: string };
    if (res.value === undefined) process.exit(1);
    process.stdout.write(res.value + '\n');
    process.exit(0);
  } catch {
    process.exit(1);
  }
});
socket.on('error', () => process.exit(1));
