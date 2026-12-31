/**
 * Pre-flight smoke test for dsh-session-search/client.js.
 * Loads the real bundle with a stub React + stub DOM + fake chat store, then
 * drives: open → type → search → render list → click a hit → jump.
 * Not shipped with the plugin.
 */
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('./client.js', import.meta.url), 'utf8')

// ---------------------------------------------------------------- stub React
let hookIndex = 0
const stateSlots = []
const refSlots = []
const effectSlots = []

const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.length === 1 ? children[0] : children }
  },
  useState(init) {
    const index = hookIndex++
    if (!(index in stateSlots)) stateSlots[index] = typeof init === 'function' ? init() : init
    return [stateSlots[index], (value) => { stateSlots[index] = typeof value === 'function' ? value(stateSlots[index]) : value }]
  },
  useRef(init) {
    const index = hookIndex++
    if (!(index in refSlots)) refSlots[index] = { current: init }
    return refSlots[index]
  },
  useEffect(effect, deps) {
    const index = hookIndex++
    const previous = effectSlots[index]
    const changed =
      previous === undefined ||
      !deps ||
      previous.deps === undefined ||
      deps.length !== previous.deps.length ||
      deps.some((value, position) => !Object.is(value, previous.deps[position]))
    if (!changed) return
    if (previous && typeof previous.cleanup === 'function') {
      try { previous.cleanup() } catch { /* ignore */ }
    }
    const cleanup = effect()
    effectSlots[index] = { deps: deps ? deps.slice() : undefined, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
  },
  useCallback(fn) {
    hookIndex += 1
    return fn
  }
}

// --------------------------------------------------------------- fake store
const stores = new Map([
  ['n1', { key: 'n1', kind: 'user', turn: 1, content: 'hello deepseek, find this dsh-plugin mention' }],
  ['n2', { key: 'n2', kind: 'assistant-step', turn: 1, content: [{ kind: 'text', text: 'Sure — the dsh-session-search plugin lives here.' }] }],
  ['n3', { key: 'n3', kind: 'tool-call', turn: 2, toolCallId: 't1', args: { query: 'session' } }]
])
const chatState = { order: ['n1', 'n2', 'n3'], nodes: stores }

// ------------------------------------------------------------------- fake DOM
const rect = (top, height) => ({ top, bottom: top + height, left: 10, right: 400, width: 390, height })

function fakeTextNode(text, parent) {
  return { nodeType: 3, nodeValue: text, parentElement: parent }
}

let scrollerRef = null
function fakeElement({ key, turn, text, top = 300, height = 40, part } = {}) {
  const element = {
    tagName: 'DIV',
    nodeType: 1,
    textContent: text || '',
    scrollTop: 0,
    scrollHeight: 3000,
    clientHeight: 600,
    offsetWidth: 400,
    offsetTop: 0,
    parentElement: null,
    scrolled: false,
    scrollIntoView() {
      element.scrolled = true
      if (!scrollerRef) return
      const rect = element.getBoundingClientRect()
      const box = scrollerRef.getBoundingClientRect()
      scrollerRef.scrollTop = scrollerRef.scrollTop + (rect.top + rect.height / 2) - (box.top + scrollerRef.clientHeight / 2)
    },
    classList: {
      _set: new Set(),
      add(name) { this._set.add(name) },
      remove(name) { this._set.delete(name) },
      contains(name) { return this._set.has(name) }
    },
    getBoundingClientRect() { return rect(top, height) },
    getAttribute(name) {
      if (name === 'data-chat-node-key') return key === undefined ? null : key
      if (name === 'data-chat-turn') return turn === undefined ? null : String(turn)
      if (name === 'data-chat-group-part') return part === undefined ? null : part
      return null
    },
    closest() { return null },
    querySelectorAll() { return [] },    contains() { return true }
  }
  return element
}

const rows = ['n1', 'n2', 'n3'].map((key, index) =>
  fakeElement({ key, text: String(stores.get(key).content && typeof stores.get(key).content === 'string' ? stores.get(key).content : JSON.stringify(stores.get(key).content)), top: 220 + index * 80 })
)
const turnRow = fakeElement({ turn: 1, text: 'turn 1', top: 200, height: 400 })
const scroller = fakeElement({ text: '', top: 0, height: 700 })
scrollerRef = scroller
const flow = fakeElement({ text: '', top: 120, height: 600 })
flow.parentElement = scroller
scroller.parentElement = null
for (const row of rows) row.parentElement = flow
flow.querySelectorAll = (selector) => (selector === '[data-chat-node-key]' ? rows : [])
scroller.querySelectorAll = flow.querySelectorAll

