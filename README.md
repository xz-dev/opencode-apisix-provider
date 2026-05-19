# opencode-apisix-provider

OpenCode plugin for using a centralized Apache APISIX OpenAI-compatible AI gateway.

The plugin intentionally keeps APISIX as the source of truth. Provider routing, model-specific quirks, fallback policy, reasoning support, and reasoning-effort support should be handled by APISIX and exposed through one unified `/v1` surface.

## Design

- One OpenCode provider: `apisix`.
- One chat surface: `/v1/chat/completions`.
- One model catalog: `/v1/models`.
- Optional centralized capability metadata: `/v1/model-capabilities`.
- No model-specific branches in the OpenCode plugin.
- No split provider surfaces such as `apisix-siliconflow`.

## Install

```bash
npm install opencode-apisix-provider @ai-sdk/openai-compatible
```

For local development, load the TypeScript file directly:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "model": "apisix/your-default-model",
  "plugin": [
    ["/path/to/opencode-apisix-provider/src/index.ts", {
      "host": "gateway.example.com",
      "user": "your-user",
      "localPort": 14000,
      "remotePort": 4000,
      "apiKey": "your-gateway-api-key"
    }]
  ]
}
```

The default tunnel maps:

```text
127.0.0.1:14000 -> <user>@<host>:127.0.0.1:4000
```

The plugin registers an OpenAI-compatible OpenCode provider with:

```text
http://127.0.0.1:14000/v1
```

## Options

| Option | Default | Description |
| --- | --- | --- |
| `providerID` | `apisix` | OpenCode provider id. |
| `providerName` | `APISIX` | Display name. |
| `baseURL` | `http://127.0.0.1:14000/v1` | OpenAI-compatible APISIX base URL. |
| `apiKey` | unset | Optional gateway API key. |
| `modelsEndpoint` | `/models` | Model catalog endpoint relative to `baseURL`. |
| `capabilitiesEndpoint` | `/model-capabilities` | Optional capability endpoint relative to `baseURL`; set `false` to disable. |
| `host` | unset | SSH host for tunnel mode. |
| `user` | unset | SSH user for tunnel mode. |
| `bindHost` | `127.0.0.1` | Local tunnel bind host. |
| `localPort` | `14000` | Local tunnel port. |
| `remoteHost` | `127.0.0.1` | Remote APISIX bind host. |
| `remotePort` | `4000` | Remote APISIX port. |
| `startTunnel` | auto | Starts an SSH tunnel when `host` and `user` are set. |
| `requestTimeout` | `5000` | HTTP timeout in milliseconds. |

## Capability Metadata

The plugin can enrich OpenCode model metadata from APISIX-provided centralized capability data. This keeps model-specific knowledge in the gateway, not in the OpenCode plugin.

Expected response shape:

```json
{
  "version": 1,
  "models": {
    "provider/model-id": {
      "context_window": 131072,
      "max_output_tokens": 8192,
      "supports_tools": true,
      "supports_vision": false,
      "reasoning": {
        "enabled": true,
        "efforts": ["low", "medium", "high"]
      }
    }
  }
}
```

Mapped OpenCode fields:

- `reasoning.enabled` -> `provider.apisix.models[model].reasoning`
- `reasoning.efforts` -> OpenCode model `variants` with `reasoningEffort`
- `context_window` and `max_output_tokens` -> OpenCode `limit`
- `supports_tools` -> OpenCode `tool_call`
- `supports_vision` -> OpenCode `modalities` and image attachments

If `/v1/model-capabilities` is absent, the plugin still registers models from `/v1/models`; it simply does not invent capability metadata.

## Architecture Rule

Do not add model-specific branches to this plugin. If a model needs a workaround, route rewrite, parameter filter, reasoning policy, or capability override, implement it in the centralized APISIX gateway and expose the result through the unified API surface.
