import net from 'node:net';
import * as clack from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_BASE_PORT, WORKTREE_OFFSET_ENV } from '@noemata/workspace/worktree.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ServerBinding } from '../noemata/server_binding.ts';
import * as ports from './check_ports.ts';
import { applyPortOffset, offerPortShift } from './port_shift.ts';

describe('applyPortOffset', () => {
  it('pins binary ClickHouse, binary collector, and the local app to default + offset', () => {
    const config: ProjectConfig = {
      db: { clickhouse: { binary: {} } },
      collect: { collector: { binary: {} } },
      app: { local: { port: 'auto', tls: 'none' } },
      fs: { remote: {} },
    };

    const next = applyPortOffset(config, 100, { shiftServerPort: true, worktreePortOffset: 0 });

    expect(next.db).toEqual({
      clickhouse: {
        binary: {
          http_port: 8223,
          native_port: 9100,
          prometheus_port: 9463,
          keeper_port: 9281,
          keeper_raft_port: 9350,
        },
      },
    });
    expect(next.collect).toEqual({
      collector: { binary: { http_port: 4418, grpc_port: 4417 } },
    });
    // Off the constant, not a literal: this assertion is about "default +
    // offset", and hard-coding the sum silently rots when the default moves.
    expect(next.app).toEqual({ local: { port: SERVER_BASE_PORT + 100, tls: 'none' } });
    // Untouched.
    expect(next.fs).toEqual({ remote: {} });
  });

  it('shifts already-pinned ports off their current value, not off the defaults', () => {
    const config: ProjectConfig = {
      db: { clickhouse: { binary: { http_port: 8500, native_port: 9500 } } },
      collect: { collector: { binary: { http_port: 4500, grpc_port: 4501 } } },
      app: { local: { port: 3500, tls: 'none' } },
    };

    const next = applyPortOffset(config, 200, { shiftServerPort: true, worktreePortOffset: 0 });

    expect(next.db).toEqual({
      clickhouse: {
        binary: {
          http_port: 8700,
          native_port: 9700,
          prometheus_port: 9563,
        },
      },
    });
    expect(next.collect).toEqual({
      collector: { binary: { http_port: 4700, grpc_port: 4701 } },
    });
    expect(next.app).toEqual({ local: { port: 3700, tls: 'none' } });
  });

  it('leaves the server port alone when it is not the project that decides it', () => {
    // A port fixed by `server.overrides.yml` or `NOEMATA_API_SERVER_PORT` does
    // not move with the stack, so writing a new one here would change the file
    // and nothing else.
    const config: ProjectConfig = {
      db: { clickhouse: { binary: { http_port: 8500, native_port: 9500 } } },
      app: { local: { port: 3500, tls: 'none' } },
    };

    const next = applyPortOffset(config, 100, { shiftServerPort: false, worktreePortOffset: 0 });

    expect(next.db).toEqual({
      clickhouse: {
        binary: {
          http_port: 8600,
          native_port: 9600,
          prometheus_port: 9463,
        },
      },
    });
    expect(next.app).toEqual({ local: { port: 3500, tls: 'none' } });
  });

  it('pins no Keeper ports for an fs.local project, whose ClickHouse runs no Keeper', () => {
    const config: ProjectConfig = {
      db: { clickhouse: { binary: {} } },
      fs: { local: {} },
    };

    expect(
      applyPortOffset(config, 100, { shiftServerPort: true, worktreePortOffset: 0 }).db,
    ).toEqual({
      clickhouse: { binary: { http_port: 8223, native_port: 9100, prometheus_port: 9463 } },
    });
  });

  it('leaves external ClickHouse (no managed port) untouched', () => {
    const config: ProjectConfig = {
      db: { clickhouse: { external: { hosts: 'http://ch:8123' } } },
      fs: { remote: {} },
    };

    expect(applyPortOffset(config, 100, { shiftServerPort: true, worktreePortOffset: 0 })).toEqual(
      config,
    );
  });
});

