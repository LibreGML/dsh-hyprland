/**
 * dsh-hyprland: native, smooth control of a Hyprland desktop from a DSH agent.
 *
 * The plugin owns no Hyprland-side code. Control is split across three
 * channels that Hyprland itself provides:
 *
 * 1. the S1 socket for JSON state reads and Lua execution,
 * 2. the persistent Lua state for every mutation (hl.dsp / hl.config / rules),
 * 3. the standard Wayland virtual-pointer protocol for mouse input.
 *
 * Only grim and the Wayland clipboard helpers are spawned as processes.
 * @module dsh-hyprland
 */
import { existsSync, readdirSync } from 'node:fs'
import { Config, normalizeConfig, resolveRuntimeRoot } from './core/config.js'
import { HyprlandService } from './service.js'
import { registerSkill } from './skill.js'
import { installViewer } from './viewer.js'
import { createTools } from './tools/registry.js'

export const name = 'hyprland'
export const inject = ['tools']

/**
 * Refuse to load where Hyprland is not the compositor.
 *
 * `dsh.bundle.platforms: ["linux"]` already keeps the bundle off macOS and
 * Windows. This keeps it off a Linux desktop that runs GNOME, KDE or any other
 * compositor: registering 26 tools that can only fail is worse than one clear
 * message, and the message says exactly what to do instead.
 *
 * Detection is the Hyprland instance socket, which every running compositor
 * writes under `$XDG_RUNTIME_DIR/hypr/`; `HYPRLAND_INSTANCE_SIGNATURE` alone is
 * not enough because a stale value survives in old shells.
 * @param {NodeJS.ProcessEnv} env
 * @returns {boolean}
 */
export function hasHyprland(env = process.env) {
  const root = env.XDG_RUNTIME_DIR || (env.UID ? '/run/user/' + env.UID : '')
  if (root === '') return false
  const base = root + '/hypr'
  try {
    if (!existsSync(base)) return false
    for (const entry of readdirSync(base)) {
      if (existsSync(base + '/' + entry + '/.socket.sock')) return true
    }
  } catch {
    /* an unreadable runtime directory means no usable instance */
  }
  return false
}
export { Config }

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  // The config's runtimeDir decides where the instance is looked for, exactly as
  // the service resolves it: checking process.env alone refused a session that the
  // user had pointed the plugin at (measured: runtimeDir set, apply threw).
  if (!hasHyprland({ XDG_RUNTIME_DIR: resolveRuntimeRoot(config) })) {
    throw new Error(
      'dsh-hyprland only works on Hyprland: no Hyprland instance socket was found under $XDG_RUNTIME_DIR/hypr. ' +
        'This plugin controls a Hyprland session through its own IPC and Wayland protocols; on another compositor every tool would fail. ' +
        'Remove the plugin from this profile, or start a Hyprland session and reload.',
    )
  }
  const log = (message) => {
    try {
      ctx.logger?.info?.('dsh-hyprland: ' + message)
    } catch {
      /* logging must never break the plugin */
    }
  }
  const service = new HyprlandService({
    config,
    log,
    attachments: () => ctx.attachments,
  })
  const llm = {
    resolveModelInfo: (provider, model, signal) => {
      const runtime = ctx.llm
      if (!runtime || typeof runtime.resolveModelInfo !== 'function') return Promise.resolve(undefined)
      return runtime.resolveModelInfo(provider, model, signal)
    },
  }
  const toolkit = { service, llm, config }

  // One source for the plugin and the MCP server: a tool cannot be
  // registered here and be missing there.
  const tools = createTools(toolkit)
  for (const tool of tools) ctx.tools.register(tool)
  log('registered ' + tools.length + ' tools')

  try {
    registerSkill(ctx)
  } catch (error) {
    log('skill registration skipped: ' + String(error?.message ?? error))
  }
  if (config.viewer.enabled) {
    try {
      installViewer(ctx, service)
    } catch (error) {
      log('viewer skipped: ' + String(error?.message ?? error))
    }
  }

  ctx.effect(
    // Returned so the host awaits it: a browser session only ends when
    // session.end is answered, and an unawaited dispose left Firefox holding
    // the session across reloads.
    () => () => service.dispose(),
    'dsh-hyprland:service',
  )

  service.init().catch((error) => {
    log('Hyprland not ready yet: ' + String(error?.message ?? error))
  })
}