const document = {
  body: {},
  documentElement: {},
  querySelector(selector) {
    if (selector === '[data-chat-flow]') return flow
    const rowMatch = /^\[data-chat-node-key="(.*)"\]$/.exec(selector)
    if (rowMatch) return rows.find((row) => row.getAttribute('data-chat-node-key') === rowMatch[1].replace(/\\(.)/g, '$1')) || null
    const turnMatch = /^\[data-chat-turn="(.*)"\]$/.exec(selector)
    if (turnMatch) return turnRow
    return null
  },
  querySelectorAll(selector) {
    if (selector === '[data-chat-node-key]') return rows
    const rowMatch = /^\[data-chat-node-key="(.*)"\]$/.exec(selector)
    if (rowMatch) {
      const key = rowMatch[1].replace(/\\(.)/g, '$1')
      return rows.filter((row) => row.getAttribute('data-chat-node-key') === key)
    }
    return []
  },
  createTreeWalker(element, _what, filter) {
    const nodes = [fakeTextNode(element.textContent, element)]
    let cursor = -1
    return {
      nextNode() {
        while (cursor + 1 < nodes.length) {
          cursor += 1
          const node = nodes[cursor]
          if (!filter || filter.acceptNode(node) === 1) return node
        }
        return null
      }
    }
  },
  createRange() {
    return {
      node: null,
      start: 0,
      end: 0,
      setStart(node, offset) { this.node = node; this.start = offset },
      setEnd(_node, offset) { this.end = offset },
      getBoundingClientRect() { return rect(300, 18) },
      get commonAncestorContainer() { return this.node && this.node.parentElement }
    }
  },
  head: { appendChild() {} },
  createElement: () => fakeElement({})
}

// ---------------------------------------------------------------- fake window
const highlights = new Map()
const highKeys = new Map()
const storage = new Map()
const localStorageStub = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(key, String(value))
  },
  removeItem: (key) => {
    storage.delete(key)
  }
}
const window = {
  navigator: { language: 'zh-CN' },
  localStorage: localStorageStub,
  CSS: { highlights },
  Highlight: class {
    constructor(...ranges) { this.ranges = ranges }
  },
  addEventListener() {},
  removeEventListener() {},
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  requestAnimationFrame: (fn) => setTimeout(fn, 0)
}

const context = {
  window,
  document,
  navigator: window.navigator,
  localStorage: localStorageStub,
  console,
  setTimeout,
  clearTimeout,
  requestAnimationFrame: window.requestAnimationFrame,
  MutationObserver: class { observe() {} disconnect() {} },
  NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  getComputedStyle: () => ({ overflowY: 'auto' })
}
context.globalThis = context

// ------------------------------------------------------------------- load it
let factory = null
window.__ModuleLoader__ = { load: (mod) => { factory = mod.factory } }
vm.createContext(context)
vm.runInContext(source, context, { filename: 'client.js' })
if (!factory) throw new Error('loader did not receive the module')

const module = factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})

const errors = []
process.on('uncaughtException', (error) => errors.push(error))
process.on('unhandledRejection', (error) => errors.push(error))

// ------------------------------------------------------------------- plugin
const registry = []
const ctx = {
  slots: {
    inject: (key, callback) => callback(),
    register: (options, component) => {
      registry.push({ options, component })
      return () => {}
    }
  },
  inject: (deps, callback) => callback({ effect: (fn) => fn(), locale: { register: () => () => {}, bind: () => (key) => key } })
}
module.apply(ctx)
const Component = registry[0].component
if (!Component) throw new Error('no slot registration')

// -------------------------------------------------------------- hook-driven
const props = { useChat: (selector) => selector(chatState), sessionId: 's1' }

function draw() {
  hookIndex = 0
  return Component(props)
}

function walk(node, out) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out)
    return out
  }
  if (node.type && node.props) {
    if (typeof node.type === 'function') return walk(node.type(node.props), out)
    out.push(node)
  }
  const children = node.children
  if (Array.isArray(children)) children.forEach((child) => walk(child, out))
  else walk(children, out)
  return out
}

