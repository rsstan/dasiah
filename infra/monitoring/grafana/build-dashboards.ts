// Writes the provisioned Grafana dashboards (infra/monitoring/grafana/dashboards/*.json). The panels
// are described here once, so both dashboards follow the same layout; run after changing a panel:
//   pnpm monitoring:dashboards
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve(import.meta.dirname, 'dashboards');
const DS = { type: 'prometheus', uid: 'prometheus' };
const LOKI = { type: 'loki', uid: 'loki' };

type Query = readonly [expr: string, legend: string];

interface PanelSpec {
  readonly title: string;
  readonly queries: readonly Query[];
  readonly unit: string;
  readonly x: number;
  readonly y: number;
  readonly w?: number;
  readonly h?: number;
  readonly stat?: boolean;
  /** A panel of log lines (Loki) instead of a chart. */
  readonly logs?: boolean;
  /** Loki instead of Prometheus. */
  readonly loki?: boolean;
  readonly description?: string;
}

function panel(id: number, p: PanelSpec): Record<string, unknown> {
  const source = p.loki === true || p.logs === true ? LOKI : DS;
  const base = {
    id,
    type: p.logs === true ? 'logs' : p.stat === true ? 'stat' : 'timeseries',
    title: p.title,
    description: p.description ?? '',
    datasource: source,
    gridPos: { x: p.x, y: p.y, w: p.w ?? 12, h: p.h ?? 8 },
    targets: p.queries.map(([expr, legendFormat], i) => ({
      refId: String.fromCharCode(65 + i),
      datasource: source,
      expr,
      legendFormat,
    })),
  };
  if (p.logs === true) {
    return {
      ...base,
      options: {
        showTime: true,
        wrapLogMessage: true,
        prettifyLogMessage: false,
        enableLogDetails: true,
        sortOrder: 'Ascending',
        dedupStrategy: 'none',
      },
    };
  }
  if (p.stat === true) {
    return {
      ...base,
      options: { colorMode: 'background', graphMode: 'none', reduceOptions: { calcs: ['lastNotNull'] } },
      fieldConfig: {
        defaults: {
          unit: p.unit,
          mappings: [
            { type: 'value', options: { '0': { text: 'down', color: 'red' }, '1': { text: 'up', color: 'green' } } },
          ],
          thresholds: {
            mode: 'absolute',
            steps: [
              { color: 'red', value: null },
              { color: 'green', value: 1 },
            ],
          },
        },
        overrides: [],
      },
    };
  }
  return {
    ...base,
    options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
    fieldConfig: { defaults: { unit: p.unit }, overrides: [] },
  };
}

function dashboard(
  uid: string,
  title: string,
  description: string,
  specs: readonly PanelSpec[],
  variables: readonly Record<string, unknown>[] = [],
) {
  return {
    templating: { list: variables },
    uid,
    title,
    description,
    tags: ['dasiah'],
    timezone: 'browser',
    schemaVersion: 41,
    refresh: '30s',
    time: { from: 'now-6h', to: 'now' },
    panels: specs.map((s, i) => panel(i + 1, s)),
  };
}

const NOT_HEALTH = 'route!~"/health/.*"';
const BY_SERVICE = '{{service}}';
const COMPOSE = 'container_label_com_docker_compose_service';
const NET = 'device!~"lo|veth.*|br-.*|docker.*"';

const services = dashboard(
  'dasiah-services',
  'Services',
  'The gateway and the four services: availability, traffic, errors, latency, memory, maps and caches.',
  [
    {
      title: 'Up',
      queries: [['up{job="services"}', BY_SERVICE]],
      unit: 'none',
      x: 0,
      y: 0,
      w: 24,
      h: 4,
      stat: true,
      description: '1 = Prometheus reached /metrics of the service at the last scrape.',
    },
    {
      title: 'Requests per second',
      queries: [[`sum by (service) (rate(http_request_duration_seconds_count{${NOT_HEALTH}}[5m]))`, BY_SERVICE]],
      unit: 'reqps',
      x: 0,
      y: 4,
    },
    {
      title: 'Share of 5xx answers',
      queries: [
        [
          `sum by (service) (rate(http_request_duration_seconds_count{status=~"5..",${NOT_HEALTH}}[5m]))` +
            ` / sum by (service) (rate(http_request_duration_seconds_count{${NOT_HEALTH}}[5m]))`,
          BY_SERVICE,
        ],
      ],
      unit: 'percentunit',
      x: 12,
      y: 4,
    },
    {
      title: 'Latency, 95th percentile',
      queries: [
        [
          `histogram_quantile(0.95, sum by (service, le) (rate(http_request_duration_seconds_bucket{${NOT_HEALTH}}[5m])))`,
          BY_SERVICE,
        ],
      ],
      unit: 's',
      x: 0,
      y: 12,
    },
    {
      title: 'Memory (resident)',
      queries: [['process_resident_memory_bytes{job="services"}', BY_SERVICE]],
      unit: 'bytes',
      x: 12,
      y: 12,
    },
    {
      title: 'Maps per minute by outcome',
      queries: [['sum by (outcome) (rate(calculations_total[5m])) * 60', '{{outcome}}']],
      unit: 'none',
      x: 0,
      y: 20,
      description: 'cached: an earlier map; computed: new; running: the same map was being computed; failed.',
    },
    {
      title: 'Time to compute a map, 95th percentile',
      queries: [
        ['histogram_quantile(0.95, sum by (city, le) (rate(calculation_duration_seconds_bucket[15m])))', '{{city}}'],
      ],
      unit: 's',
      x: 12,
      y: 20,
    },
    {
      title: 'Cache hit ratio',
      queries: [
        [
          'sum by (cache) (rate(cache_requests_total{result="hit"}[15m])) / sum by (cache) (rate(cache_requests_total[15m]))',
          '{{cache}}',
        ],
      ],
      unit: 'percentunit',
      x: 0,
      y: 28,
    },
    {
      title: 'Event loop lag, 99th percentile',
      queries: [['nodejs_eventloop_lag_p99_seconds{job="services"}', BY_SERVICE]],
      unit: 's',
      x: 12,
      y: 28,
    },
  ],
);

