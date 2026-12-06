'use strict'

/**
 * Antora extension: generate keyword / tag index pages that list articles
 * filtered by that keyword (grouped by component — a filtered tree).
 *
 * Pairs with the Asciidoctor page-context extension, which links Keywords/Tags
 * to `{base}/{slug}/` (default `/home/keywords/{slug}/`).
 *
 * Playbook:
 *
 *   antora:
 *     extensions:
 *       - require: '@antora-supplemental/page-context/antora'
 *         component: home          # host component for index pages
 *         path: keywords           # module-relative folder
 *   asciidoc:
 *     attributes:
 *       page-context-keyword-base: '/home/keywords'
 */

const { slugifyKeyword, splitKeywords } = require('./index.js')._internal

function escapeHtml (text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const PHRASING_TAGS = new Set(['code', 'em', 'strong'])

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bull: '\u2022',
  middot: '\u00b7',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
}

function decodeEntities (text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, body) => {
    if (body.charAt(0) === '#') {
      const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X'
      const cp = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return match
      if (cp >= 0xd800 && cp <= 0xdfff) return match
      try {
        return String.fromCodePoint(cp)
      } catch (err) {
        return match
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named == null ? match : named
  })
}

/**
 * Antora doctitles are already HTML. Keep a tiny phrasing allowlist with no
 * attributes; drop every other tag; escape the text. Component headings stay
 * plain escaped text at the call site.
 */
function visibleTitleHtml (raw) {
  const input = String(raw ?? '')
  let out = ''
  let i = 0
  const stack = []
  while (i < input.length) {
    if (input.charAt(i) !== '<') {
      const next = input.indexOf('<', i)
      const end = next === -1 ? input.length : next
      out += escapeHtml(decodeEntities(input.slice(i, end)))
      i = end
      continue
    }
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i + 4)
      i = end === -1 ? input.length : end + 3
      continue
    }
    const close = input.indexOf('>', i + 1)
    if (close === -1) {
      out += escapeHtml(decodeEntities(input.slice(i)))
      break
    }
    const token = input.slice(i + 1, close).trim()
    i = close + 1
    const isClose = token.startsWith('/')
    const name = (isClose ? token.slice(1) : token).trim().toLowerCase()
    if (!/^[a-z][a-z0-9]*$/.test(name) || !PHRASING_TAGS.has(name)) continue
    if (!isClose) {
      stack.push(name)
      out += `<${name}>`
    } else if (stack.length && stack[stack.length - 1] === name) {
      stack.pop()
      out += `</${name}>`
    }
  }
  while (stack.length) out += `</${stack.pop()}>`
  return out
}

function safeHref (url) {
  if (typeof url !== 'string') return '#'
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('//')) return '#'
  return trimmed
}

function splitSuffix (url) {
  const hash = url.indexOf('#')
  const query = url.indexOf('?')
  let cut = url.length
  if (hash >= 0) cut = Math.min(cut, hash)
  if (query >= 0) cut = Math.min(cut, query)
  return { path: url.slice(0, cut), suffix: url.slice(cut) }
}

function resolveDirParts (dirPath) {
  const parts = []
  for (const seg of dirPath.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
      continue
    }
    if (seg.includes('\\')) return null
    parts.push(seg)
  }
  return parts
}

/**
 * Directory location of a site-root pub URL. A missing trailing slash still
 * means a directory page. A final segment with a dot is a file, and the
 * directory is its parent. Returns null for empty, scheme, or protocol-relative URLs.
 */
function classifyPubUrl (url) {
  if (typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('//')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null
  if (trimmed.includes('\\')) return null
  const { path, suffix } = splitSuffix(trimmed)
  if (!path.startsWith('/') || path.startsWith('//')) return null
  const last = path.slice(path.lastIndexOf('/') + 1)
  const isFile = !path.endsWith('/') && last.includes('.')
  const dirPath = isFile ? path.slice(0, path.lastIndexOf('/') + 1) : (path.endsWith('/') ? path : `${path}/`)
  const dirParts = resolveDirParts(dirPath)
  if (!dirParts) return null
  return { dirParts, file: isFile ? last : '', suffix, directory: !isFile }
}

/**
 * Page-relative href from the keyword page to an article. pub.url omits the
 * Antora site path prefix, so a root-absolute href leaves a subpath host.
 * When the paths cannot be compared, keep the original url instead of inventing
 * a prefix. Never return an empty or protocol-relative href.
 */
function relativePageHref (fromUrl, toUrl) {
  const fallback = safeHref(toUrl)
  const from = classifyPubUrl(fromUrl)
  const to = classifyPubUrl(toUrl)
  if (!from || !to) return fallback
  const fromParts = from.dirParts
  const toParts = to.dirParts
  let i = 0
  while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) i++
  const up = fromParts.length - i
  const down = toParts.slice(i)
  let rel = `${'../'.repeat(up)}${down.join('/')}`
  if (to.file) {
    rel = rel ? `${rel.replace(/\/$/, '')}/${to.file}` : to.file
  } else if (!rel || rel.endsWith('/')) {
    rel = rel || './'
    if (rel !== './' && !rel.endsWith('/')) rel += '/'
  } else {
    rel += '/'
  }
  if (to.suffix) rel += to.suffix
  if (!rel || rel.startsWith('/') || rel.includes('//') || /^[a-z][a-z0-9+.-]*:/i.test(rel)) return fallback
  return rel
}

