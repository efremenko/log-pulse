import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MarkdownRenderer } from 'vitepress'

const cacheDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cache/plantuml')

function runPlantuml(source: string): string {
  const candidates: Array<{ command: string; args: string[] }> = []

  if (process.env.PLANTUML_JAR) {
    candidates.push({
      command: process.env.JAVA_BIN ?? 'java',
      args: ['-jar', process.env.PLANTUML_JAR, '-pipe', '-tsvg'],
    })
  }
  if (process.env.PLANTUML_BIN) {
    candidates.push({ command: process.env.PLANTUML_BIN, args: ['-pipe', '-tsvg'] })
  }
  if (candidates.length === 0) {
    candidates.push({ command: 'plantuml', args: ['-pipe', '-tsvg'] })
  }

  let lastError: unknown
  for (const candidate of candidates) {
    try {
      return execFileSync(candidate.command, candidate.args, {
        input: source,
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
      })
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') break
    }
  }

  const detail = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(
    'Не удалось отрендерить PlantUML-диаграмму. Установите PlantUML CLI (команда plantuml), ' +
      `либо задайте PLANTUML_BIN или PLANTUML_JAR. Причина: ${detail}`,
  )
}

function renderSvg(source: string): string {
  const cacheKey = createHash('sha256').update(source).digest('hex').slice(0, 24)
  const cachePath = path.join(cacheDir, `${cacheKey}.svg`)

  if (existsSync(cachePath)) return readFileSync(cachePath, 'utf8')

  const raw = runPlantuml(source)
  const svg = raw.replace(/^\s*<\?xml[^>]*\?>\s*/u, '').trim()
  if (!svg.startsWith('<svg')) {
    throw new Error('PlantUML не вернул SVG для блока ```plantuml.')
  }

  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(cachePath, svg, 'utf8')
  return svg
}

export function plantumlPlugin(md: MarkdownRenderer): void {
  const defaultFence = md.renderer.rules.fence

  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const language = token?.info.trim().split(/\s+/u)[0]

    if (language !== 'plantuml') {
      return defaultFence
        ? defaultFence(tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options)
    }
    if (!token) return ''

    const svg = renderSvg(token.content)
    return `<div class="plantuml-diagram">${svg}</div>\n`
  }
}
