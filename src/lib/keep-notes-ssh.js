/**
 * LAN notes I/O against the cloud Keep Notes folder.
 * The site (dashbird.jayhasty.com) and the phone both use that folder.
 * This computer does not keep a second copy when KEEP_NOTES_SSH_HOST is set.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir as mkdirLocal } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_ROOT = '/opt/dashbird/data/keep-notes';
const LOCAL_SSH_DIR = '/tmp/keep-notes-ssh';

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function enabled(env = process.env) {
  return Boolean(String(env.KEEP_NOTES_SSH_HOST || '').trim());
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function remoteRoot(env = process.env) {
  const configured = String(env.KEEP_NOTES_REMOTE_ROOT || '').trim();
  return configured || DEFAULT_ROOT;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
function sshHost(env = process.env) {
  const host = String(env.KEEP_NOTES_SSH_HOST || '').trim();
  if (!/^[a-z0-9_.-]+@[A-Za-z0-9.:-]+$/i.test(host)) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = 'cloud_notes_unreachable';
    throw err;
  }
  return host;
}

/**
 * @param {string} filePath
 * @param {NodeJS.ProcessEnv} [env]
 */
function assertRemotePath(filePath, env = process.env) {
  const root = remoteRoot(env);
  const norm = path.posix.normalize(String(filePath || ''));
  if (norm !== root && !norm.startsWith(`${root}/`)) {
    const err = new Error('invalid_notes_path');
    err.code = 'invalid_notes_path';
    throw err;
  }
  if (!/^\/[A-Za-z0-9._/-]+$/.test(norm) || norm.includes('..')) {
    const err = new Error('invalid_notes_path');
    err.code = 'invalid_notes_path';
    throw err;
  }
  return norm;
}

/**
 * The laptop's ssh-agent holds the unlocked key. The container already sees
 * /run/user/1000. Prefer that socket over copying a passphrase-protected key.
 * @returns {string}
 */
function agentSocket() {
  const fromEnv = String(process.env.SSH_AUTH_SOCK || '').trim();
  /** @type {string[]} */
  const candidates = [];
  if (fromEnv) candidates.push(fromEnv);
  candidates.push(
    '/run/user/1000/keyring/ssh',
    '/run/user/1000/ssh-agent.socket',
    '/run/user/1000/openssh_agent',
  );
  for (const sock of candidates) {
    if (sock && existsSync(sock)) return sock;
  }
  try {
    for (const name of readdirSync('/run/user/1000')) {
      const dir = path.join('/run/user/1000', name);
      let nested;
      try { nested = readdirSync(dir); } catch { continue; }
      for (const file of nested) {
        if (!/ssh/i.test(file)) continue;
        const sock = path.join(dir, file);
        if (existsSync(sock)) return sock;
      }
    }
  } catch {
    /* no runtime dir */
  }
  return '';
}

/** @type {Promise<{ key: string, known: string, agent: string } | null>} */
let prepared = null;

async function prepareSsh() {
  if (prepared) return prepared;
  prepared = (async () => {
    await mkdirLocal(LOCAL_SSH_DIR, { recursive: true, mode: 0o700 });
    await chmod(LOCAL_SSH_DIR, 0o700);
    const srcDir = existsSync('/run/host-ssh')
      ? '/run/host-ssh'
      : path.join(process.env.HOME || '', '.ssh');
    /** @type {string | null} */
    let key = null;
    for (const name of ['id_ed25519', 'id_rsa', 'id_ecdsa']) {
      const src = path.join(srcDir, name);
      if (!existsSync(src)) continue;
      const dest = path.join(LOCAL_SSH_DIR, name);
      await copyFile(src, dest);
      await chmod(dest, 0o600);
      key = dest;
      break;
    }
    if (!key) {
      const err = new Error('Notes on the site are unreachable from this computer');
      err.code = 'cloud_notes_unreachable';
      throw err;
    }
    const knownSrc = path.join(srcDir, 'known_hosts');
    if (!existsSync(knownSrc)) {
      const err = new Error('Notes on the site are unreachable from this computer');
      err.code = 'cloud_notes_unreachable';
      throw err;
    }
    const known = path.join(LOCAL_SSH_DIR, 'known_hosts');
    await copyFile(knownSrc, known);
    await chmod(known, 0o600);
    return { key, known, agent: agentSocket() };
  })();
  try {
    return await prepared;
  } catch (e) {
    prepared = null;
    throw e;
  }
}

/**
 * @param {string} remoteCommand
 * @param {Buffer | null} [stdinBuf]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ code: number, stdout: Buffer, stderr: string }>}
 */
async function runSsh(remoteCommand, stdinBuf = null, env = process.env) {
  const creds = await prepareSsh();
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ControlMaster=auto',
    '-o', 'ControlPersist=120',
    '-o', `ControlPath=${LOCAL_SSH_DIR}/%C`,
    '-o', `UserKnownHostsFile=${creds.known}`,
  ];
  if (creds.agent) {
    args.push('-o', 'IdentitiesOnly=no');
  } else {
    args.push('-o', 'IdentitiesOnly=yes', '-i', creds.key);
  }
  args.push(sshHost(env), remoteCommand);
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...(creds.agent ? { SSH_AUTH_SOCK: creds.agent } : {}),
      },
    });
    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (e) => {
      const wrapped = new Error('Notes on the site are unreachable from this computer');
      wrapped.code = 'cloud_notes_unreachable';
      wrapped.cause = e;
      reject(wrapped);
    });
    child.on('close', (code) => {
      const stderr = Buffer.concat(err).toString('utf8').slice(0, 400);
      if (code) {
        console.error('[keep-notes] ssh', stderr.replace(/[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/g, '[ip]').replace(/[\r\n]+/g, ' | ').slice(0, 300));
      }
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out),
        stderr,
      });
    });
    if (stdinBuf && stdinBuf.length) child.stdin.write(stdinBuf);
    child.stdin.end();
  });
}