describe('offerPortShift', () => {
  const servers: net.Server[] = [];

  // A `NOEMATA_WORKTREE_OFFSET` in the environment would move the `'auto'` ports.
  beforeEach(() => {
    vi.stubEnv(WORKTREE_OFFSET_ENV, '0');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  });

  /** Bind `127.0.0.1:port` and keep it occupied until teardown. */
  async function occupy(port: number): Promise<void> {
    const server = net.createServer();
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
  }

  /** A binary ClickHouse plus a local UI server, both on literal ports. */
  function project(clickhousePort: number, serverPort: number): Project {
    return {
      name: 'test',
      dir: '/tmp/does-not-matter',
      config: {
        db: { clickhouse: { binary: { http_port: clickhousePort, native_port: 19123 } } },
        app: { local: { port: serverPort } },
      },
      local: {},
      worktreeName: null,
    };
  }

  function binding(port: number, portFromProject: boolean): ServerBinding {
    return { port, hostname: '127.0.0.1', scheme: 'http', portFromProject };
  }

  /** The non-interactive path reports the band it would have taken; read it back. */
  function logged(spy: { mock: { calls: unknown[][] } }): string {
    return spy.mock.calls.map((call) => String(call[0])).join('\n');
  }

  it('never proposes a band that lands a service on the pinned server port', async () => {
    // The server is pinned at ClickHouse's port + 100, and free — nothing binds
    // it until the server starts. Shifting by +100 would probe it as available
    // and write ClickHouse onto the port the server is about to take.
    const info = vi.spyOn(clack.log, 'info').mockImplementation(() => {});
    const [clickhousePort, serverPort] = [18123, 18223];

    await offerPortShift(project(clickhousePort, serverPort), {
      consent: 'no',
      server: binding(serverPort, false),
      services: ['clickhouse', 'noemata'],
    });

    expect(logged(info)).toContain('+200');
    expect(logged(info)).not.toContain('+100');
  });

  it('applies the shift without asking under --shift-ports', async () => {
    const info = vi.spyOn(clack.log, 'info').mockImplementation(() => {});
    vi.spyOn(ports, 'isPortAvailable').mockImplementation(async (port) => port !== 18124);

    const outcome = await offerPortShift(project(18124, 18824), {
      consent: 'yes',
      server: binding(18824, true),
      services: ['clickhouse', 'noemata'],
    });

    expect(outcome).toMatchObject({
      shifted: {
        db: { clickhouse: { binary: { http_port: 18224, native_port: 19223 } } },
        app: { local: { port: 18924 } },
      },
    });
    expect(logged(info)).toContain('Shifting Noemata');
  });

  it('refuses to shift when a pinned port a starting service needs is taken', async () => {
    const warn = vi.spyOn(clack.log, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(clack.log, 'info').mockImplementation(() => {});
    await occupy(18821);

    const outcome = await offerPortShift(project(18123, 18821), {
      consent: 'no',
      server: binding(18821, false),
      services: ['clickhouse', 'noemata'],
    });

    // `immovable`, not `declined`: `up` skips the generic "move Noemata onto
    // other ports with `noemata config`" remedy, which cannot reach this port.
    expect(outcome).toEqual({ immovable: {} });
    expect(logged(warn)).toContain('fixed at 127.0.0.1:18821');
    // No band was proposed: no offset can move a port this project doesn't own.
    expect(info).not.toHaveBeenCalled();
  });

  it('ignores a taken pinned port when its service is not part of this run', async () => {
    // `up --only clickhouse`: the UI server isn't starting, so whoever holds its
    // port is irrelevant to whether ClickHouse can be moved somewhere free.
    const warn = vi.spyOn(clack.log, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(clack.log, 'info').mockImplementation(() => {});
    await occupy(18822);

    await offerPortShift(project(18123, 18822), {
      consent: 'no',
      server: binding(18822, false),
      services: ['clickhouse'],
    });

    expect(warn).not.toHaveBeenCalled();
    expect(logged(info)).toContain('would work');
  });
});