const first = walk(draw(), [])
const toggle = first.find((node) => node.props.className === 'dss-toggle')
if (!toggle) throw new Error('no toggle button rendered')
toggle.props.onClick()

const openNodes = walk(draw(), [])
const input = openNodes.find((node) => node.props.className === 'dss-input')
if (!input) throw new Error('no input rendered after open')
if (!openNodes.some((node) => node.props.className === 'dss-panel')) throw new Error('no panel rendered')
if (openNodes.some((node) => node.props.className === 'dss-list')) throw new Error('results must start collapsed')
const expand = openNodes.find((node) => node.props['data-dss-expand'] !== undefined)
if (!expand) throw new Error('no expand control rendered')
expand.props.onClick()

// fresh install enables the conversation itself: you / assistant / other
const chipStates = {}
for (const node of walk(draw(), [])) {
  if (String(node.props.className || '').includes('dss-role')) chipStates[node.props['data-role']] = node.props['data-on']
}
console.log('default source chips:', JSON.stringify(chipStates))
if (chipStates.user !== 'true' || chipStates.assistant !== 'true' || chipStates.other !== 'true') {
  throw new Error('default sources must be user, assistant and other')
}
for (const role of ['reasoning', 'toolCall', 'toolResult', 'system']) {
  if (chipStates[role] !== 'false') throw new Error('source ' + role + ' must start off')
}

input.props.onChange({ target: { value: 'dsh' } })
draw()
await new Promise((resolve) => setTimeout(resolve, 500))

const withResults = walk(draw(), [])
const hitRows = withResults.filter((node) => node.props.className === 'dss-hit')
const groups = withResults.filter((node) => node.props.className === 'dss-group')
const counter = withResults.find((node) => node.props.className === 'dss-count')

if (String(counter.children) !== '2/2' || !rows[1].scrolled) {
  throw new Error('a fresh search should land on the last hit before any click')
}
// Stepping forward from the last hit wraps to the first, and back again.
input.props.onKeyDown({ key: 'Enter', preventDefault() {} })
if (String(walk(draw(), []).find((node) => node.props.className === 'dss-count').children) !== '1/2') {
  throw new Error('Enter should wrap from the last hit to the first')
}
// Click the second hit to return to it.
const scrollerBefore = scroller.scrollTop
hitRows[1].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 400))

const afterJump = walk(draw(), [])
const counterAfter = afterJump.find((node) => node.props.className === 'dss-count')

console.log('registered:', registry.map((entry) => entry.options.name + '#' + entry.options.id + '@' + entry.options.order))
console.log('hit rows:', hitRows.length, '| groups:', groups.length, '| counter:', counter && (counter.children ?? counter.props.children))
console.log('counter after jump:', counterAfter && (counterAfter.children ?? counterAfter.props.children))
console.log('scroller scrollTop:', scrollerBefore, '->', Math.round(scroller.scrollTop))
console.log('highlight names:', [...highlights.keys()])
console.log('ranges in current highlight:', highlights.get('dsh-session-search-current')?.ranges.length)
console.log('internal errors captured:', errors.map((error) => String(error && error.message ? error.message : error)))

if (errors.length) process.exit(1)
if (hitRows.length !== 2) process.exit(1)
if (groups.length !== 1) process.exit(1)
if (String(counterAfter.children) !== '2/2') process.exit(1)
if (Math.round(scroller.scrollTop) === 0) process.exit(1)
if (!highlights.has('dsh-session-search-current')) process.exit(1)

// ---- typing a result number jumps straight there ---------------------------
const countButton = walk(draw(), []).find(
  (node) => node.props.className === 'dss-count' && typeof node.props.onClick === 'function'
)
if (!countButton) throw new Error('the counter is not editable')
countButton.props.onClick()
draw()
const jumpInput = walk(draw(), []).find((node) => node.props.className === 'dss-jump')
if (!jumpInput) throw new Error('no jump input after clicking the counter')
jumpInput.props.onChange({ target: { value: '1' } })
draw()
const jumpInput2 = walk(draw(), []).find((node) => node.props.className === 'dss-jump')
jumpInput2.props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
draw()
await new Promise((resolve) => setTimeout(resolve, 300))
const jumped = walk(draw(), []).find((node) => node.props.className === 'dss-count')
console.log('counter after typing 1:', jumped && (jumped.children ?? jumped.props.children))
if (String(jumped && (jumped.children ?? jumped.props.children)) !== '1/2') {
  console.error('typing a result number did not jump')
  process.exit(1)
}

