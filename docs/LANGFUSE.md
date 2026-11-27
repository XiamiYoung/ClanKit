# Local AgentLoop tracing

Tracing runs in the Electron main process and is optional. Configure the following section in the application data directory's `config.json`, then restart ClanKit:

```json
{
  "langfuse": {
    "enabled": true,
    "baseUrl": "http://localhost:3000",
    "publicKey": "pk-lf-your-project-key",
    "secretKey": "sk-lf-your-project-secret"
  }
}
```

Use project API keys from Langfuse Settings. Normal configuration persistence encrypts the secret using Electron safeStorage and omits it from renderer config responses. Changing the connection requires an app restart. Set `enabled` to `false` to stop tracing new loops.

Each `withIsolatedAgentLoop` run produces an `agent.run` observation. It contains:

- One generation per OpenAI, Anthropic, or Gemini SDK request, including explicit compatibility retries, model inputs/outputs, and provider-reported token usage when available.
- Tool observations correlated by `toolCallId`, including built-ins, MCP, and HTTP calls emitted by AgentLoop. Forwarded child events are not duplicated. Nested subagents inherit the active trace context.
- Explicit error/cancellation status and warnings for incomplete tool calls or streams. A completed run is an execution status, not an evaluation score.

Only telemetry copies are sanitized; agent data and callbacks are unchanged. Credential fields, known API keys, serialized JSON credential fields, and inline binary data are redacted. Oversized string fields are truncated with an explicit marker. Task content is otherwise recorded, so use isolated test data when evaluating. Export failures do not retry agent work.

## Smoke verification

Start Docker Desktop and the local Langfuse Compose deployment. Configure a working model provider in ClanKit, then run from the repository root:

```powershell
& .\node_modules\electron\dist\electron.exe evalsunner\langfuse-smoke.cjs
```

Optional `--provider PROVIDER_ID --model MODEL_ID` selects a configured model. Without overrides, the runner uses the configured utility model and then the provider default.

The runner uses a separate temporary Electron appData and working directory. It asks the real model to write and read `result.json` using `file_operation`, asserts the exact JSON, flushes telemetry, and queries Langfuse to verify generation and tool observations. It preserves the artifact and `summary.json` for inspection and prints their paths and trace ID. The real provider is called and may incur normal API charges. No normal chat history or memory is used.

Before reading encrypted configuration, the runner selects the original ClanKit `userData` profile so Electron safeStorage uses the correct Local State key. Configuration reads fail explicitly if an encrypted credential cannot be decrypted; they never substitute empty credentials for a later save.

Tracing does not yet create datasets, run batch evaluations, or calculate quality scores. The smoke task checks runtime instrumentation and storage only.
