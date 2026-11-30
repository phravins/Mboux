/* A small ManageSieve client (RFC 5804): uploads a person's Sieve script to Dovecot and makes it the active one.
   Dovecot checks the script as it is uploaded and says what's wrong if it can't run it. */
import net from 'node:net';

export class SieveError extends Error {}

interface Reply {
  status: 'OK' | 'NO' | 'BYE';
  text: string;
}

class Conn {
  private buf = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private closed: Error | null = null;

  constructor(private readonly sock: net.Socket) {
    sock.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.wake();
    });
    sock.on('error', (e) => ((this.closed = e), this.wake()));
    sock.on('close', () => ((this.closed ??= new SieveError('The Sieve server closed the connection.')), this.wake()));
  }

  private wake() {
    const w = this.waiting;
    this.waiting = null;
    w?.();
  }

  private async more() {
    if (this.closed) throw this.closed;
    await new Promise<void>((r) => (this.waiting = r));
  }

  private async line(): Promise<string> {
    for (;;) {
      const i = this.buf.indexOf('\r\n');
      if (i >= 0) {
        const l = this.buf.subarray(0, i).toString('utf8');
        this.buf = this.buf.subarray(i + 2);
        return l;
      }
      await this.more();
    }
  }

  private async bytes(n: number): Promise<string> {
    while (this.buf.length < n) await this.more();
    const s = this.buf.subarray(0, n).toString('utf8');
    this.buf = this.buf.subarray(n);
    return s;
  }

  /* Reads lines until the OK/NO/BYE that ends a reply; a {n} literal at the end of a line is read too. */
  async reply(): Promise<Reply> {
    for (;;) {
      let l = await this.line();
      const lit = l.match(/\{(\d+)\+?\}$/);
      if (lit) {
        l = l.slice(0, -lit[0].length) + JSON.stringify(await this.bytes(Number(lit[1])));
        await this.line();
      }
      const m = l.match(/^(OK|NO|BYE)\b\s*(?:\([^)]*\)\s*)?(.*)$/i);
      if (m) {
        let text = m[2].trim();
        if (text.startsWith('"')) {
          try {
            text = JSON.parse(text);
          } catch {
            /* keep it as it is */
          }
        }
        return { status: m[1].toUpperCase() as Reply['status'], text };
      }
    }
  }

  send(s: string) {
    this.sock.write(s);
  }

  end() {
    this.sock.destroy();
  }
}

const quoted = (s: string) => `"${s.replace(/[\\"]/g, (c) => '\\' + c)}"`;
const literal = (s: string) => `{${Buffer.byteLength(s, 'utf8')}+}\r\n${s}`;

async function ok(c: Conn, what: string) {
  const r = await c.reply();
  if (r.status !== 'OK') throw new SieveError(`${what}: ${r.text || r.status}`);
  return r;
}

/* Uploads `script` as `name` for `user` and activates it. */
export async function putActiveScript(o: { host: string; port: number; user: string; password: string; name: string; script: string; timeoutMs?: number }) {
  const sock = net.connect({ host: o.host, port: o.port });
  sock.setTimeout(o.timeoutMs ?? 15_000, () => sock.destroy(new SieveError(`The Sieve server ${o.host} didn't answer.`)));
  const c = new Conn(sock);
  try {
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('error', reject);
    });
    await ok(c, 'Connecting to the Sieve server');
    const auth = Buffer.from(`\0${o.user}\0${o.password}`, 'utf8').toString('base64');
    c.send(`AUTHENTICATE "PLAIN" ${quoted(auth)}\r\n`);
    await ok(c, 'Signing in to the Sieve server');
    c.send(`PUTSCRIPT ${quoted(o.name)} ${literal(o.script)}\r\n`);
    await ok(c, 'The mail server refused the filter rules');
    c.send(`SETACTIVE ${quoted(o.name)}\r\n`);
    await ok(c, 'Turning on the filter rules');
    c.send('LOGOUT\r\n');
    await c.reply().catch(() => undefined);
  } finally {
    c.end();
  }
}
