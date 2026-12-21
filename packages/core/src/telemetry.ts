import { metrics } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {
  BatchSpanProcessor,
  NodeTracerProvider,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-node';

export type LogLevel = 'info' | 'warn' | 'error';

let service = 'temari';

type LogAttribute = string | number | boolean | null | undefined | LogAttribute[];

function attributesOf(
  event: string,
  level: LogLevel,
  fields: Record<string, unknown>,
): Record<string, LogAttribute> {
  const attributes: Record<string, LogAttribute> = { event, level, service };
  for (const [key, value] of Object.entries(fields)) {
    if (
      value === null
      || value === undefined
      || typeof value === 'string'
      || typeof value === 'number'
      || typeof value === 'boolean'
    ) {
      attributes[key] = value;
    } else {
      attributes[key] = JSON.stringify(value);
    }
  }
  return attributes;
}

/** One structured JSON line per event on stdout (stderr for error); OTel mirrors it when configured. */
export function log(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const line = `${JSON.stringify({ ts: new Date().toISOString(), level, event, service, ...fields })}\n`;
  if (level === 'error') process.stderr.write(line);
  else process.stdout.write(line);

  logs.getLogger('temari').emit({
    severityNumber: level === 'info'
      ? SeverityNumber.INFO
      : level === 'warn' ? SeverityNumber.WARN : SeverityNumber.ERROR,
    severityText: level,
    body: event,
    attributes: attributesOf(event, level, fields),
  });
}

/** Global `temari` meter; a no-op meter when OTel export is off. */
export function meter() {
  return metrics.getMeter('temari');
}

export type InitTelemetryOptions = {
  service: 'temari-api' | 'temari-worker';
  spanProcessors?: SpanProcessor[];
};

/** Sets up the global providers this process needs and returns their flush-and-shutdown handle. */
export function initTelemetry({
  service: serviceName,
  spanProcessors = [],
}: InitTelemetryOptions): { shutdown(): Promise<void> } {
  service = serviceName;
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const resource = resourceFromAttributes({ 'service.name': serviceName });
  let tracerProvider: NodeTracerProvider | undefined;
  let meterProvider: MeterProvider | undefined;
  let loggerProvider: LoggerProvider | undefined;

  if (endpoint || spanProcessors.length > 0) {
    tracerProvider = new NodeTracerProvider({
      resource,
      spanProcessors: endpoint
        ? [new BatchSpanProcessor(new OTLPTraceExporter()), ...spanProcessors]
        : spanProcessors,
    });
    tracerProvider.register();
  }

  if (endpoint) {
    meterProvider = new MeterProvider({
      resource,
      readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
    });
    metrics.setGlobalMeterProvider(meterProvider);

    loggerProvider = new LoggerProvider({
      resource,
      processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
    });
    logs.setGlobalLoggerProvider(loggerProvider);
  }

  return {
    async shutdown() {
      await tracerProvider?.forceFlush();
      await meterProvider?.forceFlush();
      await loggerProvider?.forceFlush();
      await tracerProvider?.shutdown();
      await meterProvider?.shutdown();
      await loggerProvider?.shutdown();
    },
  };
}
