import { createNoopMeter, metrics, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initTelemetry, log, meter } from './telemetry.ts';

describe('telemetry', () => {
  const previousEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

  afterEach(() => {
    trace.disable();
    metrics.disable();
    logs.disable();
    vi.restoreAllMocks();
    if (previousEndpoint === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previousEndpoint;
  });

  it('writes one JSON log line with level, event, service and fields', () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    initTelemetry({ service: 'temari-api' });
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    log('info', 'http.request', { status: 200 });

    expect(write).toHaveBeenCalledOnce();
    const line = String(write.mock.calls[0]?.[0]);
    expect(line.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(line)).toMatchObject({
      ts: expect.any(String),
      level: 'info',
      event: 'http.request',
      service: 'temari-api',
      status: 200,
    });
  });

  it('registers no meter or logger provider without the endpoint or span processors', async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    const handle = initTelemetry({ service: 'temari-worker' });

    expect(meter().createCounter('x')).toBe(createNoopMeter().createCounter('x'));
    expect(logs.getLogger('x').enabled()).toBe(false);
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });

  it('registers providers when the endpoint is set and shuts them down', async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://192.0.2.1:4318';
    const handle = initTelemetry({ service: 'temari-worker' });

    expect(metrics.getMeterProvider().constructor.name).toBe('MeterProvider');
    expect(logs.getLoggerProvider().constructor.name).toBe('LoggerProvider');
    expect(trace.getTracer('temari').constructor.name).not.toBe('ProxyTracer');
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });
});
