import { LogPulseService, type ServiceDeps } from '@/application/service';
import type { AppLogger, LlmPort, WmsPort } from '@/application/ports';
import type { TemplateConfig } from '@/domain/templates';
import { defaultTemplateConfig } from '@/domain/templates';
import { loadConfig, type AppConfig } from './config';
import { createLogger } from './logger';
import { DemoWmsAdapter } from './wms';
import { DemoLlmProvider, DisabledLlmProvider, OpenAiCompatibleProvider } from './llm';
import { GigaChatProvider } from './gigachat';
import { DemoAnonymizer } from './anonymizer';
import { systemClock } from '@/application/ports';
import { getDatabaseHandle, type DbHandle } from './db/client';
import { getVkReporter } from './vk-bot';

export interface Runtime {
  config: AppConfig;
  dbHandle: DbHandle;
  service: LogPulseService;
  logger: AppLogger;
  deps: ServiceDeps;
}

declare global {
  var __logpulseRuntime: Runtime | undefined;
}

export function buildWmsPort(config: AppConfig): WmsPort {
  return new DemoWmsAdapter({
    delayMs: config.demoWmsDelayMs,
    failure: config.demoWmsFailure,
    timeoutMs: config.wmsTimeoutMs,
  });
}

export function buildLlmPort(config: AppConfig): LlmPort {
  if (config.llmProvider === 'disabled') return new DisabledLlmProvider();
  if (config.llmProvider === 'openai-compatible') {
    return new OpenAiCompatibleProvider({
      baseUrl: config.llmBaseUrl,
      apiKey: config.llmApiKey,
      model: config.llmModel,
      timeoutMs: config.llmTimeoutMs,
    });
  }
  if (config.llmProvider === 'gigachat') {
    return new GigaChatProvider({
      cred: config.gigachatCred,
      scope: config.gigachatScope,
      model: config.gigachatModel,
      oauthUrl: config.gigachatOauthUrl,
      apiUrl: config.gigachatApiUrl,
      userAgent: config.gigachatUserAgent,
      caCertPath: config.gigachatCaCertPath,
      timeoutMs: config.llmTimeoutMs,
    });
  }
  return new DemoLlmProvider({ failure: config.demoLlmFailure, timeoutMs: config.llmTimeoutMs });
}

export function buildTemplateConfig(config: AppConfig): TemplateConfig {
  if (!config.demoTemplateFailure) return defaultTemplateConfig;
  const failure = config.demoTemplateFailure;
  return {
    id: `${defaultTemplateConfig.id}:${failure}`,
    signature: failure === 'missing_signature' ? '' : defaultTemplateConfig.signature,
    getStreamTemplate: (audience, eventType, termCode) =>
      defaultTemplateConfig.getStreamTemplate(audience, eventType, termCode),
    getSubjectTemplate: (eventType) => {
      const base = defaultTemplateConfig.getSubjectTemplate(eventType);
      return failure === 'empty_subject' ? { template: '', requiredKeys: base.requiredKeys } : base;
    },
  };
}

export function buildServiceDeps(
  config: AppConfig,
  dbHandle: DbHandle,
  logger: AppLogger,
): ServiceDeps {
  return {
    db: dbHandle.db,
    clock: systemClock(),
    wms: buildWmsPort(config),
    llm: buildLlmPort(config),
    anonymizer: new DemoAnonymizer({ failure: config.demoAnonymizerFailure }),
    templateConfig: buildTemplateConfig(config),
    logger,
    wmsTimeoutMs: config.wmsTimeoutMs,
    llmTimeoutMs: config.llmTimeoutMs,
    usageReporter: getVkReporter(config, logger) ?? undefined,
  };
}

export function getRuntime(): Runtime {
  if (!globalThis.__logpulseRuntime) {
    const config = loadConfig();
    const logger = createLogger();
    const dbHandle = getDatabaseHandle(config.databasePath);
    const deps = buildServiceDeps(config, dbHandle, logger);
    globalThis.__logpulseRuntime = {
      config,
      dbHandle,
      logger,
      deps,
      service: new LogPulseService(deps),
    };
  }
  return globalThis.__logpulseRuntime;
}