// A passive rescan preserves a manual selection; changing the query, even
// with the same match offsets, starts a new search at the end.
async function expectCount(expected) {
  draw()
  await new Promise((resolve) => setTimeout(resolve, 300))
  const count = walk(draw(), []).find((node) => node.props.className === 'dss-count')
  if (String(count.children) !== expected) throw new Error(`expected ${expected}, got ${count.children}`)
}
rows[0].scrolled = rows[1].scrolled = false
chatState.order = [...chatState.order]
await expectCount('1/2')
if (rows[0].scrolled || rows[1].scrolled) throw new Error('a passive rescan must not scroll')
input.props.onChange({ target: { value: 'dsh-' } })
await expectCount('2/2')
if (!rows[1].scrolled) throw new Error('refining a query did not reveal the last hit')
input.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
await expectCount('1/2')
toggle.props.onClick()
draw()
toggle.props.onClick()
await expectCount('2/2')

// ---- scenario 2: one node split into reasoning/response rows + a repeated word
stores.set('n4', {
  key: 'n4',
  kind: 'assistant-step',
  turn: 2,
  content: [
    { kind: 'reasoning', text: 'alpha alpha' },
    { kind: 'text', text: 'alpha alpha alpha' }
  ]
})
chatState.order = ['n1', 'n2', 'n3', 'n4']
const reasoningRow = fakeElement({ key: 'n4', turn: 2, text: 'alpha alpha', part: 'reasoning', top: 900, height: 60 })
const responseRow = fakeElement({ key: 'n4', turn: 2, text: 'alpha alpha alpha', part: 'response', top: 900, height: 200 })
rows.push(reasoningRow, responseRow)

const alphaInput = walk(draw(), []).find((node) => node.props.className === 'dss-input')
// reasoning starts off by default; this scenario needs both parts enabled
findRoleChip(walk(draw(), []), 'reasoning').props.onClick()
draw()
alphaInput.props.onChange({ target: { value: 'alpha' } })
draw()
await new Promise((resolve) => setTimeout(resolve, 500))
const alphaTree = walk(draw(), [])
const alphaHits = alphaTree.filter((node) => node.props.className === 'dss-hit')
const alphaCounter = alphaTree.find((node) => node.props.className === 'dss-count')
console.log('alpha hits:', alphaHits.length, '| counter:', alphaCounter && (alphaCounter.children ?? alphaCounter.props.children))
if (alphaHits.length !== 5) {
  console.error('expected 5 alpha occurrences (2 reasoning + 3 response)')
  process.exit(1)
}
const defaultRange = highlights.get('dsh-session-search-current')?.ranges[0]
if (String(alphaCounter.children) !== '5/5' || !responseRow.scrolled || defaultRange?.start !== 12) {
  throw new Error('expected 5/5 with the third occurrence in the response highlighted and revealed')
}
responseRow.scrolled = false

// the 1st occurrence lives in the reasoning part → its own row, offset 0
alphaHits[0].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 500))
const firstAlpha = highlights.get('dsh-session-search-current')
const firstRange = firstAlpha && firstAlpha.ranges[0]
console.log('reasoning pick:', reasoningRow.scrolled ? 'reasoning' : responseRow.scrolled ? 'response' : 'none', '| range:', firstRange && firstRange.start + '-' + firstRange.end)
if (!reasoningRow.scrolled || !firstRange || firstRange.start !== 0) {
  console.error('the reasoning part row was not chosen for the first occurrence')
  process.exit(1)
}
reasoningRow.scrolled = false

// the 5th occurrence is the 3rd one inside the response row → offset 12
alphaHits[4].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 500))
const current = highlights.get('dsh-session-search-current')
const range = current && current.ranges[0]
console.log(
  'picked row:',
  responseRow.scrolled ? 'response' : reasoningRow.scrolled ? 'reasoning' : 'none',
  '| current range:',
  range ? range.start + '-' + range.end : 'none'
)
if (!responseRow.scrolled) {
  console.error('the response part row was not chosen')
  process.exit(1)
}
if (!range || range.start !== 12 || range.end !== 17) {
  console.error('expected the third alpha at offset 12..17, got', range && range.start + '-' + range.end)
  process.exit(1)
}

