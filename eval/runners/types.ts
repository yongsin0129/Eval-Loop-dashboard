import type { ProviderName } from '../types.ts';

export interface RunnerRequest {
  systemPrompt?: string;
  userPrompt: string;
  cwd: string;
  model?: string;
  timeoutMs: number;
  temperature?: number;
  jsonSchema?: Record<string, unknown>;
  extraArgs?: string[];
  /**
   * Optional path to the system prompt file (useful for custom templates)
   */
  systemPromptFile?: string;
}

export interface RunnerResponse {
  text: string;
  durationMs: number;
  provider: ProviderName;
  model?: string;
}

export interface AgentRunner {
  readonly provider: ProviderName;
  run(request: RunnerRequest): Promise<RunnerResponse>;
}
