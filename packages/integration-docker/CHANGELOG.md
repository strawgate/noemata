# @noemata/integration-docker

## 0.4.0

### Minor Changes

- 442ab24: `@noemata/integration-docker@0.4.0` is compatible with `noemata` `0.4.x`. Its frames and collector configuration are the same as in `0.3.0`.

## 0.3.0

### Minor Changes

- 856bc6d: `@noemata/integration-docker@0.3.0` is compatible with `noemata` `0.3.x`. Its frames and collector configuration are the same as in `0.2.0`.

## 0.2.0

### Minor Changes

- 70988b0: `@noemata/integration-docker@0.2.0` collects per-container CPU, memory, network, and block-I/O metrics through the collector's `docker_stats` receiver. It installs its frame pack at `@frames/docker/`. Install it with `noemata integration add @noemata/integration-docker`. It is compatible with `noemata` `0.2.x`.
