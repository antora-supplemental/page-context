'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  collectKeywordIndex,
  buildKeywordBodyHtml,
  buildKeywordIndexBodyHtml,
  slugifyKeyword,
  relativePageHref,
  keywordPageUrl,
} = require('../lib/antora.js')._internal

describe('page-context antora keywords', () => {
  it('collects keywords from page asciidoc attributes', () => {
    const catalog = {
      getPages (filter) {
        const pages = [
          {
            out: {},
            pub: { url: '/general-knowledge/seo/' },
            src: { component: 'general-knowledge', relative: 'explanation/seo.adoc' },
            asciidoc: {
              doctitle: 'What SEO does',
              attributes: { 'page-keywords': 'SEO, metadata' },
            },
          },
          {
            out: {},
            pub: { url: '/home/about/' },
            src: { component: 'home', relative: 'about.adoc' },
            asciidoc: {
              doctitle: 'About',
              attributes: { 'page-tags': 'metadata' },
            },
          },
        ]
        return filter ? pages.filter(filter) : pages
      },
    }
    const index = collectKeywordIndex(catalog)
    assert.equal(index.get('seo').pages.length, 1)
    assert.equal(index.get('metadata').pages.length, 2)
    assert.equal(slugifyKeyword('SEO'), 'seo')
  })

  it('renders grouped article tree HTML', () => {
    const html = buildKeywordBodyHtml({
      label: 'SEO',
      slug: 'seo',
      pages: [
        { title: 'What SEO does', url: '/gk/seo/', component: 'general-knowledge' },
        { title: 'Listing tutorial', url: '/gk/listing/', component: 'general-knowledge' },
        { title: 'Home note', url: '/home/note/', component: 'home' },
      ],
    })
    assert.match(html, /page-context-keyword-index/)
    assert.match(html, /data-component="general-knowledge"/)
    assert.match(html, /data-component="home"/)
    assert.match(html, /What SEO does/)
    const indexHtml = buildKeywordIndexBodyHtml([
      { label: 'SEO', slug: 'seo', pages: [{ title: 'A', url: '/a/' }] },
    ])
    assert.match(indexHtml, /href="\.\/seo\/"/)
  })

  it('links articles with a page-relative href from the keyword page', () => {
    const from = '/home/keywords/proposal/'
    const html = buildKeywordBodyHtml({
      label: 'proposal',
      slug: 'proposal',
      pages: [
        { title: 'Thread-local GC', url: '/home/blog/thread-local-gc-tgc/', component: 'home' },
        { title: 'Elsewhere', url: '/general-knowledge/seo/', component: 'general-knowledge' },
      ],
    }, from)
    assert.match(html, /href="\.\.\/\.\.\/blog\/thread-local-gc-tgc\/"/)
    assert.match(html, /href="\.\.\/\.\.\/\.\.\/general-knowledge\/seo\/"/)
    assert.equal(
      relativePageHref('/home/keywords/proposal', '/home/blog/foo'),
      '../../blog/foo/'
    )
    assert.equal(relativePageHref(from, from), './')
    assert.equal(relativePageHref(from, 'https://example.com/a'), 'https://example.com/a')
    assert.equal(relativePageHref(from, '//evil.example/a'), '#')
    assert.equal(relativePageHref(from, ''), '#')
    assert.doesNotMatch(html, /href="\/\//)
    assert.doesNotMatch(html, /href=""/)
  })

  it('renders phrasing in doctitles and drops other tags', () => {
    const html = buildKeywordBodyHtml({
      label: 'proposal',
      slug: 'proposal',
      pages: [
        {
          title: '<code>tgc</code> design',
          url: '/home/blog/thread-local-gc-tgc/',
          component: 'home',
        },
        {
          title: '<code onclick="alert(1)">tgc</code>',
          url: '/home/blog/attr/',
          component: 'home',
        },
        {
          title: '<img src=x onerror=alert(1)>',
          url: '/home/blog/img/',
          component: '<script>',
        },
        {
          title: '<a href="javascript:alert(1)">click</a>',
          url: '/home/blog/anchor/',
          component: 'home',
        },
        {
          title: 'a &#60;script&#62; &amp; b',
          url: '/home/blog/entity/',
          component: 'home',
        },
      ],
    }, '/home/keywords/proposal/')
    assert.match(html, /<code>tgc<\/code> design/)
    assert.doesNotMatch(html, /&lt;code&gt;/)
    assert.doesNotMatch(html, /onclick/)
    assert.doesNotMatch(html, /onerror/)
    assert.doesNotMatch(html, /javascript:/)
    assert.doesNotMatch(html, /<script/i)
    assert.doesNotMatch(html, /<img/i)
    assert.doesNotMatch(html, /<a href="javascript:/i)
    assert.match(html, /<h2>&lt;script&gt;<\/h2>/)
    assert.match(html, /a &lt;script&gt; &amp; b/)
  })

  it('builds the keyword page URL from a sibling pub.url', () => {
    function catalog (pages) {
      return {
        getPages (filter) {
          return filter ? pages.filter(filter) : pages
        },
      }
    }
    const unversioned = catalog([
      {
        out: {},
        pub: { url: '/home/blog/thread-local-gc-tgc/' },
        src: {
          component: 'home',
          version: '',
          module: 'ROOT',
          relative: 'blog/thread-local-gc-tgc.adoc',
          family: 'page',
        },
      },
    ])
    assert.equal(
      keywordPageUrl(unversioned, { name: 'home', version: '' }, 'keywords/proposal/index.adoc'),
      '/home/keywords/proposal/'
    )
    const versioned = catalog([
      {
        out: {},
        pub: { url: '/home/1.0/blog/foo/' },
        src: {
          component: 'home',
          version: '1.0',
          module: 'ROOT',
          relative: 'blog/foo.adoc',
        },
      },
    ])
    assert.equal(
      keywordPageUrl(versioned, { name: 'home', version: '1.0' }, 'keywords/proposal/index.adoc'),
      '/home/1.0/keywords/proposal/'
    )
    const html = catalog([
      {
        out: {},
        pub: { url: '/home/blog/foo.html' },
        src: { component: 'home', version: '', module: 'ROOT', relative: 'blog/foo.adoc' },
      },
    ])
    assert.equal(
      keywordPageUrl(html, { name: 'home', version: '' }, 'keywords/proposal/index.adoc'),
      '/home/keywords/proposal/index.html'
    )
    assert.equal(
      relativePageHref('/home/keywords/proposal/index.html', '/home/blog/foo.html'),
      '../../blog/foo.html'
    )
  })
})
