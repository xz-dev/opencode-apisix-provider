import type { Plugin } from "@opencode-ai/plugin"
import { spawn } from "node:child_process"
import net from "node:net"

type RawOptions = Record<string, unknown>

type TunnelOptions = {
  enabled: boolean
  user: string
  host: string
  bindHost: string
  localPort: number
  remoteHost: string
  remotePort: number
}

type APISIXOptions = {
  providerID: string
  providerName: string
  baseURL: string
  apiKey: string | undefined
  modelsEndpoint: string
  capabilitiesEndpoint: string | false
  requestTimeout: number
  tunnel: TunnelOptions
}

type OpenAIModel = {
  id?: unknown
  name?: unknown
  owned_by?: unknown
  [key: string]: unknown
}

type ModelCapability = {
  context_window?: unknown
  max_input_tokens?: unknown
  max_output_tokens?: unknown
  max_tokens?: unknown
  supports_tools?: unknown
  supports_vision?: unknown
  supports_reasoning?: unknown
  reasoning?: unknown
  reasoning_efforts?: unknown
  efforts?: unknown
  limit?: unknown
}

const DEFAULTS = {
  providerID: "apisix",
  providerName: "APISIX",
  bindHost: "127.0.0.1",
  localPort: 14000,
  remoteHost: "127.0.0.1",
  remotePort: 4000,
  modelsEndpoint: "/models",
  capabilitiesEndpoint: "/model-capabilities",
  requestTimeout: 5000,
}

function optionString(value: unknown, fallback: string) {
  return typeof value === "string" && value.length > 0 ? value : fallback
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function optionNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback
}

function optionObject(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawOptions : {}
}

function normalizeBaseURL(value: string) {
  return value.replace(/\/+$/, "")
}

function endpointURL(baseURL: string, endpoint: string) {
  if (/^https?:\/\//i.test(endpoint)) return endpoint
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`
  return `${normalizeBaseURL(baseURL)}${path}`
}

function buildOptions(rawOptions: RawOptions): APISIXOptions {
  const tunnel = optionObject(rawOptions.tunnel)
  const bindHost = optionString(rawOptions.bindHost ?? tunnel.bindHost, DEFAULTS.bindHost)
  const localPort = optionNumber(rawOptions.localPort ?? tunnel.localPort, DEFAULTS.localPort)
  const remotePort = optionNumber(rawOptions.remotePort ?? tunnel.remotePort, DEFAULTS.remotePort)
  const user = optionString(rawOptions.user ?? tunnel.user, "")
  const host = optionString(rawOptions.host ?? tunnel.host, "")
  const tunnelEnabled = rawOptions.startTunnel ?? tunnel.enabled
  const baseURL = optionalString(rawOptions.baseURL) ?? `http://${bindHost}:${localPort}/v1`
  const capabilitiesEndpoint = rawOptions.capabilitiesEndpoint === false
    ? false
    : optionString(rawOptions.capabilitiesEndpoint, DEFAULTS.capabilitiesEndpoint)

  return {
    providerID: optionString(rawOptions.providerID, DEFAULTS.providerID),
    providerName: optionString(rawOptions.providerName, DEFAULTS.providerName),
    baseURL: normalizeBaseURL(baseURL),
    apiKey: optionalString(rawOptions.apiKey),
    modelsEndpoint: optionString(rawOptions.modelsEndpoint, DEFAULTS.modelsEndpoint),
    capabilitiesEndpoint,
    requestTimeout: optionNumber(rawOptions.requestTimeout, DEFAULTS.requestTimeout),
    tunnel: {
      enabled: typeof tunnelEnabled === "boolean" ? tunnelEnabled : Boolean(user && host),
      user,
      host,
      bindHost,
      localPort,
      remoteHost: optionString(rawOptions.remoteHost ?? tunnel.remoteHost, DEFAULTS.remoteHost),
      remotePort,
    },
  }
}

function isListening(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port })
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
    socket.setTimeout(500, () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function waitForTunnel(host: string, port: number) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await isListening(host, port)) return true
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return false
}

async function ensureTunnel(options: TunnelOptions) {
  if (!options.enabled || await isListening(options.bindHost, options.localPort)) return
  if (!options.user || !options.host) return

  const child = spawn("ssh", [
    "-N",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=3",
    "-L", `${options.bindHost}:${options.localPort}:${options.remoteHost}:${options.remotePort}`,
    `${options.user}@${options.host}`,
  ], {
    detached: true,
    stdio: "ignore",
  })
  child.unref()

  await waitForTunnel(options.bindHost, options.localPort)
}