const server = dashboard(
  'dasiah-server',
  'Server and containers',
  'The VPS (node-exporter) and every container on it (cAdvisor).',
  [
    {
      title: 'CPU busy',
      queries: [['100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])))', 'CPU']],
      unit: 'percent',
      x: 0,
      y: 0,
    },
    {
      title: 'Memory used',
      queries: [
        ['100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)', 'memory'],
        ['100 * (1 - node_memory_SwapFree_bytes / node_memory_SwapTotal_bytes)', 'swap'],
      ],
      unit: 'percent',
      x: 12,
      y: 0,
    },
    {
      title: 'Disk used',
      queries: [
        [
          '100 * (1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"})',
          '{{mountpoint}}',
        ],
      ],
      unit: 'percent',
      x: 0,
      y: 8,
    },
    {
      title: 'Load',
      queries: [
        ['node_load1', '1 min'],
        ['node_load5', '5 min'],
        ['count(node_cpu_seconds_total{mode="idle"})', 'CPU cores'],
      ],
      unit: 'none',
      x: 12,
      y: 8,
    },
    {
      title: 'Network',
      queries: [
        [`rate(node_network_receive_bytes_total{${NET}}[5m])`, 'in {{device}}'],
        [`rate(node_network_transmit_bytes_total{${NET}}[5m])`, 'out {{device}}'],
      ],
      unit: 'Bps',
      x: 0,
      y: 16,
    },
    {
      title: 'Containers: CPU (cores)',
      queries: [
        [`sum by (${COMPOSE}) (rate(container_cpu_usage_seconds_total{${COMPOSE}!=""}[5m]))`, `{{${COMPOSE}}}`],
      ],
      unit: 'none',
      x: 12,
      y: 16,
    },
    {
      title: 'Containers: memory',
      queries: [[`sum by (${COMPOSE}) (container_memory_working_set_bytes{${COMPOSE}!=""})`, `{{${COMPOSE}}}`]],
      unit: 'bytes',
      x: 0,
      y: 24,
      w: 24,
    },
  ],
);

/** A variable whose values come from a Loki label. */
const lokiLabel = (name: string, label: string) => ({
  name,
  label,
  type: 'query',
  datasource: LOKI,
  query: { label, refId: 'LokiVariableQueryEditor-VariableQuery', type: 1 },
  includeAll: true,
  allValue: '.+',
  multi: true,
  current: { selected: true, text: ['All'], value: ['$__all'] },
  refresh: 2,
});

const SELECTED = 'service=~"$service", level=~"$level"';
const logs = dashboard(
  'dasiah-logs',
  'Logs',
  'Logs of every container (Loki). Paste a correlation id (the X-Correlation-Id header, or "Reference" in an error message of the web page) to see one request in every service.',
  [
    {
      title: 'Log lines per minute',
      queries: [[`sum by (service, level) (count_over_time({${SELECTED}}[1m]))`, '{{service}} {{level}}']],
      unit: 'none',
      x: 0,
      y: 0,
      w: 24,
      h: 6,
      loki: true,
    },
    {
      title: 'One request in every service (correlation id)',
      queries: [['{service=~".+"} | correlation_id="$correlation_id"', '']],
      unit: 'none',
      x: 0,
      y: 6,
      w: 24,
      h: 12,
      logs: true,
      description: 'Empty until a correlation id is entered above.',
    },
    {
      title: 'Logs (service, level, text)',
      queries: [[`{${SELECTED}} |~ "(?i)$search"`, '']],
      unit: 'none',
      x: 0,
      y: 18,
      w: 24,
      h: 14,
      logs: true,
    },
  ],
  [
    { name: 'correlation_id', label: 'Correlation id', type: 'textbox', query: '', current: { text: '', value: '' } },
    lokiLabel('service', 'service'),
    lokiLabel('level', 'level'),
    { name: 'search', label: 'Text', type: 'textbox', query: '', current: { text: '', value: '' } },
  ],
);

for (const [name, board] of [
  ['services', services],
  ['server', server],
  ['logs', logs],
] as const) {
  writeFileSync(resolve(OUT, `${name}.json`), `${JSON.stringify(board, null, 2)}\n`);
  console.log(`wrote infra/monitoring/grafana/dashboards/${name}.json`);
}
