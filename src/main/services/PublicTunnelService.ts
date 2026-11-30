import { spawn, spawnSync, type ChildProcess } from 'child_process';
import type { PublicShareStatus } from '../../shared/types';

const LOCAL_URL = 'http://127.0.0.1:17890';
const LOCAL_DISPLAY_URL = 'http://localhost:17890';
const URL_WAIT_TIMEOUT_MS = 45_000;

interface TunnelPlan {
  provider: 'cloudflared' | 'ngrok';
  command: string;
  args: string[];
  /** Regex applied to combined stdout+stderr output to extract the public URL. */
  urlPattern: RegExp;
}

const PLANS: TunnelPlan[] = [
  {
    provider: 'cloudflared',
    command: 'cloudflared',
    args: ['tunnel', '--url', LOCAL_URL, '--no-autoupdate'],
    urlPattern: /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i,
  },
  {
    provider: 'ngrok',
    command: 'ngrok',
    args: ['http', '17890', '--log=stdout'],
    urlPattern: /https:\/\/[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.ngrok[a-z.-]*/i,
  },
];

const INSTALL_HINT =
  'Neither cloudflared nor ngrok was found on PATH. Install one — Windows: winget install Cloudflare.cloudflared · macOS: brew install cloudflared · or download from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ — then click Share again.';

const commandExists = (command: string): boolean => {
  try {
    const probe = spawnSync(command, ['--version'], {
      stdio: 'ignore',
      shell: process.platform === 'win32',
      timeout: 10_000,
    });
    return !probe.error;
  } catch {
    return false;
  }
};

/**
 * Exposes the local bridge (http://127.0.0.1:17890) to the public internet over HTTPS —
 * zero router/firewall config — using a Cloudflare Quick Tunnel (primary, unauthenticated)
 * or ngrok (fallback). Only one tunnel child runs at a time; it is killed on app quit.
 */
export class PublicTunnelService {
  private child: ChildProcess | null = null;
  private publicUrl: string | null = null;
  private provider: 'cloudflared' | 'ngrok' | null = null;
  private lastError: string | undefined;
  private starting: Promise<PublicShareStatus> | null = null;
  private killTimer: NodeJS.Timeout | null = null;

  getStatus(): PublicShareStatus {
    const active = Boolean(this.child) && Boolean(this.publicUrl);
    return {
      active,
      publicUrl: active ? this.publicUrl : null,
      localUrl: LOCAL_DISPLAY_URL,
      provider: this.provider ?? undefined,
      error: this.lastError,
    };
  }

  async start(): Promise<PublicShareStatus> {
    if (this.child && this.publicUrl) return this.getStatus();
    if (this.starting) return this.starting;
    this.lastError = undefined;
    this.starting = this.doStart().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async stop(): Promise<PublicShareStatus> {
    this.killChild();
    this.publicUrl = null;
    this.provider = null;
    return this.getStatus();
  }

  /** Synchronous, idempotent teardown — call from will-quit / window-all-closed. */
  dispose(): void {
    this.killChild();
    this.publicUrl = null;
    this.provider = null;
  }

  private killChild(): void {
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.removeAllListeners();
      if (process.platform === 'win32' && child.pid) {
        // cloudflared/ngrok are console apps — taskkill reaps the whole tree.
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 8_000 });
      } else {
        child.kill('SIGTERM');
        this.killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* already gone */
          }
        }, 3_000);
        this.killTimer.unref?.();
      }
    } catch {
      /* tunnel already exited */
    }
  }

  private async doStart(): Promise<PublicShareStatus> {
    const plan = PLANS.find((candidate) => commandExists(candidate.command)) ?? null;
    if (!plan) {
      this.lastError = INSTALL_HINT;
      return this.getStatus();
    }

    return new Promise<PublicShareStatus>((resolve) => {
      let settled = false;
      let urlFound: string | null = null;
      let tail = '';

      const finish = (status: PublicShareStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waitTimer);
        resolve(status);
      };

      let child: ChildProcess;
      try {
        child = spawn(plan.command, plan.args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: process.platform === 'win32',
          env: { ...process.env },
        });
      } catch (spawnErr: any) {
        this.lastError = `Failed to launch ${plan.command}: ${spawnErr?.message || spawnErr}`;
        finish(this.getStatus());
        return;
      }

      this.child = child;
      this.provider = plan.provider;

      const scanChunk = (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        tail = (tail + text).slice(-8_000); // keep a small tail for diagnostics
        if (urlFound) return;
        const match = tail.match(plan.urlPattern);
        if (match) {
          urlFound = match[0].replace(/\/+$/, '');
          this.publicUrl = urlFound;
          this.lastError = undefined;
          finish(this.getStatus());
        }
      };
      child.stdout?.on('data', scanChunk);
      child.stderr?.on('data', scanChunk);

      child.on('error', (err: any) => {
        this.child = null;
        this.publicUrl = null;
        this.lastError =
          err?.code === 'ENOENT'
            ? INSTALL_HINT
            : `Tunnel process error (${plan.command}): ${err?.message || err}`;
        finish(this.getStatus());
      });

      child.on('exit', (code) => {
        const wasActive = Boolean(this.publicUrl);
        this.child = null;
        this.publicUrl = null;
        const hint = tail.trim().split('\n').slice(-3).join(' · ').slice(0, 300);
        this.lastError = wasActive
          ? `Tunnel (${plan.provider}) closed${code === null ? '' : ` with code ${code}`}. Click Share again to reconnect.${hint ? ` ${hint}` : ''}`
          : `Tunnel (${plan.command}) exited${code === null ? '' : ` with code ${code}`} before a URL was printed.${hint ? ` ${hint}` : ''}`;
        finish(this.getStatus());
      });

      const waitTimer = setTimeout(() => {
        // Tunnel CLI ran but never printed a URL — keep it running, report the timeout honestly.
        this.lastError = urlFound
          ? undefined
          : `${plan.command} is running but did not print a public URL within ${URL_WAIT_TIMEOUT_MS / 1000}s. Check that the CLI can reach the internet (corporate proxies sometimes block quick tunnels), then retry.`;
        if (!urlFound) this.killChild();
        finish(this.getStatus());
      }, URL_WAIT_TIMEOUT_MS);
      waitTimer.unref?.();
    });
  }
}

/** Shared process-wide tunnel — exactly one public share per desktop instance. */
export const publicTunnelService = new PublicTunnelService();
