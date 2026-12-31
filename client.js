/* global window, document, NodeFilter, MutationObserver, getComputedStyle */
/**
 * dsh-session-search — client half.
 *
 * Ctrl+F inside a session opens an expandable find bar. It combines two ideas:
 *
 *   1. Search the conversation STORE, not only what the DOM happens to render.
 *      `useChat` (a standard prop of `conversation.session.header.utilities`)
 *      hands over `state.order` plus the node store, so hits inside collapsed
 *      steps, reasoning and tool payloads are found and know their own identity
 *      (`key`), turn and offset. That is what makes a jump exact.
 *   2. Paint the hits with the CSS Custom Highlight API — no <mark> wrapping,
 *      so React re-renders, streamed tokens and the composer's contenteditable
 *      are untouched — and scroll the hit's own row to the middle of the flow.
 *
 * The chat flow is virtualized (@tanstack/react-virtual): a row exists only
 * while it is near the viewport, and one node can be split across several rows
 * (`data-chat-flow-key` = node key or [key, groupPart]). Both are handled:
 * scrolling converges on the node's row, and the row that actually renders the
 * matched text wins over a sibling part of the same node.
 *
 * Registered entries:
 *   conversation.session.header.utilities (session scope) → toggle + panel
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-search',
  factory(require) {
    'use strict'

    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const NS = 'dsh-session-search'
    const STYLE_ID = 'dsh-session-search-style'
    const HL_ALL = 'dsh-session-search-all'
    const HL_CUR = 'dsh-session-search-current'
    const PREFIX = 'dsh-session-search:'
    const Q_PREFIX = PREFIX + 'query:'
    const ROLES_KEY = PREFIX + 'roles-v2'
    const CASE_KEY = PREFIX + 'match-case'
    const REGEX_KEY = PREFIX + 'regex'
    /** Roles a result row can carry, in display order. */
    const ROLE_KEYS = ['user', 'assistant', 'reasoning', 'toolCall', 'toolResult', 'system', 'other']
    /** Sources enabled on a fresh install: the conversation itself. */
    const DEFAULT_ROLES = ['user', 'assistant', 'other']
    const MAX_RESULTS = 300
    const MAX_PAINT = 400

    // ---------------------------------------------------------------- i18n --
    const ZH = {
      open: '在会话中查找（Ctrl+F）',
      placeholder: '在会话中查找',
      hint: 'Ctrl+F 打开 · Enter 下一个 · Esc 关闭',
      prev: '上一个（Shift+Enter）',
      next: '下一个（Enter）',
      close: '关闭（Esc）',
      expand: '展开结果列表',
      collapse: '收起结果列表',
      jumpTitle: '点击输入序号，直接跳到第 N 处',
      jumpLabel: '跳转到第几处',
      noResults: '无结果',
      scopeAll: '全部内容',
      scopeProse: '仅正文',
      scopeTitle: '搜索范围：全部内容（含思考、工具、系统）/ 仅正文',
      matchCase: 'Aa',
      matchCaseTitle: '区分大小写',
      regex: '.*',
      regexTitle: '正则表达式',
      turn: '第 {n} 轮',
      beforeTurn: '第 1 轮之前',
      roleUser: '你',
      roleAssistant: '助手',
      roleReasoning: '思考',
      roleToolCall: '工具调用',
      roleToolResult: '工具输出',
      roleSystem: '系统',
      roleOther: '其他',
      sameText: '同文 ×{n}',
      hits: '{n} 处',
      unrendered: '另有 {n} 处位于折叠/未渲染内容',
      truncated: '结果过多，仅列出前 {n} 处',
      outside: '已排除 {n} 处（思考/工具/系统）',
      notFound: '没有找到可跳转的位置（该段可能已被折叠或尚未挂载）',
      invalidRegex: '正则无效'
    }

    const EN = {
      open: 'Find in session (Ctrl+F)',
      placeholder: 'Find in this session',
      hint: 'Ctrl+F to open · Enter next · Esc to close',
      prev: 'Previous (Shift+Enter)',
      next: 'Next (Enter)',
      close: 'Close (Esc)',
      expand: 'Show results',
      collapse: 'Hide results',
      jumpTitle: 'Click to type a result number and jump straight to it',
      jumpLabel: 'Jump to result number',
      noResults: 'No results',
      scopeAll: 'All',
      scopeProse: 'Messages only',
      scopeTitle: 'Search scope: everything (reasoning, tools, system) or messages only',
      matchCase: 'Aa',
      matchCaseTitle: 'Match case',
      regex: '.*',
      regexTitle: 'Regular expression',
      turn: 'Turn {n}',
      beforeTurn: 'Before turn 1',
      roleUser: 'You',
      roleAssistant: 'Assistant',
      roleReasoning: 'Thinking',
      roleToolCall: 'Tool call',
      roleToolResult: 'Tool output',
      roleSystem: 'System',
      roleOther: 'Other',
      sameText: 'Same text ×{n}',
      hits: '{n} hits',
      unrendered: '{n} more in folded or unrendered content',
      truncated: 'Too many results, first {n} listed',
      outside: '{n} excluded (thinking/tools/system)',
      notFound: 'Nothing to jump to (that part may be collapsed or not mounted)',
      invalidRegex: 'Invalid pattern'
    }

    let DICT = EN
    try {
      DICT = String(window.navigator.language || '').toLowerCase().indexOf('zh') === 0 ? ZH : EN
    } catch {
      /* keep EN */
    }

    function fill(text, vars) {
      let out = text
      if (vars) {
        for (const name of Object.keys(vars)) out = out.split('{' + name + '}').join(String(vars[name]))
      }
      return out
    }

    function localTranslate(key, vars) {
      const dict = DICT || EN
      const text = typeof dict[key] === 'string' ? dict[key] : EN[key] !== undefined ? EN[key] : key
      return fill(text, vars)
    }

    /** Replaced by the Client locale's bound translate once `apply` runs. */
    let translate = localTranslate

    function t(key, vars) {
      try {
        const out = translate(key, vars)
        if (typeof out === 'string' && out.length > 0 && out !== key) return out
      } catch {
        /* fall through to the local table */
      }
      return localTranslate(key, vars)
    }

    // ------------------------------------------------------------ storage --
    function readStorage(key, fallback) {
      try {
        const value = window.localStorage.getItem(key)
        return value === null ? fallback : value
      } catch {
        return fallback
      }
    }

    function writeStorage(key, value) {
      try {
        window.localStorage.setItem(key, String(value))
      } catch {
        /* private mode */
      }
    }

    // ---------------------------------------------------------- diagnostics --
    // (removed after verification)
    // -------------------------------------------------------- text folding --
    const LF = '\n'
    const BACKSLASH = String.fromCharCode(92)
    const QUOTE = String.fromCharCode(34)

    /** Typographic variants folded 1:1 so curly quotes and CJK spaces still match;
     *  length is preserved, which keeps DOM offsets usable. */
    const FOLD = {}
    const FOLD_PAIRS = [
      [8216, 39], [8217, 39], [8218, 39], [8219, 39], [8242, 39],
      [8220, 34], [8221, 34], [8222, 34], [8223, 34], [8243, 34],
      [8208, 45], [8209, 45], [8210, 45], [8211, 45], [8212, 45], [8213, 45], [8722, 45],
      [160, 32], [12288, 32], [65282, 34], [65287, 39],
      [12300, 34], [12301, 34], [12302, 34], [12303, 34], [12296, 34], [12297, 34], [12298, 34], [12299, 34]
    ]
    for (const pair of FOLD_PAIRS) FOLD[String.fromCharCode(pair[0])] = String.fromCharCode(pair[1])

    function foldQuotes(value) {
      const text = String(value === null || value === undefined ? '' : value)
      let out = ''
      for (let i = 0; i < text.length; i += 1) {
        const ch = text.charAt(i)
        out += FOLD[ch] === undefined ? ch : FOLD[ch]
      }
      return out
    }

    function isSpace(code) {
      return code === 32 || code === 9 || code === 10 || code === 13
    }

    function collapse(value) {
      const text = String(value === null || value === undefined ? '' : value)
      let out = ''
      let pending = false
      for (let i = 0; i < text.length; i += 1) {
        if (isSpace(text.charCodeAt(i))) {
          pending = true
          continue
        }
        if (pending && out.length > 0) out += ' '
        pending = false
        out += text.charAt(i)
      }
      return out
    }

    const DEESCAPE = { 110: 32, 114: 32, 116: 32, 34: 34, 39: 39, 47: 47, 92: 92 }
    function deescape(value) {
      const text = String(value === null || value === undefined ? '' : value)
      if (text.indexOf(BACKSLASH) < 0) return text
      let out = ''
      let i = 0
      while (i < text.length) {
        const ch = text.charAt(i)
        if (ch !== BACKSLASH || i + 1 >= text.length) {
          out += ch
          i += 1
          continue
        }
        const code = text.charCodeAt(i + 1)
        if (DEESCAPE[code] !== undefined) {
          out += String.fromCharCode(DEESCAPE[code])
          i += 2
          continue
        }
        if ((code === 117 || code === 85) && i + 5 < text.length) {
          const hex = text.slice(i + 2, i + 6)
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16))
            i += 6
            continue
          }
        }
        out += ch
        i += 1
      }
      return out
    }

    function normalize(value) {
      return foldQuotes(collapse(String(value === null || value === undefined ? '' : value))).toLowerCase()
    }

    // ------------------------------------------------------- store records --
    /** Store render order, used only by the fallback scroll search below. */
    const recordCache = { ranks: new Map(), maxTurn: 0 }
    const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, OPTION: 1, SVG: 1 }
    // ------------------------------------------------------------- matcher --
    function buildMatcher(query, options) {
      const folded = foldQuotes(collapse(String(query === null || query === undefined ? '' : query)))
      const opts = options || {}
      if (folded.length === 0) return null
      if (opts.regex === true) {
        const flags = 'g' + (opts.matchCase === true ? '' : 'i')
        let pattern = null
        try {
          pattern = new RegExp(folded, flags)
        } catch (error) {
          return { invalid: true, reason: String((error && error.message) || error) }
        }
        return {
          query: folded,
          find(text, from) {
            if (from > text.length) return null
            pattern.lastIndex = from
            let match = pattern.exec(text)
            while (match !== null) {
              if (match[0].length > 0) return { at: match.index, len: match[0].length }
              pattern.lastIndex = match.index + 1
              if (pattern.lastIndex > text.length) return null
              match = pattern.exec(text)
            }
            return null
          }
        }
      }
      const needle = opts.matchCase === true ? folded : folded.toLowerCase()
      return {
        query: folded,
        find(text, from) {
          const hay = opts.matchCase === true ? text : text.toLowerCase()
          const at = hay.indexOf(needle, Math.max(0, from))
          return at < 0 ? null : { at: at, len: needle.length }
        }
      }
    }
    /**
     * One hit = one occurrence. Identical content also exists in several nodes
     * (an assistant step and the turn tail render the same sentence), so whole
     * nodes with the same turn and the same full text are folded into the first
     * one; occurrences inside the surviving node stay separate and jumpable.
     */
    /** A rendered row's role, from its flow kind and group part. */
    function roleOfRow(kind, part) {
      if (part === 'reasoning') return 'reasoning'
      const name = String(kind === null || kind === undefined ? '' : kind)
      if (name === 'user' || name === 'steering') return 'user'
      if (name.indexOf('tool') >= 0) return name.indexOf('result') >= 0 ? 'toolResult' : 'toolCall'
      if (name === 'assistant-step' || name === 'assistant') return 'assistant'
      if (name === 'system-prompt' || name === 'context' || name === 'turn-trigger' || name === 'command' || name === 'compaction') return 'system'
      return 'other'
    }

    function readRoles() {
      /* No saved value means the defaults; an empty saved value means the user
       * switched every source off and expects no results. */
      const raw = readStorage(ROLES_KEY, null)
      if (raw === null) return new Set(DEFAULT_ROLES)
      const picked = new Set()
      for (const part of raw.split(',')) {
        const role = part.trim()
        if (role) picked.add(role)
      }
      return picked
    }

    function writeRoles(roles) {
      writeStorage(ROLES_KEY, Array.from(roles).join(','))
    }

    function rowRole(row) {
      return roleOfRow(row.getAttribute('data-chat-flow-kind') || '', row.getAttribute('data-chat-group-part') || '')
    }

    /**
     * Every rendered hit, in document order. Rows live under the transcript's
     * scroll container — not necessarily inside `[data-chat-flow]` — so the
     * scroller is the scope, with the document as the last resort.
     */
    function transcriptRows() {
      if (typeof document === 'undefined') return []
      const box = chatScroller()
      const root = box || document
      try {
        return Array.prototype.slice.call(root.querySelectorAll('[data-chat-node-key]'))
      } catch {
        return []
      }
    }

    function domSearch(query, options, roles) {
      const items = []
      const rows = transcriptRows()
      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r]
        const kind = row.getAttribute('data-chat-flow-kind') || ''
        const part = row.getAttribute('data-chat-group-part') || ''
        const role = roleOfRow(kind, part)
        if (!roles.has(role)) continue
        const analysis = analyze(row)
        if (!analysis.hay) continue
        const matches = findInText(analysis.hay, query, options, MAX_PAINT)
        if (matches.length === 0) continue
        const key = row.getAttribute('data-chat-node-key') || ''
        const turn = Number(row.getAttribute('data-chat-turn'))
        for (let m = 0; m < matches.length; m += 1) {
          const match = matches[m]
          const needleStart = Math.max(0, match.at - 22)
          items.push({
            key: key,
            part: part,
            kind: kind,
            role: role,
            turn: Number.isFinite(turn) ? turn : 0,
            index: items.length,
            at: match.at,
            len: match.len,
            occ: m,
            ratio: match.at / Math.max(1, analysis.hay.length),
            text: analysis.hay,
            match: analysis.hay.slice(match.at, match.at + match.len),
            needle: analysis.hay.slice(needleStart, Math.min(analysis.hay.length, match.at + match.len + 22)),
            needleOffset: match.at - needleStart,
            duplicates: 0
          })
        }
        if (items.length >= MAX_RESULTS) break
      }
      return items
    }

    /**
     * One hit = one occurrence, from the conversation store — that is the only
     * source that still knows about turns the transcript has not rendered yet.
     * Each item carries its rendered part and its ordinal inside that part, which
     * is what the jump uses once the row is on screen.
     */
    /** One rendered sentence can also live in a second node (an assistant step and
     *  the turn tail carry the same text), so whole nodes with the same turn and
     *  the same text are folded into the first one. */
    function mountedRankWindow(box) {
      const ranks = recordCache.ranks
      if (!box || !ranks || !box.querySelectorAll) return null
      const rows = box.querySelectorAll('[data-chat-node-key]')
      let min = Infinity
      let max = -Infinity
      for (let i = 0; i < rows.length; i += 1) {
        const rank = ranks.get(String(rows[i].getAttribute('data-chat-node-key')))
        if (rank === undefined) continue
        if (rank < min) min = rank
        if (rank > max) max = rank
      }
      return min === Infinity ? null : { min: min, max: max }
    }

    function mountedTurnWindow(box) {
      if (!box || !box.querySelectorAll) return null
      const rows = box.querySelectorAll('[data-chat-turn]')
      let min = Infinity
      let max = -Infinity
      for (let i = 0; i < rows.length; i += 1) {
        const value = Number(rows[i].getAttribute('data-chat-turn'))
        if (!Number.isFinite(value)) continue
        if (value < min) min = value
        if (value > max) max = value
      }
      return min === Infinity ? null : { min: min, max: max }
    }

    /** The transcript renders turns on demand, so a distant hit's row may not
     *  exist until the flow is scrolled near it. Binary-search the scroll range
     *  until the row mounts, then stop. */
    async function scrollUntilRow(item) {
      const box = chatScroller()
      if (!box) return null
      const span = box.scrollHeight - box.clientHeight
      if (span <= 0) return null
      const ranks = recordCache.ranks
      const rank = ranks ? ranks.get(String(item.key)) : undefined
      const total = ranks ? ranks.size : 0
      const maxTurn = recordCache.maxTurn || 0
      const turn = Number(item.turn)
      let lo = 0
      let hi = span
      let guess
      if (rank !== undefined && total > 1) guess = Math.round((span * rank) / (total - 1))
      else if (Number.isFinite(turn) && maxTurn > 1) guess = Math.round((span * (turn - 1)) / (maxTurn - 1))
      else guess = Math.round(span / 2)
      for (let round = 0; round < 14; round += 1) {
        box.scrollTop = Math.max(0, Math.min(span, guess))
        await settle(2)
        const row = rowFor(item.key, item.part)
        if (row) return row
        let unitLow = null
        let unitHigh = null
        let unit = null
        if (rank !== undefined) {
          const window2 = mountedRankWindow(box)
          if (window2) {
            unitLow = window2.min
            unitHigh = window2.max
            unit = rank
          }
        }
        if (unitLow === null && Number.isFinite(turn)) {
          const window3 = mountedTurnWindow(box)
          if (window3) {
            unitLow = window3.min
            unitHigh = window3.max
            unit = turn
          }
        }
        if (unitLow === null) break
        if (unit < unitLow) hi = Math.min(hi, box.scrollTop)
        else if (unit > unitHigh) lo = Math.max(lo, box.scrollTop)
        else break
        if (hi - lo <= 8) break
        const next = Math.round((lo + hi) / 2)
        if (next === Math.round(box.scrollTop)) break
        guess = next
      }
      return null
    }

    /** The rendered group part that carries a hit role. */
    function groupPartFor(role) {
      if (role === 'reasoning') return 'reasoning'
      if (role === 'user' || role === 'assistant' || role === 'toolCall' || role === 'toolResult') return 'response'
      return ''
    }

    function rowFor(key, part) {
      const rows = rowsFor(key)
      if (rows.length === 0) return null
      if (rows.length === 1) return rows[0]
      const raw = part === null || part === undefined ? '' : String(part)
      const want = groupPartFor(raw) || raw
      if (want) {
        for (const row of rows) {
          if ((row.getAttribute('data-chat-group-part') || '') === want) return row
        }
      }
      return rows[0]
    }

    // --------------------------------------------------------- DOM helpers --
    function cssEscape(value) {
      try {
        if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value))
      } catch {
        /* fall through */
      }
      return String(value).replace(/["\\]/g, '\\$&')
    }

    function rowsFor(key) {
      if (!key) return []
      try {
        return Array.prototype.slice.call(document.querySelectorAll('[data-chat-node-key="' + cssEscape(key) + '"]'))
      } catch {
        return []
      }
    }

    function turnElement(turn) {
      if (!Number.isFinite(Number(turn))) return null
      try {
        return document.querySelector('[data-chat-turn="' + cssEscape(String(Number(turn))) + '"]')
      } catch {
        return null
      }
    }

    /** Nearest scrollable ancestor of the chat flow — the element a jump moves.
     *  A virtualizer may clip with `overflow: hidden` and still scroll
     *  programmatically, so a tall clipped ancestor is the fallback. */
    function chatScroller() {
      if (typeof document === 'undefined') return null
      const flow = document.querySelector('[data-chat-flow]')
      let el = flow ? flow.parentElement : document.querySelector('[data-chat-node-key]')
      let fallback = null
      while (el && el !== document.body && el !== document.documentElement) {
        let style = null
        try {
          style = getComputedStyle(el)
        } catch {
          style = null
        }
        const overflow = style ? /(auto|scroll)/.test(style.overflowY) : false
        const room = el.scrollHeight - el.clientHeight
        if (overflow && room > 8) return el
        if (fallback === null && room > 40 && el.clientHeight > 120) fallback = el
        el = el.parentElement
      }
      return fallback
    }

    /** The rendered transcript: search/paint scope. */
    function flowRoot() {
      if (typeof document === 'undefined') return null
      const flow = document.querySelector('[data-chat-flow]')
      if (flow) return flow
      return chatScroller()
    }

    function measureTop() {
      if (typeof document === 'undefined') return 56
      const flow = document.querySelector('[data-chat-flow]')
      if (flow) {
        const rect = flow.getBoundingClientRect()
        if (rect && rect.top > 0) return Math.round(rect.top) + 10
      }
      const toggle = document.querySelector('[data-dss-toggle]')
      if (toggle) {
        const rect = toggle.getBoundingClientRect()
        if (rect && rect.height > 0) return Math.round(rect.bottom) + 10
      }
      return 56
    }

    /** Concatenate an element's text nodes into one string plus the map back to
     *  them: markdown splits a phrase across inline nodes, so a heading split by
     *  <strong> would never match per node. */
    function textMapOf(element) {
      const map = []
      const parts = []
      let length = 0
      if (!element || typeof document.createTreeWalker !== 'function') return { text: '', map: map }
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement
          if (!parent) return NodeFilter.FILTER_REJECT
          if (SKIP_TAGS[parent.tagName] === 1) return NodeFilter.FILTER_REJECT
          if (parent.isContentEditable) return NodeFilter.FILTER_REJECT
          if (typeof parent.closest === 'function' && parent.closest('.dss-panel')) return NodeFilter.FILTER_REJECT
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        }
      })
      let node = walker.nextNode()
      while (node !== null) {
        const value = node.nodeValue || ''
        if (value.length > 0) {
          map.push({ node: node, start: length, end: length + value.length })
          parts.push(value)
          length += value.length
        }
        node = walker.nextNode()
      }
      return { text: parts.join(''), map: map }
    }

    function rangeAt(map, from, to) {
      let start = null
      let end = null
      for (const entry of map) {
        if (start === null && from >= entry.start && from < entry.end) start = { node: entry.node, offset: from - entry.start }
        if (to > entry.start && to <= entry.end) {
          end = { node: entry.node, offset: to - entry.start }
          break
        }
      }
      if (start === null || end === null) return null
      const range = document.createRange()
      try {
        range.setStart(start.node, start.offset)
        range.setEnd(end.node, end.offset)
      } catch {
        return null
      }
      return range
    }

    /**
     * Folded + whitespace-collapsed haystack for one element, plus a map from each
     * collapsed index back to the raw text offset. Node text is collapsed while
     * rendered markdown is not, so matching has to ignore the extra whitespace
     * without losing the position needed for an exact Range.
     */
    function analyze(element) {
      const scanned = textMapOf(element)
      const raw = foldQuotes(scanned.text)
      const chars = []
      const offsets = []
      let pending = false
      for (let i = 0; i < raw.length; i += 1) {
        if (isSpace(raw.charCodeAt(i))) {
          pending = true
          continue
        }
        if (pending && chars.length > 0) {
          chars.push(' ')
          offsets.push(i)
        }
        pending = false
        chars.push(raw.charAt(i))
        offsets.push(i)
      }
      return { hay: chars.join(''), offsets: offsets, map: scanned.map, raw: raw }
    }

    /** Range for a match found in the collapsed haystack. `extra` stretches the
     *  match past the stored needle so the full occurrence is painted. */
    function rangeIn(analysis, from, to) {
      if (!analysis || from < 0 || to <= from) return null
      const last = analysis.offsets.length - 1
      if (from > last) return null
      const start = analysis.offsets[from]
      const endIndex = Math.min(to - 1, last)
      const end = analysis.offsets[endIndex] + 1
      return rangeAt(analysis.map, start, end)
    }

    function findInText(text, query, options, cap) {
      const out = []
      const limit = cap === undefined ? MAX_PAINT : cap
      const folded = foldQuotes(String(query === null || query === undefined ? '' : query))
      if (!folded) return out
      const regex = options && options.regex === true
      const matchCase = options && options.matchCase === true
      if (regex) {
        let pattern = null
        try {
          pattern = new RegExp(folded, matchCase ? 'g' : 'gi')
        } catch {
          return out
        }
        let match = pattern.exec(text)
        while (match !== null && out.length < limit) {
          if (match[0].length > 0) out.push({ at: match.index, len: match[0].length })
          else pattern.lastIndex += 1
          if (pattern.lastIndex > text.length) break
          match = pattern.exec(text)
        }
        return out
      }
      const needle = matchCase ? folded : folded.toLowerCase()
      const hay = matchCase ? text : text.toLowerCase()
      let from = 0
      while (out.length < limit) {
        const at = hay.indexOf(needle, from)
        if (at < 0) break
        out.push({ at: at, len: needle.length })
        from = at + Math.max(1, needle.length)
      }
      return out
    }

    // ----------------------------------------------------------- highlight --
    function hlRegistry() {
      try {
        return window.CSS && window.CSS.highlights ? window.CSS.highlights : null
      } catch {
        return null
      }
    }

    function hlCtor() {
      try {
        return typeof window.Highlight === 'function' ? window.Highlight : null
      } catch {
        return null
      }
    }

    function collectRanges(element, query, options, out, cap) {
      if (!element) return
      const analysis = analyze(element)
      if (!analysis.hay) return
      const matches = findInText(analysis.hay, query, options, cap)
      for (const match of matches) {
        if (out.length >= cap) return
        const range = rangeIn(analysis, match.at, match.at + match.len)
        if (range) out.push(range)
      }
    }

    /** Faintly mark every mounted occurrence, so the list maps onto the transcript. */
    function paintAll(query, options, roles) {
      const registry = hlRegistry()
      const Highlight = hlCtor()
      if (!registry || !Highlight) return
      const ranges = []
      const trimmed = String(query === null || query === undefined ? '' : query).trim()
      if (trimmed) {
        const rows = transcriptRows()
        if (rows.length > 0) {
          for (let i = 0; i < rows.length && ranges.length < MAX_PAINT; i += 1) {
            if (roles && !roles.has(rowRole(rows[i]))) continue
            collectRanges(rows[i], trimmed, options, ranges, MAX_PAINT)
          }
        } else {
          collectRanges(flowRoot(), trimmed, options, ranges, MAX_PAINT)
        }
      }
      try {
        if (ranges.length === 0) registry.delete(HL_ALL)
        else registry.set(HL_ALL, new Highlight(...ranges))
      } catch {
        /* a host without the API keeps its plain text */
      }
    }

    /**
     * The current hit gets its own stronger highlight, exactly on that occurrence.
     * Items come from this very row, so their ordinal inside it is authoritative;
     * the needle and the relative position are only fallbacks for a row that was
     * re-rendered between the search and the click.
     */
    function paintCurrent(row, options) {
      const registry = hlRegistry()
      const Highlight = hlCtor()
      const ranges = []
      if (row && registry && Highlight) {
        const analysis = analyze(row)
        const matchLen = Math.max(1, Number(options.matchLen) || 1)
        const matches = findInText(analysis.hay, options.query, options, MAX_PAINT)
        const expected = options.matchText ? normalize(options.matchText) : ''
        const isHit = (start) =>
          start >= 0 &&
          start + matchLen <= analysis.hay.length &&
          (!expected || normalize(analysis.hay.slice(start, start + matchLen)) === expected)
        let start = -1
        /* A needle that appears exactly once in the row is the safest anchor:
         * it pins the occurrence regardless of how many copies the store versus
         * the DOM holds. Ambiguous needles are ignored — never guessed. */
        for (const candidate of needleCandidates(options)) {
          const valid = []
          for (const hit of findInText(analysis.hay, candidate.text, { matchCase: options.matchCase === true }, 20)) {
            const at = hit.at + candidate.local
            if (isHit(at)) valid.push(at)
          }
          if (valid.length === 1) {
            start = valid[0]
            break
          }
        }
        if (start < 0 && matches.length > 0) {
          const occ = Number(options.occ)
          const index = Number.isFinite(occ) && occ >= 0 ? Math.min(occ, matches.length - 1) : 0
          start = matches[index].at
        }
        if (start >= 0) {
          const range = rangeIn(analysis, start, start + matchLen)
          if (range) ranges.push(range)
        }
        try {
          if (ranges.length === 0) registry.delete(HL_CUR)
          else registry.set(HL_CUR, new Highlight(...ranges))
        } catch {
          /* ignore */
        }
      }
      return ranges
    }

    function clearHighlight() {
      const registry = hlRegistry()
      if (!registry) return
      try {
        registry.delete(HL_ALL)
        registry.delete(HL_CUR)
      } catch {
        /* ignore */
      }
    }

    // --------------------------------------------------------------- jump --
    function settle(frames) {
      const rounds = Math.max(1, frames === undefined ? 2 : frames)
      return new Promise((resolve) => {
        let left = rounds
        const tick = () => {
          left -= 1
          if (left > 0) requestAnimationFrame(tick)
          else setTimeout(resolve, 40)
        }
        requestAnimationFrame(tick)
      })
    }

    function centerOn(box, element, ranges) {
      if (!box || !element) return
      let target = null
      const range = ranges && ranges[0]
      if (range && typeof range.getBoundingClientRect === 'function') {
        try {
          const rect = range.getBoundingClientRect()
          if (rect && rect.height > 0) target = rect
        } catch {
          target = null
        }
      }
      if (!target) target = element.getBoundingClientRect()
      const boxRect = box.getBoundingClientRect()
      const delta = target.top + target.height / 2 - (boxRect.top + boxRect.height / 2)
      if (Math.abs(delta) > 1) box.scrollTop = box.scrollTop + delta
    }
    /**
     * Locate one occurrence using both signals: the text before/after the hit
     * narrows the candidates (an echoed copy inside a tool output makes a plain
     * ordinal drift), then the hit's ordinal inside its part disambiguates when
     * the same sentence is rendered twice. Anchors alone cannot be trusted for
     * that decision — the echo is usually the wrong copy.
     */
    /** Short slices around the hit, longest first. Markdown can rewrite part of a
     *  longer window, so each candidate is tried until one survives rendering. */
    function needleCandidates(options) {
      const needle = typeof options.needle === 'string' ? options.needle : ''
      if (needle.length < 4) return []
      const offset = Math.max(0, Number(options.needleOffset) || 0)
      const matchLen = Math.max(1, Number(options.matchLen) || 1)
      const out = []
      for (const pad of [22, 14, 8, 4]) {
        const start = Math.max(0, offset - pad)
        const end = Math.min(needle.length, offset + matchLen + pad)
        if (end - start < Math.max(4, matchLen + 2)) continue
        out.push({ text: needle.slice(start, end), local: offset - start })
      }
      return out
    }
    /** Among a node's rows (one node can be split into group parts), the hit's own
     *  part wins: expanding a collapsed part is better than landing on a sibling
     *  that merely contains the same word more often. */
    /** Bring the matched text itself to the middle: the text node's parent is the
     *  line/code span that owns the hit, so this is the most precise anchor. */
    function revealRange(range) {
      if (!range) return false
      try {
        const node = range.startContainer
        const element = node && node.nodeType === 3 ? node.parentElement : node
        if (element && typeof element.scrollIntoView === 'function') {
          element.scrollIntoView({ block: 'center', inline: 'nearest' })
          return true
        }
      } catch {
        /* fall through to the row */
      }
      return false
    }

    async function show(row, options) {
      const ranges = paintCurrent(row, options)
      if (!revealRange(ranges[0])) {
        try {
          row.scrollIntoView({ block: 'center', inline: 'nearest' })
        } catch {
          /* ignore */
        }
      }
      await settle(2)
      const box = chatScroller()
      if (box) {
        let rect = null
        if (ranges.length > 0) {
          try {
            rect = ranges[0].getBoundingClientRect()
          } catch {
            rect = null
          }
        }
        if (!rect || rect.height === 0) rect = row.getBoundingClientRect()
        const boxRect = box.getBoundingClientRect()
        if (rect.bottom < boxRect.top + 8 || rect.top > boxRect.bottom - 8) {
          centerOn(box, row, ranges)
          await settle(1)
        }
      }
      const rowRect = row.getBoundingClientRect()
      let hitTop = -1
      if (ranges.length > 0) {
        try {
          hitTop = Math.round(ranges[0].getBoundingClientRect().top)
        } catch {
          hitTop = -1
        }
      }
      return {
        ranges: ranges.length,
        hitTop: hitTop,
        rowTop: Math.round(rowRect.top),
        rowH: Math.round(rowRect.height)
      }
    }
    /** A row inside a collapsed step keeps its markup but renders nothing; the
     *  browser will not scroll to it. Expand the disclosure that hides it. */
    function isVisible(element) {
      if (!element || !element.getClientRects) return false
      try {
        if (element.hidden) return false
        return element.getClientRects().length > 0
      } catch {
        return false
      }
    }

    function expandAncestors(element) {
      let opened = 0
      let el = element
      for (let depth = 0; depth < 4 && el && el !== document.body; depth += 1) {
        if (!isVisible(el) && el.parentElement) {
          const toggles = el.parentElement.querySelectorAll('button[aria-expanded="false"]')
          for (let i = 0; i < toggles.length && opened < 2; i += 1) {
            try {
              toggles[i].click()
              opened += 1
            } catch {
              /* a hostile control must not stop the jump */
            }
          }
        }
        el = el.parentElement
      }
      return opened
    }

    /** Open collapsed disclosure controls so a hit inside a folded step can render.
     *  Only aria-expanded toggles are touched: that attribute belongs to disclosures. */
    function expandCollapsed(element, limit) {
      if (!element || !element.querySelectorAll) return 0
      const toggles = element.querySelectorAll('button[aria-expanded="false"]')
      let opened = 0
      for (let i = 0; i < toggles.length && opened < (limit === undefined ? 3 : limit); i += 1) {
        try {
          toggles[i].click()
          opened += 1
        } catch {
          /* a hostile control must not stop the jump */
        }
      }
      return opened
    }

    /**
     * The row that actually renders this text. A store node does not always own a
     * row that draws it (turn tails, process summaries, context nodes), so a jump
     * must be allowed to land on the sibling row that does.
     */
    /** One reveal at a time: a newer jump invalidates the running one. */
    let revealToken = 0

    /**
     * Reveal one hit. The node's own key is trusted while scrolling; text matching
     * is confined to the target turn, because injected context repeats the same
     * sentence in many nodes.
     */
    async function reveal(item, view) {
      if (!item || !item.key) return false
      const token = ++revealToken
      const stale = () => token !== revealToken
      const options = {
        query: String((view && view.query) || '').trim(),
        needle: item.needle || item.match || '',
        needleOffset: item.needleOffset || 0,
        matchLen: item.len,
        occ: item.occ,
        ratio: item.ratio,
        matchText: item.match,
        matchCase: !!(view && view.matchCase),
        regex: !!(view && view.regex)
      }
      /* The item came from this very row, so the row is the landing target; the
       * only reason it could be gone is virtualization, which the turn scroll
       * below brings back. */
      let row = rowFor(item.key, item.part)
      if (!row) {
        row = await scrollUntilRow(item)
        if (stale()) return false
      }
      if (!row) {
        const box = chatScroller()
        const holder = turnElement(item.turn)
        if (box && holder) {
          centerOn(box, holder, null)
          await settle(2)
          if (stale()) return false
          row = rowFor(item.key, item.part)
        }
      }
      if (!row) return false
      /* A collapsed step hides the row without removing it: open it first. */
      if (!isVisible(row)) {
        const revealed = expandAncestors(row)
        if (revealed > 0) await settle(2)
        if (stale()) return false
      }
      /* A collapsed part renders at zero height: open it before landing. */
      if (row.getBoundingClientRect().height < 24) {
        const opened = expandCollapsed(row, 3)
        if (opened > 0) await settle(2)
      }
      if (stale()) return false
      const info = await show(row, options)
      return info.ranges > 0
    }

    // ----------------------------------------------------------------- CSS --
    const CSS = `
.dss-toggle{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);cursor:pointer;flex:none}
.dss-toggle:hover{background:color-mix(in srgb,currentColor 14%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-toggle[data-on="true"]{color:var(--dsw-alias-label-primary,#1f2328);background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2328) 10%,transparent)}
.dss-panel{position:fixed;right:24px;z-index:2147483000;box-sizing:border-box;width:min(620px,calc(100vw - 32px));display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:var(--dsw-radius-lg,12px);border:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-1,#26262a);color:var(--dsw-alias-label-primary,#e8eaed);box-shadow:0 10px 28px rgba(0,0,0,.18);font-size:13px;line-height:1.45}
.dss-row{display:flex;align-items:center;gap:4px}
.dss-mag{flex:none;color:var(--dsw-alias-label-secondary,#9aa0a6);margin-left:4px}
.dss-input{flex:1;min-width:0;height:30px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l4,rgba(127,127,127,.4));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-3,#323236);color:inherit;font:inherit;font-size:13px;outline:none}
.dss-input:focus{border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.5))}
.dss-input::placeholder{color:var(--dsw-alias-label-secondary,#9aa0a6)}
.dss-count{min-width:64px;padding:0 4px;border:0;border-radius:6px;background:transparent;text-align:right;font-family:inherit;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#5c6570);font-size:12px;line-height:22px;flex:none;cursor:text}
.dss-count:hover{background:var(--dsw-alias-bg-layer-3,#323236);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-count[data-empty="true"]{color:var(--dsw-alias-state-error-primary,#e5484d);cursor:default}
.dss-count[data-empty="true"]:hover{background:transparent;color:var(--dsw-alias-state-error-primary,#e5484d)}
.dss-count[data-editing="true"]{display:inline-flex;align-items:center;justify-content:flex-end;gap:1px;background:transparent;cursor:text}
.dss-jump{width:3.6ch;height:22px;padding:0 3px;border:.5px solid var(--dsw-alias-border-l4,rgba(127,127,127,.4));border-radius:6px;background:var(--dsw-alias-bg-layer-3,#323236);color:var(--dsw-alias-label-primary,#e8eaed);font:inherit;font-size:12px;font-variant-numeric:tabular-nums;text-align:right;outline:none}
.dss-jump:focus{border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.55))}
.dss-jump-total{color:var(--dsw-alias-label-secondary,#5c6570);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dss-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);cursor:pointer;flex:none}
.dss-btn:hover{background:var(--dsw-alias-bg-layer-3,#323236);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-btn[data-on="true"]{background:var(--dsw-alias-bg-layer-3,#323236);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-btn[disabled]{opacity:.35;cursor:default;background:transparent}
.dss-tools{display:flex;align-items:center;gap:4px;padding:0 2px;min-height:22px;flex-wrap:wrap}
.dss-opt{height:22px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l4,rgba(127,127,127,.4));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);font:inherit;font-size:11px;line-height:20px;cursor:pointer;flex:none}
.dss-role{font-size:10.5px;padding:0 5px}
.dss-opt:hover{color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-opt[data-on="true"]{border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.55));background:var(--dsw-alias-bg-layer-3,#323236);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-note{margin-left:auto;padding-left:8px;min-width:0;font-size:11px;color:var(--dsw-alias-label-secondary,#9aa0a6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-role[data-role="user"][data-on="true"]{border-color:color-mix(in srgb,#4d9cff 70%,transparent);color:color-mix(in srgb,#4d9cff 85%,currentColor)}
.dss-role[data-role="assistant"][data-on="true"]{border-color:color-mix(in srgb,#3ecf8e 70%,transparent);color:color-mix(in srgb,#3ecf8e 85%,currentColor)}
.dss-role[data-role="reasoning"][data-on="true"]{border-color:color-mix(in srgb,#b28dff 70%,transparent);color:color-mix(in srgb,#b28dff 85%,currentColor)}
.dss-role[data-role="toolCall"][data-on="true"]{border-color:color-mix(in srgb,#ffb020 70%,transparent);color:color-mix(in srgb,#ffb020 85%,currentColor)}
.dss-role[data-role="toolResult"][data-on="true"]{border-color:color-mix(in srgb,#ff8a5c 70%,transparent);color:color-mix(in srgb,#ff8a5c 85%,currentColor)}
.dss-role[data-on="false"]{opacity:.45;border-style:dashed}
.dss-list{position:relative;max-height:min(46vh,400px);overflow:auto;margin:0;padding:4px 0 0;list-style:none;border-top:.5px solid var(--dsw-alias-border-l3,rgba(127,127,127,.28));overscroll-behavior:contain}
.dss-group{position:sticky;top:0;z-index:1;padding:3px 6px;background:var(--dsw-alias-bg-layer-1,#26262a);color:var(--dsw-alias-label-secondary,#9aa0a6);font-size:11px;letter-spacing:.02em}
.dss-hit{display:block;width:100%;box-sizing:border-box;text-align:left;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer;font:inherit}
.dss-hit:hover{background:var(--dsw-alias-bg-layer-2,#2c2c30)}
.dss-hit[data-active="true"]{background:var(--dsw-alias-bg-layer-2,#2c2c30);box-shadow:inset 2px 0 0 var(--dsw-alias-label-secondary,#9aa0a6)}
.dss-chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:2px}
.dss-chip{padding:0 5px;border-radius:4px;font-size:10px;line-height:16px;background:color-mix(in srgb,currentColor 10%,transparent);color:var(--dsw-alias-label-secondary,#9aa0a6)}
.dss-chip[data-role="user"]{background:color-mix(in srgb,#4d9cff 22%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-chip[data-role="assistant"]{background:color-mix(in srgb,#3ecf8e 20%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-chip[data-role="reasoning"]{background:color-mix(in srgb,#b28dff 20%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-chip[data-role="toolCall"]{background:color-mix(in srgb,#ffb020 24%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-chip[data-role="toolResult"]{background:color-mix(in srgb,#ff8a5c 22%,transparent);color:var(--dsw-alias-label-primary,#e8eaed)}
.dss-snip{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px;color:var(--dsw-alias-label-secondary,#9aa0a6)}
.dss-mark{border-radius:2px;background:rgba(255,214,10,.42);color:inherit}
::highlight(dsh-session-search-all){background-color:rgba(255,214,10,.42);color:inherit}
::highlight(dsh-session-search-current){background-color:rgba(255,184,0,.78);color:#1f2328}
`

    // ------------------------------------------------------------ component --
    function noStore() {
      return undefined
    }

    function roleLabel(role) {
      if (role === 'user') return t('roleUser')
      if (role === 'assistant') return t('roleAssistant')
      if (role === 'reasoning') return t('roleReasoning')
      if (role === 'toolCall') return t('roleToolCall')
      if (role === 'toolResult') return t('roleToolResult')
      if (role === 'system') return t('roleSystem')
      return t('roleOther')
    }

    function snippetParts(item) {
      const text = String(item.text || '')
      const at = Math.max(0, Number(item.at) || 0)
      const len = Math.max(1, Number(item.len) || 1)
      const start = Math.max(0, at - 48)
      const end = Math.min(text.length, at + len + 64)
      return {
        prefix: start > 0 ? '…' : '',
        before: text.slice(start, at),
        match: text.slice(at, at + len),
        after: text.slice(at + len, end),
        suffix: end < text.length ? '…' : ''
      }
    }

    function iconButton(label, shape, onClick, disabled, extra) {
      return h(
        'button',
        Object.assign(
          {
            type: 'button',
            className: 'dss-btn',
            title: label,
            'aria-label': label,
            disabled: disabled === true,
            onClick: onClick
          },
          extra || {}
        ),
        h(
          'svg',
          {
            width: 14,
            height: 14,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.7,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true'
          },
          shape
        )
      )
    }

    function HitRow(props) {
      const item = props.item
      const parts = snippetParts(item)
      const chips = [h('span', { key: 'role', className: 'dss-chip', 'data-role': item.role }, roleLabel(item.role))]
      if (Number.isFinite(item.turn) && item.turn > 0) {
        chips.push(h('span', { key: 'turn', className: 'dss-chip' }, t('turn', { n: item.turn })))
      }
      if (item.duplicates > 0) {
        chips.push(h('span', { key: 'dup', className: 'dss-chip' }, t('sameText', { n: item.duplicates + 1 })))
      }
      return h(
        'button',
        {
          type: 'button',
          className: 'dss-hit',
          'data-active': props.active ? 'true' : 'false',
          onClick: () => props.onPick(props.index),
          title: parts.before + parts.match + parts.after
        },
        h('span', { className: 'dss-chips' }, chips),
        h(
          'span',
          { className: 'dss-snip' },
          parts.prefix + parts.before,
          h('mark', { className: 'dss-mark' }, parts.match),
          parts.after + parts.suffix
        )
      )
    }

    function SessionSearch(props) {
      const chatHook = typeof props.useChat === 'function' ? props.useChat : noStore
      const order = chatHook((state) => (state && typeof state === 'object' ? state.order : undefined))
      const nodes = chatHook((state) => (state && typeof state === 'object' ? state.nodes : undefined))

      const sessionId = props.sessionId === null || props.sessionId === undefined ? '' : String(props.sessionId)

      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [hits, setHits] = useState([])
      const [outside, setOutside] = useState(0)
      const [truncated, setTruncated] = useState(false)
      const [active, setActive] = useState(0)
      const [expanded, setExpanded] = useState(false)
      const [roles, setRoles] = useState(readRoles)
      const [matchCase, setMatchCase] = useState(() => readStorage(CASE_KEY, '0') === '1')
      const [regex, setRegex] = useState(() => readStorage(REGEX_KEY, '0') === '1')
      const [badPattern, setBadPattern] = useState('')
      const [notice, setNotice] = useState('')
      const [topPx, setTopPx] = useState(56)
      const [revision, setRevision] = useState(0)
      /* 计数 `3/56` 可点开直接填序号：null = 只读，字符串 = 正在编辑。 */
      const [jumpText, setJumpText] = useState(null)

      const openRef = useRef(false)
      const queryRef = useRef('')
      const hitsRef = useRef(hits)
      const activeRef = useRef(0)
      const viewRef = useRef({ query: '', matchCase: false, regex: false })
      const rolesRef = useRef(roles)
      rolesRef.current = roles
      const hitsQueryRef = useRef('')
      const inputRef = useRef(null)
      const listRef = useRef(null)
      const jumpRef = useRef(null)
      /** 已提交/已取消：onBlur 在卸载时还会来一次，用它挡住重复跳转。 */
      const jumpDoneRef = useRef(false)
      const goToRef = useRef(null)
      const stepRef = useRef(null)
      const toggleRef = useRef(null)
      const closeRef = useRef(null)

      openRef.current = open
      queryRef.current = query
      hitsRef.current = hits
      activeRef.current = active
      viewRef.current = { query: query.trim(), matchCase: matchCase, regex: regex }

      // ---- jump / step -----------------------------------------------------
      const goTo = useCallback((index) => {
        const list = hitsRef.current
        if (list.length === 0) return
        const next = ((index % list.length) + list.length) % list.length
        activeRef.current = next
        setActive(next)
        setNotice('')
        reveal(list[next], viewRef.current)
          .then((ok) => {
            if (!ok) setNotice(t('notFound'))
          })
          .catch(() => {
            setNotice(t('notFound'))
          })
      }, [])
      goToRef.current = goTo

      const step = useCallback((delta) => {
        if (hitsRef.current.length === 0) return
        goToRef.current(activeRef.current + delta)
      }, [])
      stepRef.current = step

      // ---- jump to an explicit index ---------------------------------------
      const beginJump = useCallback(() => {
        if (hitsRef.current.length === 0) return
        jumpDoneRef.current = false
        setJumpText(String(activeRef.current + 1))
        window.setTimeout(() => {
          const node = jumpRef.current
          if (node) {
            node.focus()
            node.select()
          }
        }, 0)
      }, [])

      const cancelJump = useCallback(() => {
        jumpDoneRef.current = true
        setJumpText(null)
        window.setTimeout(() => {
          if (inputRef.current) inputRef.current.focus()
        }, 0)
      }, [])

      const endJump = useCallback((value) => {
        if (jumpDoneRef.current) return
        jumpDoneRef.current = true
        const total = hitsRef.current.length
        setJumpText(null)
        if (!total) return
        const parsed = Math.round(Number(String(value === null || value === undefined ? '' : value).trim()))
        if (!Number.isFinite(parsed)) return
        goToRef.current(Math.min(Math.max(parsed, 1), total) - 1)
      }, [])

      // ---- open / close ----------------------------------------------------
      const openBar = useCallback(() => {
        const saved = readStorage(Q_PREFIX + sessionId, '')
        setQuery(saved)
        setOpen(true)
        setNotice('')
        setJumpText(null)
        setTopPx(measureTop())
        window.setTimeout(() => {
          const input = inputRef.current
          if (input) {
            input.focus()
            input.select()
          }
        }, 0)
      }, [sessionId])

      const closeBar = useCallback(() => {
        if (queryRef.current.trim()) writeStorage(Q_PREFIX + sessionId, queryRef.current.trim())
        setOpen(false)
        setNotice('')
        clearHighlight()
      }, [sessionId])
      closeRef.current = closeBar

      const toggle = useCallback(() => {
        if (openRef.current) closeRef.current()
        else openBar()
      }, [openBar])
      toggleRef.current = toggle

      // ---- shortcuts -------------------------------------------------------
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.isComposing) return
          const key = String(event.key || '')
          const lower = key.toLowerCase()
          const mod = event.ctrlKey || event.metaKey
          const openChord = lower === 'f' && ((mod && !event.altKey) || (event.altKey && !mod))
          if (openChord) {
            /* Taken over even if something upstream already called preventDefault:
             * a host menu or shortcut layer must not make the find bar unreachable. */
            event.preventDefault()
            event.stopPropagation()
            const target = event.target
            const inside =
              target && target.nodeType === 1 && typeof target.closest === 'function' && target.closest('.dss-panel')
            if (inside && openRef.current && inputRef.current) {
              inputRef.current.focus()
              inputRef.current.select()
              return
            }
            toggleRef.current()
            return
          }
          if (event.defaultPrevented) return
          if (key === 'Escape' && openRef.current) {
            /* 序号输入框里的 Esc 只取消编辑，不关整个面板。 */
            const target = event.target
            const inJump =
              target && target.nodeType === 1 && typeof target.closest === 'function' && target.closest('.dss-jump')
            if (inJump) return
            event.preventDefault()
            event.stopPropagation()
            closeRef.current()
            return
          }
          if (openRef.current && (key === 'F3' || (mod && !event.altKey && lower === 'g'))) {
            event.preventDefault()
            event.stopPropagation()
            stepRef.current(event.shiftKey ? -1 : 1)
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [])

      // ---- restored query per session -------------------------------------
      useEffect(() => {
        if (!open) return
        setQuery(readStorage(Q_PREFIX + sessionId, ''))
      }, [sessionId, open])

      // ---- search ----------------------------------------------------------
      // Only a new search should move the transcript. Passive rescans must not
      // pull the user back to the last hit while they navigate or scroll up.
      useEffect(() => {
        hitsQueryRef.current = ''
      }, [open, sessionId, query.trim(), roles, matchCase, regex])

      useEffect(() => {
        if (!open) return undefined
        const trimmed = query.trim()
        if (!trimmed) {
          setHits([])
          setOutside(0)
          setTruncated(false)
          setBadPattern('')
          setActive(0)
          return undefined
        }
        const id = window.setTimeout(() => {
          const options = { matchCase: matchCase, regex: regex }
          const items = domSearch(trimmed, options, roles)
          const initial = hitsQueryRef.current !== trimmed
          const previous = hitsRef.current[activeRef.current]
          setBadPattern('')
          hitsRef.current = items
          setHits(items)
          setOutside(0)
          setTruncated(items.length >= MAX_RESULTS)
          if (initial && items.length) {
            hitsQueryRef.current = trimmed
            goToRef.current(items.length - 1)
            return
          }
          const found = previous ? items.findIndex((item) =>
            item.key === previous.key && item.part === previous.part && item.at === previous.at
          ) : -1
          const next = found >= 0 ? found : Math.max(0, items.length - 1)
          activeRef.current = next
          setActive(next)
        }, 140)
        return () => window.clearTimeout(id)
      }, [open, sessionId, query, order, nodes, roles, matchCase, regex, revision])

      // ---- remember the query ---------------------------------------------
      useEffect(() => {
        if (!open) return
        const trimmed = query.trim()
        if (trimmed) writeStorage(Q_PREFIX + sessionId, trimmed)
      }, [open, query, sessionId])

      // ---- paint -----------------------------------------------------------
      useEffect(() => {
        if (!open) return
        const trimmed = query.trim()
        if (!trimmed) {
          clearHighlight()
          return
        }
        paintAll(trimmed, { matchCase: matchCase, regex: regex }, roles)
      }, [open, query, hits, matchCase, regex])

      useEffect(() => {
        if (!open) return
        const item = hits[active]
        if (!item) return
        const asked = hitsQueryRef.current
        if (!asked) return
        const options = {
          query: asked,
          needle: item.needle,
          needleOffset: item.needleOffset,
          matchLen: item.len,
          occ: item.occ,
          ratio: item.ratio,
          matchText: item.match,
          before: item.before,
          after: item.after,
          matchCase: matchCase,
          regex: regex
        }
        paintCurrent(rowFor(item.key, item.part), options)
      }, [open, hits, active, matchCase, regex])

      // ---- keep highlights and results alive across re-renders and streaming --
      useEffect(() => {
        if (!open) return undefined
        let timer = 0
        const observer = new MutationObserver((records) => {
          const trimmed = queryRef.current.trim()
          if (!trimmed) return
          /* Our own panel re-renders must not feed the observer. */
          const own = records.every((record) => {
            const target = record.target
            const element = target && (target.nodeType === 1 ? target : target.parentElement)
            return !!(element && typeof element.closest === 'function' && element.closest('.dss-panel'))
          })
          if (own) return
          window.clearTimeout(timer)
          timer = window.setTimeout(() => {
            const view = viewRef.current
            if (!view.query) return
            paintAll(view.query, view, rolesRef.current)
            const item = hitsRef.current[activeRef.current]
            if (item) {
              const options = {
                query: view.query,
                needle: item.needle,
                needleOffset: item.needleOffset,
                matchLen: item.len,
                occ: item.occ,
                ratio: item.ratio,
                matchText: item.match,
                matchCase: view.matchCase,
                regex: view.regex
              }
              paintCurrent(rowFor(item.key, item.part), options)
            }
            setRevision((value) => value + 1)
          }, 320)
        })
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })
        return () => {
          observer.disconnect()
          window.clearTimeout(timer)
        }
      }, [open])

      // ---- geometry --------------------------------------------------------
      useEffect(() => {
        if (!open) return undefined
        const place = () => setTopPx(measureTop())
        place()
        const id = window.setTimeout(place, 90)
        window.addEventListener('resize', place)
        return () => {
          window.clearTimeout(id)
          window.removeEventListener('resize', place)
        }
      }, [open])

      // ---- keep the active row visible in the list -------------------------
      useEffect(() => {
        const list = listRef.current
        if (!list) return
        const row = list.querySelector('.dss-hit[data-active="true"]')
        if (!row) return
        const top = row.offsetTop
        const bottom = top + row.offsetHeight
        if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 28)
        else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6
      }, [open, expanded, active, hits])

      useEffect(() => () => clearHighlight(), [])

      // ---- render ----------------------------------------------------------
      const style = h('style', { key: 'dss-style', id: STYLE_ID }, CSS)
      const toggleButton = h(
        'button',
        {
          key: 'dss-toggle',
          type: 'button',
          className: 'dss-toggle',
          'data-dss-toggle': '',
          'data-on': open ? 'true' : undefined,
          title: t('open'),
          'aria-label': t('open'),
          'aria-pressed': open ? 'true' : 'false',
          onClick: () => toggleRef.current()
        },
        h(
          'svg',
          {
            width: 15,
            height: 15,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            'aria-hidden': 'true'
          },
          h('circle', { cx: 7, cy: 7, r: 4.2 }),
          h('path', { d: 'M10.2 10.2L14 14' })
        )
      )

      if (!open) {
        return h(React.Fragment, null, style, toggleButton)
      }

      const trimmed = query.trim()
      const countLabel = !trimmed ? '—' : hits.length === 0 ? t('noResults') : active + 1 + '/' + hits.length
      let note = ''
      if (badPattern) note = t('invalidRegex') + ': ' + badPattern
      else if (notice) note = notice
      else if (!trimmed) note = t('hint')
      else if (hits.length > 0) {
        const bits = []
        if (truncated) bits.push(t('truncated', { n: MAX_RESULTS }))
        if (outside > 0) bits.push(t('unrendered', { n: outside }))
        note = bits.join(' · ')
      }

      const rows = []
      let lastTurn = null
      hits.forEach((item, index) => {
        if (item.turn !== lastTurn) {
          lastTurn = item.turn
          rows.push(
            h(
              'li',
              { key: 'turn-' + String(item.turn), className: 'dss-group' },
              item.turn > 0 ? t('turn', { n: item.turn }) : t('beforeTurn')
            )
          )
        }
        rows.push(
          h('li', { key: 'hit-' + item.key + '-' + index }, h(HitRow, { item: item, index: index, active: index === active, onPick: (picked) => goToRef.current(picked) }))
        )
      })

      const list = expanded && hits.length > 0 ? h('ul', { key: 'list', ref: listRef, className: 'dss-list' }, rows) : null

      const tools = h(
        'div',
        { key: 'tools', className: 'dss-tools' },
        h(
          'button',
          {
            type: 'button',
            className: 'dss-opt',
            'data-on': matchCase ? 'true' : 'false',
            title: t('matchCaseTitle'),
            onClick: () => {
              const next = !matchCase
              setMatchCase(next)
              writeStorage(CASE_KEY, next ? '1' : '0')
            }
          },
          t('matchCase')
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dss-opt',
            'data-on': regex ? 'true' : 'false',
            title: t('regexTitle'),
            onClick: () => {
              const next = !regex
              setRegex(next)
              writeStorage(REGEX_KEY, next ? '1' : '0')
            }
          },
          t('regex')
        ),
        ROLE_KEYS.map((role) =>
          h(
            'button',
            {
              key: role,
              type: 'button',
              className: 'dss-opt dss-role',
              'data-role': role,
              'data-on': roles.has(role) ? 'true' : 'false',
              title: roleLabel(role),
              onClick: () => {
                setRoles((previous) => {
                  const next = new Set(previous)
                  if (next.has(role)) next.delete(role)
                  else next.add(role)
                  writeRoles(next)
                  return next
                })
              }
            },
            roleLabel(role)
          )
        ),
        h('span', { className: 'dss-note' }, note)
      )

      const panel = h(
        'div',
        {
          key: 'panel',
          className: 'dss-panel',
          role: 'search',
          'aria-label': t('open'),
          style: { top: topPx + 'px' },
          onKeyDown: (event) => event.stopPropagation()
        },
        h(
          'div',
          { className: 'dss-row' },
          h(
            'svg',
            {
              className: 'dss-mag',
              width: 15,
              height: 15,
              viewBox: '0 0 16 16',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.6,
              strokeLinecap: 'round',
              'aria-hidden': 'true'
            },
            h('circle', { cx: 7, cy: 7, r: 4.2 }),
            h('path', { d: 'M10.2 10.2L14 14' })
          ),
          h('input', {
            ref: inputRef,
            className: 'dss-input',
            type: 'text',
            value: query,
            placeholder: t('placeholder'),
            'aria-label': t('placeholder'),
            spellCheck: false,
            autoComplete: 'off',
            onChange: (event) => {
              setQuery(event.target.value)
              setNotice('')
            },
            onKeyDown: (event) => {
              const key = event.key
              if (key === 'Enter') {
                event.preventDefault()
                stepRef.current(event.shiftKey ? -1 : 1)
              } else if (key === 'ArrowDown') {
                event.preventDefault()
                stepRef.current(1)
              } else if (key === 'ArrowUp') {
                event.preventDefault()
                stepRef.current(-1)
              } else if (key === 'Escape') {
                event.preventDefault()
                closeRef.current()
              }
            }
          }),
          jumpText === null
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dss-count',
                  'data-empty': trimmed && hits.length === 0 ? 'true' : undefined,
                  disabled: hits.length === 0,
                  title: hits.length > 0 ? t('jumpTitle') : undefined,
                  'aria-label': hits.length > 0 ? t('jumpTitle') : undefined,
                  onClick: () => beginJump()
                },
                countLabel
              )
            : h(
                'span',
                { className: 'dss-count', 'data-editing': 'true' },
                h('input', {
                  ref: jumpRef,
                  className: 'dss-jump',
                  type: 'text',
                  inputMode: 'numeric',
                  value: jumpText,
                  'aria-label': t('jumpLabel'),
                  spellCheck: false,
                  autoComplete: 'off',
                  onChange: (event) => {
                    const digits = String(event.target.value || '').replace(/[^0-9]/g, '')
                    setJumpText(digits.slice(0, 6))
                  },
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      event.stopPropagation()
                      endJump(jumpText)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      cancelJump()
                    }
                  },
                  onBlur: () => endJump(jumpText)
                }),
                h('span', { className: 'dss-jump-total' }, '/' + hits.length)
              ),
          iconButton(t('prev'), h('path', { d: 'M4 10L8 6L12 10' }), () => stepRef.current(-1), hits.length === 0),
          iconButton(t('next'), h('path', { d: 'M4 6L8 10L12 6' }), () => stepRef.current(1), hits.length === 0),
          /* 结果列表用「清单」图标：与上/下一个的箭头区分开，展开时按钮高亮表示当前状态。 */
          iconButton(
            expanded ? t('collapse') : t('expand'),
            h('path', { d: 'M4 5.5h8M4 8.5h8M4 11.5h8' }),
            () => setExpanded((value) => !value),
            false,
            { 'data-dss-expand': '', 'data-on': expanded ? 'true' : undefined }
          ),
          iconButton(t('close'), h('path', { d: 'M4 4L12 12M12 4L4 12' }), () => closeRef.current(), false)
        ),
        tools,
        list
      )

      return h(React.Fragment, null, style, toggleButton, panel)
    }

    // -------------------------------------------------------------- plugin --
    function registerLocale(ctx) {
      ctx.inject(['locale'], (scoped) => {
        try {
          scoped.effect(() => scoped.locale.register(NS, { zh: ZH, en: EN }), 'session-search: dictionaries')
          const bound = scoped.locale.bind(NS)
          if (typeof bound === 'function') translate = bound
        } catch {
          /* keep the local table */
        }
      })
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          registerLocale(ctx)
        } catch (error) {
          console.error('[session-search] locale registration failed', error)
        }
        try {
          ctx.slots.inject('conversation.session.header.utilities', () =>
            ctx.slots.register(
              {
                name: 'conversation.session.header.utilities',
                id: 'session-search',
                order: 45,
                label: () => t('open')
              },
              SessionSearch
            )
          )
        } catch (error) {
          console.error('[session-search] header entry registration failed', error)
        }
      }
    }
  }
})
