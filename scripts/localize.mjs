import ts from 'typescript'

// Only literal *display* strings. Never rewrite component props, command data,
// event handlers, identifiers, user values or text used as the value of an option.
const display = new Set(['title', 'aria-label', 'aria-valuetext', 'aria-description', 'placeholder', 'alt'])
const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0' }
const decode = (s) => s.replace(/&(lt|gt|amp|quot|apos|nbsp);/g, (_, key) => entities[key])
function jsxText(s) {
  const lines = s.replace(/\t/g, ' ').split(/\r?\n/)
  return decode(
    lines
      .map((line, index) => {
        if (index) line = line.trimStart()
        if (index < lines.length - 1) line = line.trimEnd()
        return line
      })
      .filter(Boolean)
      .join(' '),
  )
}

export function localize(code, strings = new Set()) {
  const source = ts.createSourceFile('view.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const edits = []
  function replace(node, value, wrap) {
    if (!/[a-z]{2}/i.test(value) || /^(?:https?:|[./]|WIRELUDE\b|npm |node |[a-z]+:\/)/i.test(value.trim()))
      return
    strings.add(value.trim())
    const call = '__wl(' + JSON.stringify(value) + ')'
    edits.push([
      ts.isJsxText(node) ? node.pos : node.getStart(source),
      node.end,
      wrap ? '{' + call + '}' : call,
    ])
  }
  function literal(expr) {
    if (!expr) return
    if (ts.isStringLiteralLike(expr)) replace(expr, expr.text, false)
    if (ts.isParenthesizedExpression(expr)) literal(expr.expression)
    if (ts.isConditionalExpression(expr)) {
      literal(expr.whenTrue)
      literal(expr.whenFalse)
    }
    if (ts.isBinaryExpression(expr)) {
      if (expr.operatorToken.kind === ts.SyntaxKind.PlusToken) literal(expr.left)
      if (
        [
          ts.SyntaxKind.PlusToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(expr.operatorToken.kind)
      )
        literal(expr.right)
    }
  }
  function visit(node) {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(source)
      if (['kbd', 'code', 'pre', 'script', 'style'].includes(tag)) return
      if (
        tag === 'option' &&
        !node.openingElement.attributes.properties.some(
          (a) => ts.isJsxAttribute(a) && a.name.text === 'value',
        )
      )
        return
    }
    if (ts.isJsxAttribute(node)) {
      if (!display.has(node.name.text)) return
      if (node.initializer && ts.isStringLiteral(node.initializer)) {
        replace(node.initializer, decode(node.initializer.text), true)
        return
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['tr', 'translate', 'notify'].includes(node.expression.text) &&
      node.arguments.length &&
      ts.isStringLiteralLike(node.arguments[0])
    )
      strings.add(node.arguments[0].text.trim())
    if (ts.isJsxText(node)) replace(node, jsxText(code.slice(node.pos, node.end)), true)
    if (ts.isJsxExpression(node)) literal(node.expression)
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!edits.length) return code
  for (const [start, end, value] of edits.reverse()) code = code.slice(0, start) + value + code.slice(end)
  return "import { translate as __wl } from './i18n.ts';\n" + code
}
