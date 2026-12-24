import { XMLParser, XMLValidator } from 'fast-xml-parser';

export type XmlElement = {
  name: string;
  namespace: string;
  children: XmlElement[];
  text: string;
};

type ParsedNode = Record<string, unknown>;

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  trimValues: false,
  cdataPropName: '#cdata',
  processEntities: false,
  maxNestedTags: 32,
});

const invalidChars = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

export function invalidXml(): never {
  throw new Error('INVALID_XML');
}

function decodeText(value: string): string {
  return value.replace(/&(?:([a-z]+|#[0-9]+|#x[0-9a-fA-F]+);)?/g, (_match, entity?: string) => {
    const named = entity && entities.get(entity);
    if (named) return named;
    if (!entity?.startsWith('#')) return invalidXml();
    const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (code > 0x10ffff) return invalidXml();
    const character = String.fromCodePoint(code);
    return invalidChars.test(character) ? invalidXml() : character;
  });
}

function element(node: ParsedNode, inherited: ReadonlyMap<string, string>): XmlElement {
  const qualified = Object.keys(node).find(key => key !== ':@');
  if (!qualified || qualified.startsWith('?') || !Array.isArray(node[qualified])) return invalidXml();
  const scope = new Map(inherited);
  for (const [attribute, value] of Object.entries(node[':@'] ?? {})) {
    if (attribute === 'xmlns' || attribute.startsWith('xmlns:')) {
      scope.set(attribute === 'xmlns' ? '' : attribute.slice(6), decodeText(String(value)));
    }
  }
  const [first, second, extra] = qualified.split(':');
  const namespace = scope.get(second ? first : '') ?? '';
  if (extra !== undefined || (second !== undefined && (!second || !namespace))) return invalidXml();

  const children: XmlElement[] = [];
  let text = '';
  for (const child of node[qualified] as ParsedNode[]) {
    if ('#text' in child) text += decodeText(String(child['#text']));
    else if ('#cdata' in child) text += (child['#cdata'] as ParsedNode[]).map(part => part['#text']).join('');
    else children.push(element(child, scope));
  }
  return { name: second ?? first, namespace, children, text: text.trim() };
}

export function parseXml(xml: string): XmlElement {
  // Never hand a DTD to the parser. The only permitted processing instruction
  // is the initial XML declaration, which is removed before parsing.
  const body = xml.replace(/^\uFEFF?<\?xml\s+version\s*=\s*(?:"1\.0"|'1\.0')(?:\s+encoding\s*=\s*(?:"UTF-8"|'UTF-8'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>/i, '');
  if (invalidChars.test(body) || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) return invalidXml();
  if (XMLValidator.validate(body) !== true) return invalidXml();
  const nodes = parser.parse(body) as ParsedNode[];
  if (nodes.length !== 1) return invalidXml();
  return element(nodes[0], new Map());
}

export function childrenNamed(parent: XmlElement, name: string, namespace = parent.namespace): XmlElement[] {
  return parent.children.filter(child => child.name === name && child.namespace === namespace);
}

export function childNamed(parent: XmlElement, name: string, namespace = parent.namespace): XmlElement | undefined {
  const matches = childrenNamed(parent, name, namespace);
  if (matches.length > 1) return invalidXml();
  return matches[0];
}

export function field(parent: XmlElement, name: string): string | null {
  const child = childNamed(parent, name);
  if (child?.children.length) return invalidXml();
  return child?.text || null;
}