/**
 * @param {string} filePath
 * @param {NodeJS.ProcessEnv} [env]
 */
function quotedPath(filePath, env = process.env) {
  return `'${assertRemotePath(filePath, env)}'`;
}

/**
 * One round trip for the whole notes folder (meta + text, not attachments).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<Array<{ id: string, meta: object, body: string }>>}
 */
export async function readAllNotes(env = process.env) {
  const root = remoteRoot(env);
  const cmd = `python3 -c 'import json,os,sys
root=sys.argv[1]
out=[]
for name in sorted(os.listdir(root)):
    d=os.path.join(root,name)
    meta_path=os.path.join(d,"meta.json")
    if not os.path.isfile(meta_path):
        continue
    body=""
    note_path=os.path.join(d,"note.txt")
    if os.path.isfile(note_path):
        body=open(note_path,encoding="utf-8",errors="replace").read()
    out.append({"id":name,"meta":json.load(open(meta_path,encoding="utf-8")),"body":body})
sys.stdout.write(json.dumps(out))' '${root}'`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = 'cloud_notes_unreachable';
    throw err;
  }
  const parsed = JSON.parse(result.stdout.toString('utf8') || '[]');
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * @param {string | Buffer | undefined} encoding
 * @param {string} filePath
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function readFile(filePath, encoding, env = process.env) {
  const cmd = `python3 -c 'import pathlib,sys; sys.stdout.buffer.write(pathlib.Path(sys.argv[1]).read_bytes())' ${quotedPath(filePath, env)}`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = /No such file|FileNotFoundError|not found/i.test(result.stderr) ? 'ENOENT' : 'cloud_notes_unreachable';
    throw err;
  }
  if (encoding === 'utf8') return result.stdout.toString('utf8');
  return result.stdout;
}

/**
 * @param {string} filePath
 * @param {string | Buffer} data
 * @param {string | Buffer | undefined} [encoding]
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function writeFile(filePath, data, encoding, env = process.env) {
  const buf = Buffer.isBuffer(data)
    ? data
    : Buffer.from(String(data ?? ''), encoding === 'utf8' || encoding == null ? 'utf8' : encoding);
  const cmd = `python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(sys.stdin.buffer.read())' ${quotedPath(filePath, env)}`;
  const result = await runSsh(cmd, buf, env);
  if (result.code !== 0) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = 'cloud_notes_unreachable';
    throw err;
  }
}

/**
 * @param {string} dir
 * @param {{ withFileTypes?: boolean }} [_opts]
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function readdir(dir, _opts, env = process.env) {
  const cmd = `python3 -c 'import os,sys; p=sys.argv[1];
[print(("d" if os.path.isdir(os.path.join(p,n)) else "f")+"\\t"+n) for n in sorted(os.listdir(p))]' ${quotedPath(dir, env)}`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = /No such file|FileNotFoundError|not found/i.test(result.stderr) ? 'ENOENT' : 'cloud_notes_unreachable';
    throw err;
  }
  const lines = result.stdout.toString('utf8').split('\n').filter(Boolean);
  return lines.map((line) => {
    const tab = line.indexOf('\t');
    const kind = line.slice(0, tab);
    const name = line.slice(tab + 1);
    return {
      name,
      isDirectory() { return kind === 'd'; },
      isFile() { return kind === 'f'; },
    };
  });
}

/**
 * @param {string} dir
 * @param {{ recursive?: boolean }} [_opts]
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function mkdir(dir, _opts, env = process.env) {
  const cmd = `python3 -c 'import pathlib,sys; pathlib.Path(sys.argv[1]).mkdir(parents=True, exist_ok=True)' ${quotedPath(dir, env)}`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = 'cloud_notes_unreachable';
    throw err;
  }
}

/**
 * @param {string} target
 * @param {{ recursive?: boolean, force?: boolean }} [_opts]
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function rm(target, _opts, env = process.env) {
  const cmd = `python3 -c 'import os,shutil,sys; p=sys.argv[1]
if os.path.isdir(p) and not os.path.islink(p): shutil.rmtree(p)
elif os.path.lexists(p): os.remove(p)' ${quotedPath(target, env)}`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0 && !/No such file|FileNotFoundError/i.test(result.stderr)) {
    const err = new Error('Notes on the site are unreachable from this computer');
    err.code = 'cloud_notes_unreachable';
    throw err;
  }
}

/**
 * @param {string} target
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function stat(target, env = process.env) {
  const cmd = `python3 -c 'import os,sys; p=sys.argv[1]
print(("dir" if os.path.isdir(p) else "file")+" "+str(os.path.getsize(p) if os.path.isfile(p) else 0)) if os.path.exists(p) else sys.exit(2)' ${quotedPath(target, env)}`;
  const result = await runSsh(cmd, null, env);
  if (result.code !== 0) {
    const err = new Error('ENOENT');
    err.code = 'ENOENT';
    throw err;
  }
  const [kind, sizeRaw] = result.stdout.toString('utf8').trim().split(/\s+/);
  const size = Number(sizeRaw) || 0;
  return {
    size,
    isDirectory() { return kind === 'dir'; },
    isFile() { return kind === 'file'; },
  };
}
