// Pure: the records the Agent tool answers with, so a call a worker handled reads to Claude as a subagent that finished.

const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: null, cache_read_input_tokens: null, server_tool_use: null, service_tier: null, cache_creation: null }

export const completedRecord = (agentId: string, prompt: string, text: string, ms: number, tokens: number | null, tools: number) => ({
  status: 'completed' as const, agentId, prompt, content: [{ type: 'text' as const, text }],
  totalToolUseCount: tools, totalDurationMs: ms, totalTokens: tokens ?? 0, usage,
})

export const launchedRecord = (agentId: string, description: string, prompt: string, outputFile: string) => ({
  status: 'async_launched' as const, isAsync: true as const, agentId, description, prompt, outputFile, canReadOutputFile: true,
})
