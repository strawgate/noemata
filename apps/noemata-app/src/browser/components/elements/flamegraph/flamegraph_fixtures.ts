/**
 * Synthetic profiles for the flame graph stories and tests: stacks sampled
 * from a small call graph of three services (Go, Python, Java) with kernel and
 * unsymbolized native frames, folded into one row per node the way the
 * profiles query folds them. Seeded, so every render draws the same profile.
 */

/** One folded node, the row shape `@block/flamegraph` reads. */
export interface FlameFixtureRow {
  node_id: number;
  parent_id: number | null;
  label: string;
  /** CPU time in milliseconds. */
  value: number;
  self: number;
  frame_type: string | null;
  detail: string | null;
}

interface Fn {
  type: string | null;
  detail?: string;
  /** Relative weight of a sample ending in this function. */
  self: number;
  callees: [name: string, weight: number][];
}

/** One sample is 50 ms of CPU time at the profiler's 20 Hz. */
const SAMPLE_MS = 50;

const KERNEL_SEND: [string, number][] = [['entry_SYSCALL_64_after_hwframe', 1]];

const CALL_GRAPH: Record<string, Fn> = {
  checkout: {
    type: null,
    self: 0,
    callees: [
      ['runtime.goexit', 9],
      ['runtime.gcBgMarkWorker', 2],
    ],
  },
  'runtime.goexit': {
    type: 'go',
    detail: 'runtime/asm_amd64.s:1700',
    self: 0,
    callees: [['net/http.(*conn).serve', 1]],
  },
  'net/http.(*conn).serve': {
    type: 'go',
    detail: 'net/http/server.go:2092',
    self: 1,
    callees: [
      ['net/http.serverHandler.ServeHTTP', 8],
      ['net/http.(*conn).readRequest', 2],
    ],
  },
  'net/http.(*conn).readRequest': {
    type: 'go',
    detail: 'net/http/server.go:1009',
    self: 1,
    callees: [['bufio.(*Reader).Peek', 1]],
  },
  'bufio.(*Reader).Peek': {
    type: 'go',
    detail: 'bufio/bufio.go:149',
    self: 1,
    callees: [['syscall.Syscall', 2]],
  },
  'net/http.serverHandler.ServeHTTP': {
    type: 'go',
    detail: 'net/http/server.go:3142',
    self: 0,
    callees: [['main.(*checkout).PlaceOrder', 1]],
  },
  'main.(*checkout).PlaceOrder': {
    type: 'go',
    detail: 'checkout/main.go:241',
    self: 1,
    callees: [
      ['main.(*checkout).chargeCard', 4],
      ['main.(*checkout).prepareOrderItemsAndShippingQuoteFromCart', 5],
      ['encoding/json.Marshal', 3],
      ['runtime.mallocgc', 2],
    ],
  },
  'main.(*checkout).chargeCard': {
    type: 'go',
    detail: 'checkout/main.go:412',
    self: 0,
    callees: [['google.golang.org/grpc.(*ClientConn).Invoke', 1]],
  },
  'main.(*checkout).prepareOrderItemsAndShippingQuoteFromCart': {
    type: 'go',
    detail: 'checkout/main.go:318',
    self: 1,
    callees: [
      ['google.golang.org/grpc.(*ClientConn).Invoke', 3],
      ['main.(*checkout).convertCurrency', 2],
    ],
  },
  'main.(*checkout).convertCurrency': {
    type: 'go',
    detail: 'checkout/money.go:77',
    self: 2,
    callees: [['google.golang.org/grpc.(*ClientConn).Invoke', 2]],
  },
  'google.golang.org/grpc.(*ClientConn).Invoke': {
    type: 'go',
    detail: 'google.golang.org/grpc@v1.70.0/call.go:35',
    self: 1,
    callees: [
      ['google.golang.org/protobuf/proto.MarshalOptions.marshal', 2],
      ['google.golang.org/grpc/internal/transport.(*http2Client).Write', 3],
    ],
  },
  'google.golang.org/protobuf/proto.MarshalOptions.marshal': {
    type: 'go',
    detail: 'google.golang.org/protobuf@v1.36.0/proto/encode.go:166',
    self: 3,
    callees: [['runtime.mallocgc', 1]],
  },
  'google.golang.org/grpc/internal/transport.(*http2Client).Write': {
    type: 'go',
    detail: 'google.golang.org/grpc@v1.70.0/internal/transport/http2_client.go:1091',
    self: 1,
    callees: [['syscall.Syscall', 3]],
  },
  'encoding/json.Marshal': {
    type: 'go',
    detail: 'encoding/json/encode.go:161',
    self: 2,
    callees: [
      ['reflect.Value.Field', 2],
      ['runtime.mallocgc', 1],
    ],
  },
  'reflect.Value.Field': { type: 'go', detail: 'reflect/value.go:1271', self: 1, callees: [] },
  'runtime.mallocgc': {
    type: 'go',
    detail: 'runtime/malloc.go:1004',
    self: 3,
    callees: [['runtime.(*mcache).nextFree', 1]],
  },
  'runtime.(*mcache).nextFree': {
    type: 'go',
    detail: 'runtime/malloc.go:891',
    self: 1,
    callees: [['runtime.(*mcache).refill', 1]],
  },
  'runtime.(*mcache).refill': { type: 'go', detail: 'runtime/mcache.go:181', self: 1, callees: [] },
  'runtime.gcBgMarkWorker': {
    type: 'go',
    detail: 'runtime/mgc.go:1412',
    self: 0,
    callees: [['runtime.gcDrain', 1]],
  },
  'runtime.gcDrain': {
    type: 'go',
    detail: 'runtime/mgcmark.go:1191',
    self: 1,
    callees: [
      ['runtime.scanobject', 3],
      ['runtime.markroot', 1],
    ],
  },
  'runtime.scanobject': { type: 'go', detail: 'runtime/mgcmark.go:1446', self: 4, callees: [] },
  'runtime.markroot': { type: 'go', detail: 'runtime/mgcmark.go:174', self: 1, callees: [] },
  'syscall.Syscall': {
    type: 'go',
    detail: 'syscall/syscall_linux.go:73',
    self: 0,
    callees: KERNEL_SEND,
  },
  entry_SYSCALL_64_after_hwframe: { type: 'kernel', self: 0, callees: [['do_syscall_64', 1]] },
  do_syscall_64: {
    type: 'kernel',
    self: 0,
    callees: [
      ['__x64_sys_sendto', 3],
      ['__x64_sys_recvfrom', 2],
      ['__x64_sys_epoll_wait', 1],
    ],
  },
  __x64_sys_sendto: { type: 'kernel', self: 0, callees: [['tcp_sendmsg', 1]] },
  tcp_sendmsg: { type: 'kernel', self: 1, callees: [['tcp_write_xmit', 2]] },
  tcp_write_xmit: { type: 'kernel', self: 1, callees: [['__dev_queue_xmit', 1]] },
  __dev_queue_xmit: { type: 'kernel', self: 2, callees: [] },
  __x64_sys_recvfrom: { type: 'kernel', self: 1, callees: [['tcp_recvmsg', 1]] },
  tcp_recvmsg: { type: 'kernel', self: 2, callees: [['skb_copy_datagram_iter', 1]] },
  skb_copy_datagram_iter: { type: 'kernel', self: 1, callees: [] },
  __x64_sys_epoll_wait: { type: 'kernel', self: 1, callees: [['do_epoll_wait', 1]] },
  do_epoll_wait: { type: 'kernel', self: 1, callees: [] },

  recommendation: { type: null, self: 0, callees: [['_start', 1]] },
  _start: { type: 'native', self: 0, callees: [['__libc_start_main', 1]] },
  __libc_start_main: { type: 'native', self: 0, callees: [['Py_RunMain', 1]] },
  Py_RunMain: { type: 'native', self: 0, callees: [['<module>', 1]] },
  '<module>': {
    type: 'cpython',
    detail: 'recommendation_server.py:1',
    self: 0,
    callees: [['serve', 1]],
  },
  serve: {
    type: 'cpython',
    detail: 'recommendation_server.py:131',
    self: 0,
    callees: [['_serve', 1]],
  },
  _serve: {
    type: 'cpython',
    detail: 'grpc/_server.py:1210',
    self: 1,
    callees: [['_process_event_and_continue', 1]],
  },
  _process_event_and_continue: {
    type: 'cpython',
    detail: 'grpc/_server.py:1172',
    self: 0,
    callees: [['ListRecommendations', 1]],
  },
  ListRecommendations: {
    type: 'cpython',
    detail: 'recommendation_server.py:58',
    self: 1,
    callees: [
      ['get_product_list', 4],
      ['sample', 1],
      ['_PyObject_Malloc', 1],
    ],
  },
  get_product_list: {
    type: 'cpython',
    detail: 'recommendation_server.py:94',
    self: 2,
    callees: [
      ['__call__', 3],
      ['<listcomp>', 2],
    ],
  },
  '<listcomp>': { type: 'cpython', detail: 'recommendation_server.py:101', self: 3, callees: [] },
  __call__: {
    type: 'cpython',
    detail: 'grpc/_channel.py:1176',
    self: 1,
    callees: [['_blocking', 1]],
  },
  _blocking: {
    type: 'cpython',
    detail: 'grpc/_channel.py:1162',
    self: 1,
    callees: [
      ['0x7f3a21c4e2f0', 2],
      ['SSL_write', 1],
    ],
  },
  '0x7f3a21c4e2f0': {
    type: 'unsymbolized',
    detail: 'cygrpc.cpython-312-x86_64-linux-gnu.so',
    self: 2,
    callees: [['__x64_sys_recvfrom', 1]],
  },
  SSL_write: { type: 'native', detail: 'libssl.so.3', self: 1, callees: [['0x7f3a1f8b11a0', 1]] },
  '0x7f3a1f8b11a0': {
    type: 'unsymbolized',
    detail: 'libcrypto.so.3',
    self: 3,
    callees: [],
  },
  sample: { type: 'cpython', detail: 'random.py:413', self: 2, callees: [] },
  _PyObject_Malloc: { type: 'native', detail: 'python3.12', self: 1, callees: [] },

  ad: {
    type: null,
    self: 0,
    callees: [
      ['java.lang.Thread.run', 5],
      ['GangWorker::run', 2],
    ],
  },
  'java.lang.Thread.run': {
    type: 'jvm',
    detail: 'Thread.java:1583',
    self: 0,
    callees: [['java.util.concurrent.ThreadPoolExecutor.runWorker', 1]],
  },
  'java.util.concurrent.ThreadPoolExecutor.runWorker': {
    type: 'jvm',
    detail: 'ThreadPoolExecutor.java:1144',
    self: 0,
    callees: [['io.grpc.internal.SerializingExecutor.run', 1]],
  },
  'io.grpc.internal.SerializingExecutor.run': {
    type: 'jvm',
    detail: 'SerializingExecutor.java:133',
    self: 1,
    callees: [['oteldemo.AdService$AdServiceImpl.getAds', 1]],
  },
  'oteldemo.AdService$AdServiceImpl.getAds': {
    type: 'jvm',
    detail: 'AdService.java:150',
    self: 1,
    callees: [
      ['oteldemo.AdService.getAdsByCategory', 3],
      ['oteldemo.AdService.getRandomAds', 2],
      ['com.google.protobuf.GeneratedMessageV3.writeTo', 1],
    ],
  },
  'oteldemo.AdService.getAdsByCategory': {
    type: 'jvm',
    detail: 'AdService.java:238',
    self: 1,
    callees: [['java.util.HashMap.get', 2]],
  },
  'java.util.HashMap.get': { type: 'jvm', detail: 'HashMap.java:568', self: 2, callees: [] },
  'oteldemo.AdService.getRandomAds': {
    type: 'jvm',
    detail: 'AdService.java:248',
    self: 2,
    callees: [['java.util.Random.nextInt', 1]],
  },
  'java.util.Random.nextInt': { type: 'jvm', detail: 'Random.java:322', self: 1, callees: [] },
  'com.google.protobuf.GeneratedMessageV3.writeTo': {
    type: 'jvm',
    detail: 'GeneratedMessageV3.java:3197',
    self: 1,
    callees: [
      ['syscall.Syscall', 0],
      ['entry_SYSCALL_64_after_hwframe', 1],
    ],
  },
  'GangWorker::run': {
    type: 'native',
    detail: 'libjvm.so',
    self: 0,
    callees: [['G1ParTask::work', 1]],
  },
  'G1ParTask::work': {
    type: 'native',
    detail: 'libjvm.so',
    self: 1,
    callees: [['G1ParScanThreadState::trim_queue', 2]],
  },
  'G1ParScanThreadState::trim_queue': {
    type: 'native',
    detail: 'libjvm.so',
    self: 3,
    callees: [],
  },
};

