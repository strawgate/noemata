---
title: 'Run the demo'
description: 'Run the OpenTelemetry demo shop in a local Kubernetes cluster and explore its telemetry in Noemata.'
---

`noemata demo` runs the OpenTelemetry demo shop, ClickHouse, and collectors in a Kubernetes cluster inside Docker Desktop. Noemata runs on your machine and connects to ClickHouse through published ports. The CLI installs dashboards for the shop.

## Prerequisites

- **macOS with Docker Desktop** running. The CLI downloads [k3d](https://k3d.io) and `kubectl` into `~/.noemata/bin` when they are missing. The CLI stores each demo cluster's kubeconfig in its project, under `.data/demo/`, and leaves `~/.kube/config` unchanged.
- **Memory for Docker.** Docker Desktop's VM needs the memory of the profile you run, in addition to the memory running containers use (Settings › Resources):

  | Profile    | What runs                                                                         | Docker memory |
  | ---------- | --------------------------------------------------------------------------------- | ------------- |
  | `full`     | Every shop component, as the hosted demo runs it.                                 | 11 GiB        |
  | `standard` | The shop without the AI assistant, telemetry docs, and OpAMP server. The default. | 9 GiB         |
  | `slim`     | The standard profile without the Kafka pipeline and with two Locust users.        | 7 GiB         |

- **Disk and time for the first start.** The command pulls several gigabytes of ClickHouse, collector, and shop images.
- Node.js 24.15 or newer and the `noemata` CLI (`npm install -g noemata`).

## Start

```bash
noemata demo
```

`noemata demo` runs `noemata demo start`. Both forms accept the same options.

Before creating a new cluster, the command lists the services, ports, and estimated Docker memory for the selected profile, then asks whether to deploy. `--yes` and runs without a terminal deploy without asking.

The command creates the demo project (`./noemata-demo` by default) and cluster, and copies the shop frames into `@frames/`. It applies ClickHouse and the collectors. After ClickHouse answers, the command prepares the deployment; its first publication creates the telemetry tables. The platform collector starts after those tables exist. The command then applies the shop and runs `noemata compose up` against the cluster. On the first start, shop images may still be pulling. Dashboards fill in as pods become ready; `noemata demo status` shows the shop's progress.

The terminal shows status indicators with each phase's wait condition and elapsed time. Redirected output uses plain status lines. k3d and kubectl output goes to `.data/demo/start.log`; a failure includes the last 20 lines. Attached service output goes to `.data/log/<service>.log`; startup failures print the log path. In an interactive terminal, the Noemata UI opens in your browser by default. The command prints the shop address; the default is `http://localhost:18080` (see [Ports](#ports)).

The UI uses HTTPS and HTTP/2, which avoids the six-connection limit browsers apply to plain HTTP on dashboards with many panels. A new project uses [mkcert](https://github.com/FiloSottile/mkcert) when it is installed and a self-signed certificate otherwise. Browsers warn about self-signed certificates. Use `--tls mkcert`, `--tls self-signed`, or `--tls none` to set the backend on any start; omitting the flag preserves an existing project's setting. `none` serves plain HTTP.

- `--clickhouse-url <url>` writes the telemetry to a remote ClickHouse instead of a ClickHouse in the cluster; see [Remote ClickHouse](#remote-clickhouse).
- `--profile <full|standard|slim>` selects the shop components. The profile is fixed when the cluster is created; run `noemata demo rm` before choosing another profile.
- `--project <path>` sets the project directory. Without it, `start` uses the demo project that contains the current directory, or asks for one; `--yes` accepts the default.
- On an interactive first start, the CLI offers detected coding agents (Claude Code, Codex) for telemetry collection, preselected. Their sessions and dashboards then appear in the demo. If you select any agents, the setup wizard lists files they need to write outside the project, such as `~/.claude/settings.json`, and asks before writing. `--agents` installs detected agents and allows those writes; `--no-agents` installs none. `--yes` installs none.
- `--tls <mkcert|self-signed|none>` sets the TLS backend; see above.
- `--verbose` prints tool and attached service output on the terminal. `--debug` (or `--trace`) also enables diagnostic logging.
- `--detach`, `--dev` / `--prod`, `--open` / `--no-open` and `--shift-ports` work as they do for [`compose up`](../reference/cli-commands.md#compose-up).

Each new demo project gets a generated [`deployment.name`](../reference/project-config.md#deployment) with the prefix `noemata_demo_` and 8 random hexadecimal characters. The deployment name selects the ClickHouse database for the project's resources, including rollups, and determines the cluster name, such as `noemata-demo-0a1b2c3d`. Demo collectors set `k8s.cluster.name` to the cluster name on Kubernetes telemetry. The project's ClickHouse connection (`db.clickhouse.external`) records the cluster's ClickHouse ports. `.data/demo/config.json` records the profile and shop port; `.data/demo/kubeconfig` stores the cluster's kubeconfig. Starting an existing project preserves its deployment name.

Each demo project has its own cluster. To run another demo, use `noemata demo start --project <another directory>`. Docker needs enough free memory to run both clusters.

After the cluster's ClickHouse is reachable, setup records its release as `integrations.installed.clickhouse.compatibility` before preparing the deployment and telemetry tables. A start in a terminal asks before replacing a different recorded release.

The demo project works with `noemata run`, `noemata validate`, and the editor against the cluster's data. Run `noemata compose up` in the project directory to start its services again.

## Remote ClickHouse

```bash
noemata demo start --clickhouse-url https://abc123.europe-west4.gcp.clickhouse.cloud:8443
```

`--clickhouse-url <url>` takes the HTTP(S) URL of a ClickHouse server, such as a ClickHouse Cloud service. The cluster runs the collectors and shop; the collectors write to the server over the native protocol. HTTPS URLs use port 9440 with TLS, and HTTP URLs use port 9000. The ClickHouse location is fixed while the demo exists. Run `noemata demo rm` before switching between a remote and an in-cluster server or choosing another remote server.

- **Database.** The demo stores telemetry and deployment tables in a database named after its `deployment.name`. The command prepares the project's deployment, which creates the telemetry tables, before it applies the collectors. `noemata demo rm` drops the database.
- **Account.** In a terminal, the command asks for the ClickHouse account and checks the credentials. Without a terminal, it reads `NOEMATA_USERNAME` and `NOEMATA_PASSWORD`. The account is written to the project's `.env` and copied to the `clickhouse-credentials` Secret for the cluster collectors. The account needs permission to create databases, tables, and views, and to read `system.opentelemetry_span_log`.
- **ClickHouse Cloud.** The command can use an optional API key to find the service by host name, select its native port, and configure the project's collector to scrape its Prometheus endpoint. Without a terminal, the command reads the key from `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD`. Without a usable key, the demo collects no ClickHouse server metrics.
- **Compatibility.** Each start reads the server's release and records it as `integrations.installed.clickhouse.compatibility`. A start in a terminal asks before replacing a different recorded release.
- **Query spans.** The command creates a materialized view in the demo's database that copies `system.opentelemetry_span_log` into `otel_traces`. The view copies traced queries from every database on the server. ClickHouse Cloud traces 5% of queries by default.

## Ports

The default ports are `localhost:18123` for ClickHouse HTTP, `localhost:19000` for the native protocol, and `localhost:18080` for the shop. A demo with a remote ClickHouse publishes only the shop port. If any port is unavailable, the CLI tries uniform offsets from 0 through 99 and uses the first set of ports that is free. It skips ports published by other k3d clusters, including stopped clusters. The project records the ports it chose, and `noemata demo status` prints them.

The demo project's Noemata server and collector use Noemata's default ports, including `3210` for the UI and `4317`/`4318` for OTLP. If another process holds a required port and no managed service is already running, `noemata demo start` offers to shift the managed ports to the next free `+100` band. Pass `--shift-ports` to apply the shift without a terminal prompt.

## Stop, resume, delete

```bash
noemata demo stop     # stop Noemata and pause the cluster; the data stays
noemata demo start    # resume
noemata demo status   # the cluster, its pods and image pulls, and the running services
noemata demo rm       # delete the cluster with its data, a remote demo's database, and the project's Noemata files
```

Run these commands in the demo project, or pass `--project <path>`. `stop` pauses the cluster and preserves its data. `rm` deletes the cluster and its data, drops the remote demo database when applicable, then removes Noemata-owned files from the demo project, including deployment revisions and the resource ledger in `.shared/`. The next `start` creates a new cluster and downloads the images again because k3s stores images in each cluster node's containerd.

## What runs where

| In the cluster                                                                                                                                         | On your machine                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| ClickHouse (namespace `otel-demo`), with a 20 GiB volume and a 2 GiB memory request                                                                    | The Noemata server and UI, from the demo project                                             |
| The central collector, node agent, cluster collector, and an eBPF profiler that records the CPU profiles of the cluster's processes in `otel_profiles` | A managed OpenTelemetry collector that sends your machine's telemetry to the same ClickHouse |
| The OpenTelemetry demo shop (namespace `otel-demo-v3`) and its collector, which writes to ClickHouse directly                                          | The demo frames: the `otel-demo` hub and the shop's service pages                            |

The manifests, the shop values and the frames are the `@noemata/demo` package that ships with the CLI; the hosted demo deploys the same package.
