/** 控制台渲染用例的极简 DOM 垫片（取自 console-render.test.ts，V55 起新用例共用）。挂在 globalThis 上：每个用例文件单独一个进程。 */
// ─── 极简 DOM 垫片：够 ui.js 的 h / clear / dataTable / segmented / rowMenu 用即可 ───
class FakeNode {
  parentNode: any = null;
  childNodes: any[] = [];
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  // 第 76 批：用户列表写 count.textContent（与浏览器一样：整段换成一个文字节点）
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [Object.assign(new FakeText(String(v)), { parentNode: this })];
  }
}
class FakeText extends FakeNode {
  data: string;
  constructor(data: string) {
    super();
    this.data = data;
  }
  override get textContent(): string {
    return this.data;
  }
}
const matchOne = (el: any, sel: string): boolean => {
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(sel.trim());
  if (!m) return false;
  if (m[1] && el.tagName !== m[1].toLowerCase()) return false;
  for (const part of (m[2] ?? "").match(/[.#][\w-]+/g) ?? []) {
    if (part[0] === "." && !el.classList.contains(part.slice(1))) return false;
    if (part[0] === "#" && el.getAttribute("id") !== part.slice(1)) return false;
  }
  for (const a of (m[3] ?? "").match(/\[[^\]]+\]/g) ?? []) {
    const [k, v] = a.slice(1, -1).split("=");
    if (!el.hasAttribute(k)) return false;
    if (v !== undefined && el.getAttribute(k) !== v.replace(/^["']|["']$/g, "")) return false;
  }
  return true;
};
export class FakeEl extends FakeNode {
  tagName: string;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = { cssText: "" };
  listeners: Record<string, ((ev: unknown) => void)[]> = {};
  [k: string]: any;
  constructor(tag: string) {
    super();
    this.tagName = tag.toLowerCase();
  }
  get classList() {
    const get = () => new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    const set = (s: Set<string>) => this.attrs.set("class", [...s].join(" "));
    return {
      add: (...c: string[]) => set(new Set([...get(), ...c])),
      remove: (...c: string[]) => set(new Set([...get()].filter((x) => !c.includes(x)))),
      toggle: (c: string, on?: boolean) => {
        const s = get();
        const want = on ?? !s.has(c);
        if (want) s.add(c);
        else s.delete(c);
        set(s);
        return want;
      },
      contains: (c: string) => get().has(c),
    };
  }
  get children() {
    return this.childNodes.filter((c) => c instanceof FakeEl);
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get firstElementChild(): any {
    return this.children[0] ?? null;
  }
  get isConnected() {
    return true;
  }
  get innerText() {
    return this.textContent;
  }
  get offsetWidth() {
    return 0;
  }
  append(...nodes: any[]) {
    for (const n of nodes) {
      const x = n instanceof FakeNode ? n : new FakeText(String(n));
      if (x.parentNode) x.parentNode.childNodes = x.parentNode.childNodes.filter((c: unknown) => c !== x);
      x.parentNode = this;
      this.childNodes.push(x);
    }
  }
  appendChild(n: any) {
    this.append(n);
    return n;
  }
  prepend(...nodes: any[]) {
    const old = this.childNodes;
    this.childNodes = [];
    this.append(...nodes);
    this.childNodes.push(...old);
  }
  insertBefore(n: any, ref: any) {
    this.append(n);
    if (ref) {
      this.childNodes.pop();
      this.childNodes.splice(Math.max(0, this.childNodes.indexOf(ref)), 0, n);
    }
    return n;
  }
  replaceChildren(...nodes: any[]) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  replaceWith(...nodes: any[]) {
    const p = this.parentNode;
    if (!p) return;
    const i = p.childNodes.indexOf(this);
    p.childNodes.splice(i, 1);
    const tmp = new FakeEl("x");
    tmp.append(...nodes);
    p.childNodes.splice(i, 0, ...tmp.childNodes.map((c: any) => ((c.parentNode = p), c)));
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((c: unknown) => c !== this);
    this.parentNode = null;
  }
  setAttribute(k: string, v: unknown) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  toggleAttribute(k: string, on?: boolean) {
    if (on ?? !this.attrs.has(k)) this.attrs.set(k, "");
    else this.attrs.delete(k);
  }
  addEventListener(t: string, f: (ev: unknown) => void) {
    (this.listeners[t] ??= []).push(f);
  }
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
  querySelectorAll(sel: string): any[] {
    const out: any[] = [];
    const walk = (n: any) => {
      for (const c of n.children) {
        if (sel.split(",").some((s) => matchOne(c, s))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  closest(sel: string) {
    let n: any = this;
    while (n instanceof FakeEl) {
      if (matchOne(n, sel)) return n;
      n = n.parentNode;
    }
    return null;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  focus() {}
  blur() {}
  scrollIntoView() {}
  showModal() {
    this.open = true;
  }
  /** 与浏览器一样：close 事件晚一个任务才派发（接连弹两个框的缺陷就出在这里） */
  close() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => (this as any).onclose?.(), 0);
  }
}
const body = new FakeEl("body");
for (const id of ["modal", "drawer", "toasts", "reauth"]) {
  const d = new FakeEl(id === "toasts" ? "div" : "dialog");
  d.setAttribute("id", id);
  body.append(d);
}
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
};
const g = globalThis as any;
g.window = g;
g.addEventListener ??= () => {};
g.removeEventListener ??= () => {};
Object.assign(g, {
  Node: FakeNode,
  HTMLElement: FakeEl,
  HTMLInputElement: class {},
  HTMLTextAreaElement: class {},
  HTMLSelectElement: class {},
  document: {
    createElement: (t: string) => new FakeEl(t),
    createElementNS: (_ns: string, t: string) => new FakeEl(t),
    createTextNode: (s: string) => new FakeText(s),
    createDocumentFragment: () => new FakeEl("#fragment"),
    body,
    documentElement: new FakeEl("html"),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener() {},
    activeElement: null,
  },
  location: { hash: "#/firm/devices", href: "http://console.test/#/firm/devices", origin: "http://console.test" },
  history: { replaceState() {} },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  sessionStorage: store(),
  localStorage: store(),
});