// ---- role filter: turning reasoning off must drop the 2 reasoning hits -------
function findRoleChip(tree, role) {
  return tree.find((node) => node.props['data-role'] === role && String(node.props.className || '').includes('dss-role'))
}
findRoleChip(walk(draw(), []), 'reasoning').props.onClick()
draw()
await new Promise((resolve) => setTimeout(resolve, 500))
const withoutReasoning = walk(draw(), []).filter((node) => node.props.className === 'dss-hit')
console.log('hits without reasoning:', withoutReasoning.length)
if (withoutReasoning.length !== 3) {
  console.error('reasoning filter did not remove its hits')
  process.exit(1)
}
findRoleChip(walk(draw(), []), 'reasoning').props.onClick()
draw()
await new Promise((resolve) => setTimeout(resolve, 500))

// ---- every source switched off must yield no results ------------------------
const ALL_ROLES = ['user', 'assistant', 'reasoning', 'toolCall', 'toolResult', 'system', 'other']
function setAllRoles(on) {
  for (const role of ALL_ROLES) {
    const chip = findRoleChip(walk(draw(), []), role)
    if (!chip) continue
    if ((chip.props['data-on'] === 'true') !== on) {
      chip.props.onClick()
      draw()
    }
  }
}
setAllRoles(false)
draw()
await new Promise((resolve) => setTimeout(resolve, 500))
const noneSelected = walk(draw(), []).filter((node) => node.props.className === 'dss-hit')
console.log('hits with every source off:', noneSelected.length)
if (noneSelected.length !== 0) {
  console.error('results survived after switching every source off')
  process.exit(1)
}
setAllRoles(true)
draw()
await new Promise((resolve) => setTimeout(resolve, 500))

// ---- scenario 3: the rendered row holds an extra copy the store does not have,
// which shifts every ordinal by one. Anchors must still find the right occurrence.
stores.set('n5', { key: 'n5', kind: 'assistant-step', turn: 3, content: [{ kind: 'text', text: 'alpha one; alpha two; alpha three' }] })
chatState.order = ['n1', 'n2', 'n3', 'n4', 'n5']
const extraRow = fakeElement({ key: 'n5', turn: 3, text: 'alpha extra; alpha one; alpha two; alpha three', top: 1100, height: 120 })
rows.push(extraRow)

const extraInput = walk(draw(), []).find((node) => node.props.className === 'dss-input')
extraInput.props.onChange({ target: { value: 'alpha' } })
draw()
await new Promise((resolve) => setTimeout(resolve, 500))
const extraTree = walk(draw(), [])
const extraHits = extraTree.filter((node) => node.props.className === 'dss-hit')
console.log('scenario3 hits:', extraHits.length)
if (extraHits.length !== 9) {
  console.error('expected 5 (n4) + 4 rendered (n5) occurrences')
  process.exit(1)
}
// n5 renders 4 copies; its third one ("alpha two") sits at offset 24
extraHits[7].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 500))
const extraCurrent = highlights.get('dsh-session-search-current')
const extraRange = extraCurrent && extraCurrent.ranges[0]
console.log('scenario3 range:', extraRange ? extraRange.start + '-' + extraRange.end : 'none')
if (!extraRange || extraRange.start !== 24) {
  console.error('anchor lookup should land on offset 24 (alpha two), got', extraRange && extraRange.start)
  process.exit(1)
}

// ---- the source selection survives a remount (page refresh) -----------------
stateSlots.length = 0
refSlots.length = 0
effectSlots.length = 0
const freshToggle = walk(draw(), []).find((node) => node.props.className === 'dss-toggle')
freshToggle.props.onClick()
let freshTree = walk(draw(), [])
const freshExpand = freshTree.find((node) => node.props['data-dss-expand'] !== undefined)
if (freshExpand) {
  freshExpand.props.onClick()
  freshTree = walk(draw(), [])
}
const freshChips = {}
for (const node of freshTree) {
  if (String(node.props.className || '').includes('dss-role')) freshChips[node.props['data-role']] = node.props['data-on']
}
console.log('stored roles:', storage.get('dsh-session-search:roles-v2'), '| chips after remount:', JSON.stringify(freshChips))
if (freshChips.user !== 'true' || freshChips.reasoning !== 'true') {
  console.error('the saved source selection was not restored after a remount')
  process.exit(1)
}

console.log('SMOKE PASS')