const SERVICES: [string, number][] = [
  ['checkout', 5],
  ['recommendation', 3],
  ['ad', 2],
];

/** Mulberry32, a small seeded generator, so fixtures are stable across renders. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: () => number, options: [T, number][]): T {
  const total = options.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [option, weight] of options) {
    roll -= weight;
    if (roll < 0) {
      return option;
    }
  }
  return options[options.length - 1]![0];
}

/** Samples root-first stacks from the call graph. */
function sampleStacks(samples: number, seed: number): string[][] {
  const random = seededRandom(seed);
  const stacks: string[][] = [];
  for (let i = 0; i < samples; i++) {
    const stack = [pick(random, SERVICES)];
    for (;;) {
      const fn = CALL_GRAPH[stack[stack.length - 1]!]!;
      const choices: [string | null, number][] = [[null, fn.self], ...fn.callees];
      const next = pick(random, choices);
      if (next === null || stack.length >= 48) {
        break;
      }
      stack.push(next);
    }
    stacks.push(stack);
  }
  return stacks;
}

interface TrieNode {
  row: FlameFixtureRow;
  children: Map<string, TrieNode>;
}

/** Folds root-first stacks into one row per call path, as the profiles query does. */
function foldStacks(
  stacks: readonly string[][],
  frameOf: (label: string) => { type: string | null; detail: string | null },
  sampleValue: number,
): FlameFixtureRow[] {
  const rows: FlameFixtureRow[] = [];
  const roots = new Map<string, TrieNode>();
  for (const stack of stacks) {
    let level = roots;
    let parent: TrieNode | null = null;
    for (const label of stack) {
      let node = level.get(label);
      if (node === undefined) {
        const frame = frameOf(label);
        node = {
          row: {
            node_id: rows.length,
            parent_id: parent === null ? null : parent.row.node_id,
            label,
            value: 0,
            self: 0,
            frame_type: frame.type,
            detail: frame.detail,
          },
          children: new Map(),
        };
        rows.push(node.row);
        level.set(label, node);
      }
      node.row.value += sampleValue;
      parent = node;
      level = node.children;
    }
    parent!.row.self += sampleValue;
  }
  return rows;
}