async function fetchJSON(url: string, options: APISIXOptions) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.requestTimeout)
  try {
    const headers: Record<string, string> = { Accept: "application/json" }
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`
    const response = await fetch(url, { headers, signal: controller.signal })
    if (!response.ok) return undefined
    return await response.json() as unknown
  } catch {
    return undefined
  } finally {
    clearTimeout(timeout)
  }
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function numberValue(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value
  }
  return undefined
}

function stringList(value: unknown) {
  return Array.isArray(value) ? value.map((item) => String(item).trim().toLowerCase()).filter(Boolean) : []
}

function capabilityMap(payload: unknown) {
  const root = asRecord(payload)
  const models = asRecord(root?.models)
  if (!models) return new Map<string, ModelCapability>()
  return new Map(Object.entries(models).filter((entry): entry is [string, ModelCapability] => Boolean(asRecord(entry[1]))))
}

function reasoningEnabled(capability: ModelCapability | undefined) {
  if (!capability) return undefined
  if (typeof capability.reasoning === "boolean") return capability.reasoning
  const reasoning = asRecord(capability.reasoning)
  if (typeof reasoning?.enabled === "boolean") return reasoning.enabled
  if (typeof capability.supports_reasoning === "boolean") return capability.supports_reasoning
  return undefined
}

function reasoningEfforts(capability: ModelCapability | undefined) {
  if (!capability) return []
  const reasoning = asRecord(capability.reasoning)
  const efforts = [
    ...stringList(reasoning?.efforts),
    ...stringList(reasoning?.reasoning_efforts),
    ...stringList(capability.efforts),
    ...stringList(capability.reasoning_efforts),
  ]
  return [...new Set(efforts)]
}

function modelConfig(model: OpenAIModel, capability: ModelCapability | undefined) {
  const id = String(model.id)
  const config: Record<string, unknown> = {
    id,
    name: typeof model.name === "string" && model.name ? model.name : id,
  }

  if (typeof model.owned_by === "string" && model.owned_by) {
    config.organizationOwner = model.owned_by
  }

  const limit = asRecord(capability?.limit)
  const contextLimit = numberValue(capability?.context_window, capability?.max_input_tokens, capability?.max_tokens, limit?.context, limit?.input)
  const outputLimit = numberValue(capability?.max_output_tokens, capability?.max_tokens, limit?.output)
  if (contextLimit && outputLimit) {
    config.limit = { context: contextLimit, input: contextLimit, output: outputLimit }
  }

  if (typeof capability?.supports_tools === "boolean") {
    config.tool_call = capability.supports_tools
  }

  if (typeof capability?.supports_vision === "boolean") {
    config.modalities = {
      input: capability.supports_vision ? ["text", "image"] : ["text"],
      output: ["text"],
    }
    if (capability.supports_vision) config.attachment = true
  }

  const enabled = reasoningEnabled(capability)
  if (typeof enabled === "boolean") {
    config.reasoning = enabled
  }

  const efforts = reasoningEfforts(capability)
  if (enabled !== false && efforts.length > 0) {
    config.variants = Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }]))
  }

  return config
}

async function discoverModels(options: APISIXOptions) {
  const modelsPayload = await fetchJSON(endpointURL(options.baseURL, options.modelsEndpoint), options)
  const data = asRecord(modelsPayload)?.data
  const models = Array.isArray(data) ? data.filter((item): item is OpenAIModel => Boolean(asRecord(item)?.id)) : []
  if (models.length === 0) return {}

  const capabilitiesPayload = options.capabilitiesEndpoint
    ? await fetchJSON(endpointURL(options.baseURL, options.capabilitiesEndpoint), options)
    : undefined
  const capabilities = capabilityMap(capabilitiesPayload)

  return Object.fromEntries(models.map((model) => {
    const id = String(model.id)
    return [id, modelConfig(model, capabilities.get(id) ?? capabilities.get(id.toLowerCase()))]
  }))
}

export default (async (_input, rawOptions = {}) => {
  const options = buildOptions(rawOptions)
  await ensureTunnel(options.tunnel)

  return {
    config: async (cfg: any) => {
      await ensureTunnel(options.tunnel)
      const existingProvider = cfg.provider?.[options.providerID] ?? {}
      const existingOptions = existingProvider.options ?? {}
      const existingModels = existingProvider.models ?? {}
      const models = await discoverModels(options)

      cfg.provider ??= {}
      cfg.provider[options.providerID] = {
        ...existingProvider,
        npm: "@ai-sdk/openai-compatible",
        name: options.providerName,
        options: {
          ...existingOptions,
          baseURL: options.baseURL,
          ...(options.apiKey ? { apiKey: options.apiKey } : {}),
        },
        models: {
          ...existingModels,
          ...models,
        },
      }
    },
  }
}) satisfies Plugin
