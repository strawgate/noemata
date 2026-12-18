# Pod — data reference

`k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/pods/{K8sPodName}` shows one pod's state, usage, containers, network, traffic and logs.

## Identity

- `K8sPodName` is `k8s.pod.name`; the frame's `scope.where` repeats it as `ResourceAttributes['k8s.pod.name'] = {K8sPodName:String}` so the text index narrows log reads.
- `K8sPodUid` is `k8s.pod.uid` and is the series identity of every pod and container stream. A route is by name, so a pod name that a new pod reuses (a StatefulSet replica, or a recreated pod with the same name) shows both pods' series within the window.
- `K8sPodIp` is `k8s.pod.ip`, present on every pod row since the demo collectors extract it (verified: 4,602 of 4,602 `k8s.pod.phase` rows in 30 minutes).
- `K8sWorkloadKind` and `K8sWorkloadName` name the owning workload; `K8sNodeName` and `K8sNodeUid` name the node; `K8sPodQosClass` and `K8sPodStartTime` are on the cluster receiver's pod rows (`k8s.pod.qos_class` on 9,204 of 73,104 pod rows in 30 minutes; kubeletstats rows carry neither).

## Sources

The page reads these tables:

| Table                    | Receiver         | Reads                                                                                                                                                                    |
| ------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `k8s_pod_usage`          | kubeletstats     | `PodCpuUsage`, `PodMemoryWorkingSet` and the other pod levels                                                                                                            |
| `pod_container_usage`    | kubeletstats     | `ContainerCpuUsage` and `ContainerMemoryWorkingSet`, declared on the frame over `metrics_gauge` with the identity `(K8sPodUid, K8sContainerName, MetricName)`            |
| `pod_network`            | kubeletstats     | `NetRxBytes` and `NetTxBytes`, cumulative counters declared on the frame over `metrics_sum` from `k8s.pod.network.io` by `direction`                                     |
| `k8s_pod_phase`          | cluster receiver | `PodPhaseCode`, decoded by `K8sPodPhase`, for the phase badge                                                                                                            |
| `k8s_container_status`   | cluster receiver | `ContainerReady`, `ContainerRestartCount`, requests and limits, and `K8sContainerLastTerminatedReason` for the Last exit column                                          |
| `k8s_object_events`      | events receiver  | `k8s_events` with `ObjectKind = 'Pod'` and the pod's name and namespace, declared on the frame with `disable_auto_scope`; the rail's Events row and the `events` section |
| `k8s_container_restarts` | cluster receiver | the in-window increase of `k8s.container.restarts`, declared on the frame as a `counter` over `k8s_container_status`                                                     |
| `app_logs`               | OTLP logs        | the pod's application log records (`pod_logs`)                                                                                                                           |
| `entry_requests`         | OTLP traces      | requests the pod's service instance handled (Traffic served here)                                                                                                        |

Available on the route and read by rules and guides: `k8s_pod_status` (`PodStatusReasonCode`, decoded by `K8sPodStatusReason`), `k8s_container_state` (`ContainerStatusActive` by `K8sContainerStatusReason`: CrashLoopBackOff, OOMKilled, …), `k8s_container_status_state` (`ContainerStateActive` by `K8sContainerState`), `k8s_volumes` (`VolumeAvailable` and `VolumeCapacity` per `K8sVolumeName` with `K8sVolumeType`), and the whole `k8s_events` stream (pod events were 224 of the demo's 287 events in the last 24 hours: `Pulling`, `Created`, `Started`, `Pulled`, `Killing`, and `Unhealthy`, `FailedScheduling`, `BackOff` or `Evicted` when they occur).

## Page

Facts (phase badge, workload, kind badge, node linking to the node page, namespace, containers ready, started), then four sections:

- `overview` (`pod_overview`, `pod_usage`, `pod_restarts`, `pod_network`, `pod_containers`): the rail, CPU and memory usage against request and limit with dashed rules, restarts per bucket by container beside network in and out, Containers (image beneath the name, state badge, last exit badge from `k8s.container.status.last_terminated_reason`, `argMax` by sample time, with `OOMKilled` red, `Error` amber and a dash when the container has not been terminated, window and lifetime restarts, CPU and memory with their shares of the limit tinted; a row opens the container page), and Traffic served here (requests per bucket by service) when the pod handled requests.
- `logs` (`pod_logs`): log volume by severity and the log stream; a line opens a drawer with the full message and a trace link.
- `events` (`k8s/events.templates.json#/block/object_events`): the pod's Kubernetes events latest first with type, reason, kind, object, count and message.
- `profile` (`tabs/profile.templates.json#/block/body`): profiled CPU, an on-CPU flame graph, and the top functions by self time. The frame imports the `profiles` table; see the Profiles section of the pack README.

Rule guides reuse `pod_usage`, `pod_restarts`, `pod_network` and `pod_containers`, and the `object_events` and `pod_volume` cells of `k8s/guides.templates.json`. `pod_containers` and `pod_network` bind the pod frame with a `frame` context (route and the cluster, namespace and pod params), because they read `pod_container_usage` and `pod_network`, which only the pod frame declares; the container rules (`pod_crash_looping`, `container_crash_looping`, `container_stuck_waiting`, `container_oom_killed`, `pod_cpu_limit_saturated`) observe the container route, so their instance guides render inside the container frame.

## Detections

Rules that group by `K8sClusterName`, `K8sNamespaceName` and `K8sPodName` observe this page: `pod_stuck_pending`, `pod_memory_near_limit`, `pod_evicted`, `pod_outlier_in_workload`, `pod_memory_growth`, and the volume rules `pvc_low_space`, `pvc_forecast`, `pvc_oversized` and `volume_inodes_low`. `failed_scheduling` and `probe_failures` group by the event columns `ObjectNamespace` and `ObjectName` and name this route in `observed_route`. Rules that also group by `K8sContainerName` (`pod_crash_looping`, `container_crash_looping`, `container_stuck_waiting`, `container_oom_killed`, `pod_cpu_limit_saturated`) observe the container page beneath this one; the rail shows them here as well. Container rules write `k8s.pod.uid` and `k8s.container.name` as resource attributes.

## Limits

- **Restart figures are the in-window increase of the lifetime counter.** `k8s.container.restarts` is cumulative; every stat, bar, spark and table column reads `WindowRestartCount`, and the Containers table shows the lifetime value in a separate column. A restarted container opens a new series with a new `container.id`, which is why `k8s_container_status` keys on `(K8sPodUid, K8sContainerName)`.
- **A container with no request or limit has no sample**, so its request and limit measures read `0`. The pages write `nullIf(ContainerCpuLimitCores, 0)` where an absent limit must read as absent. The `otel-demo-v3` pods declare no CPU requests or limits, so they show no CPU share of a limit.
- **`pod_logs` reads `app_logs`**, the pod's OTLP application logs, not its container stdout. `app_logs` carries no `k8s.container.name` (0 of 76.5 k rows over 2 h), so the `K8sContainerName` column is always empty.
- `OOMKilled` is an active status reason for one 30-second sample; `container_oom_killed` records it as an `appears` event.
- Pod events during a collector restart are lost; the events receiver discards events older than its own start.