/** The three-service profile, folded. */
export function serviceProfile(samples = 20_000, seed = 7): FlameFixtureRow[] {
  return foldStacks(
    sampleStacks(samples, seed),
    (label) => ({
      type: CALL_GRAPH[label]?.type ?? null,
      detail: CALL_GRAPH[label]?.detail ?? null,
    }),
    SAMPLE_MS,
  );
}

const WORDS = [
  'parse',
  'render',
  'layout',
  'encode',
  'decode',
  'flush',
  'read',
  'write',
  'hash',
  'merge',
  'sort',
  'scan',
  'compress',
  'resolve',
  'dispatch',
  'commit',
];
const TYPES = ['native', 'go', 'jvm', 'cpython', 'kernel', 'rust'];

/**
 * A wide random tree of about `nodes` nodes, for the large-profile story:
 * each node splits its value over a random number of callees, so the tree has
 * the long tail of small frames a real fleet-wide profile has.
 */
export function wideProfile(nodes = 40_000, seed = 11): FlameFixtureRow[] {
  const random = seededRandom(seed);
  const rows: FlameFixtureRow[] = [];
  const queue: { id: number; depth: number }[] = [];
  const add = (parent: number | null, depth: number, value: number) => {
    const id = rows.length;
    const word = WORDS[Math.floor(random() * WORDS.length)]!;
    const module = WORDS[Math.floor(random() * WORDS.length)]!;
    rows.push({
      node_id: id,
      parent_id: parent,
      label: `${module}::${word}_${id % 97}`,
      value,
      self: value,
      frame_type: TYPES[Math.floor(random() * TYPES.length)]!,
      detail: `src/${module}/${word}.rs:${1 + (id % 400)}`,
    });
    queue.push({ id, depth });
  };
  add(null, 0, 1_000_000);
  for (let head = 0; head < queue.length && rows.length < nodes; head++) {
    const { id, depth } = queue[head]!;
    const node = rows[id]!;
    if (depth >= 40) {
      continue;
    }
    const fanOut = 1 + Math.floor(random() * (depth < 3 ? 6 : 3));
    let remaining = node.value * (0.75 + random() * 0.25);
    for (let c = 0; c < fanOut && rows.length < nodes; c++) {
      const share = c === fanOut - 1 ? remaining : remaining * (0.2 + random() * 0.6);
      if (share < 1) {
        break;
      }
      remaining -= share;
      node.self -= share;
      add(id, depth + 1, Math.round(share));
    }
  }
  for (const row of rows) {
    row.self = Math.max(0, Math.round(row.self));
  }
  return rows;
}