function articleHref (fromUrl, url) {
  if (!url) return '#'
  if (!fromUrl) return safeHref(url)
  return relativePageHref(fromUrl, url)
}

function pageUrlTail (src, indexify) {
  const moduleSeg = src && src.module && src.module !== 'ROOT'
    ? `${String(src.module).replace(/^\/+|\/+$/g, '')}/`
    : ''
  let rel = String((src && src.relative) || '').replace(/\\/g, '/').replace(/^\/+/, '')
  rel = rel.replace(/\.adoc$/i, '')
  if (indexify) {
    if (rel === 'index') rel = ''
    else if (rel.endsWith('/index')) rel = rel.slice(0, -'index'.length).replace(/\/+$/, '')
    const body = `${moduleSeg}${rel}`.replace(/\/+$/, '')
    return body ? `${body}/` : ''
  }
  const body = `${moduleSeg}${rel}`.replace(/\/+$/, '')
  return `${body || 'index'}.html`
}

function publishedPrefix (page) {
  const raw = page && page.pub && page.pub.url
  if (typeof raw !== 'string') return null
  let path = raw.split(/[?#]/)[0]
  if (!path.startsWith('/') || path.startsWith('//')) return null
  const last = path.slice(path.lastIndexOf('/') + 1)
  if (!path.endsWith('/') && !last.includes('.')) path += '/'
  for (const indexify of [true, false]) {
    const tail = pageUrlTail(page.src, indexify)
    if (tail === '') {
      if (indexify && path.endsWith('/')) return { prefix: path, indexify }
      continue
    }
    if (path.endsWith(tail)) return { prefix: path.slice(0, -tail.length), indexify }
  }
  return null
}

/**
 * Pub URL of a keyword page we are about to add. Taken from a sibling page in
 * the same component and version so a version segment is included only when
 * Antora included it. No site path prefix is added.
 */
function keywordPageUrl (contentCatalog, host, relative) {
  const name = host && host.name
  if (!name) return ''
  const version = host.version != null ? String(host.version) : ''
  const wanted = { module: 'ROOT', relative }
  let pages = []
  if (contentCatalog && typeof contentCatalog.getPages === 'function') {
    pages = contentCatalog.getPages((p) => p && p.out) || []
  }
  for (const page of pages) {
    if (!page || !page.src || page.src.component !== name) continue
    if (String(page.src.version ?? '') !== version) continue
    if (String(page.src.relative || '').replace(/\\/g, '/').startsWith('keywords/')) continue
    const found = publishedPrefix(page)
    if (!found) continue
    const url = `${found.prefix}${pageUrlTail(wanted, found.indexify)}`
    if (!url.startsWith('/') || url.startsWith('//')) continue
    return url
  }
  const versionSeg = version ? `${version}/` : ''
  return `/${name}/${versionSeg}${pageUrlTail(wanted, true)}`
}

function pageAttr (page, name) {
  const attrs = (page.asciidoc && page.asciidoc.attributes) || {}
  const value = attrs[name]
  if (value == null || value === '') return ''
  return String(value).trim()
}

function pageKeywords (page) {
  const raw = pageAttr(page, 'page-keywords') || pageAttr(page, 'page-tags')
  return splitKeywords(raw)
}

function pageTitle (page) {
  return (
    (page.asciidoc && page.asciidoc.doctitle) ||
    (page.src && page.src.stem) ||
    'Untitled'
  )
}

function pageUrl (page) {
  return (page.pub && page.pub.url) || ''
}

/**
 * @param {object} contentCatalog
 * @returns {Map<string, { label: string, slug: string, pages: object[] }>}
 */
function collectKeywordIndex (contentCatalog) {
  /** @type {Map<string, { label: string, slug: string, pages: object[] }>} */
  const index = new Map()
  for (const page of contentCatalog.getPages((p) => p.out)) {
    if (page.src && String(page.src.relative || '').startsWith('keywords/')) continue
    const keywords = pageKeywords(page)
    if (!keywords.length) continue
    const entry = {
      title: pageTitle(page),
      url: pageUrl(page),
      component: page.src && page.src.component,
      version: page.src && page.src.version,
      module: page.src && page.src.module,
    }
    for (const label of keywords) {
      const slug = slugifyKeyword(label)
      if (!slug) continue
      if (!index.has(slug)) {
        index.set(slug, { label, slug, pages: [] })
      } else if (!index.get(slug).label) {
        index.get(slug).label = label
      }
      const bucket = index.get(slug)
      if (!bucket.pages.some((p) => p.url === entry.url && entry.url)) {
        bucket.pages.push(entry)
      }
    }
  }
  return index
}

function resolveHost (contentCatalog, config) {
  const preferred = config.component || 'home'
  const components = contentCatalog.getComponents()
  let component =
    components.find((c) => c.name === preferred) ||
    components.find((c) => c.name === 'ROOT') ||
    components[0]
  if (!component) return null
  const version =
    (component.latest && component.latest.version) != null
      ? component.latest.version
      : (component.versions[0] && component.versions[0].version) || ''
  return { name: component.name, version, title: component.title || component.name }
}

function buildKeywordBodyHtml (entry, fromUrl) {
  /** @type {Map<string, object[]>} */
  const byComponent = new Map()
  for (const page of entry.pages) {
    const key = page.component || 'site'
    if (!byComponent.has(key)) byComponent.set(key, [])
    byComponent.get(key).push(page)
  }
  const sections = [...byComponent.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([component, pages]) => {
      const items = pages
        .slice()
        .sort((a, b) => String(a.title).localeCompare(String(b.title)))
        .map((p) => {
          const href = articleHref(fromUrl, p.url)
          return `<li><a href="${escapeHtml(href)}">${visibleTitleHtml(p.title)}</a></li>`
        })
        .join('\n')
      return (
        `<section class="page-context-keyword-group" data-component="${escapeHtml(component)}">\n` +
        `<h2>${escapeHtml(component)}</h2>\n` +
        `<ul class="page-context-keyword-tree">\n${items}\n</ul>\n` +
        `</section>`
      )
    })
    .join('\n')
  return (
    `<div class="page-context-keyword-index" data-keyword="${escapeHtml(entry.slug)}">\n` +
    `<p>Articles that use the keyword <strong>${escapeHtml(entry.label)}</strong>.</p>\n` +
    `${sections}\n` +
    `</div>`
  )
}

function buildKeywordIndexBodyHtml (entries) {
  const items = entries
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((e) => {
      const href = `./${encodeURIComponent(e.slug)}/`
      const count = e.pages.length
      return (
        `<li><a class="page-context-keyword" href="${escapeHtml(href)}">` +
        `${escapeHtml(e.label)}</a> (${count})</li>`
      )
    })
    .join('\n')
  return (
    `<div class="page-context-keyword-index" data-keyword-index="true">\n` +
    `<p>Browse articles by keyword.</p>\n` +
    `<ul class="page-context-keyword-tree">\n${items}\n</ul>\n` +
    `</div>`
  )
}

function addKeywordPage (contentCatalog, host, relative, title, bodyHtml) {
  const basename = relative.split('/').pop()
  const stem = basename.replace(/\.adoc$/i, '')
  contentCatalog.addFile({
    contents: Buffer.from(bodyHtml),
    mediaType: 'text/html',
    src: {
      component: host.name,
      version: host.version,
      module: 'ROOT',
      family: 'page',
      relative,
      basename,
      stem,
      extname: '.adoc',
    },
    asciidoc: {
      doctitle: title,
      attributes: {
        'page-context-surface': 'component-home',
        robots: 'noindex',
      },
    },
  })
}

/**
 * @param {{ config?: object }} context
 */
function register (context = {}) {
  const config = context.config || {}
  const pathPrefix = String(config.path || 'keywords').replace(/^\/+|\/+$/g, '') || 'keywords'
  const logger = this.getLogger('@antora-supplemental/page-context/antora')

  this.on('documentsConverted', ({ contentCatalog }) => {
    const host = resolveHost(contentCatalog, config)
    if (!host) {
      logger.warn('No content component available for keyword index pages')
      return
    }
    const index = collectKeywordIndex(contentCatalog)
    if (!index.size) {
      logger.info('No page-keywords / page-tags found; skipping keyword index pages')
      return
    }
    const entries = [...index.values()]
    addKeywordPage(
      contentCatalog,
      host,
      `${pathPrefix}/index.adoc`,
      'Keywords',
      buildKeywordIndexBodyHtml(entries)
    )
    for (const entry of entries) {
      // index.adoc → folder URL under indexify: /{component}/keywords/{slug}/
      addKeywordPage(
        contentCatalog,
        host,
        `${pathPrefix}/${entry.slug}/index.adoc`,
        `Keyword: ${entry.label}`,
        buildKeywordBodyHtml(
          entry,
          keywordPageUrl(contentCatalog, host, `${pathPrefix}/${entry.slug}/index.adoc`)
        )
      )
    }
    logger.info(
      `Generated ${entries.length} keyword page(s) under ${host.name}/${pathPrefix}/`
    )
  })
}

module.exports = register
module.exports.register = register
module.exports._internal = {
  collectKeywordIndex,
  slugifyKeyword,
  splitKeywords,
  buildKeywordBodyHtml,
  buildKeywordIndexBodyHtml,
  resolveHost,
  pageKeywords,
  relativePageHref,
  visibleTitleHtml,
  keywordPageUrl,
}
