/**
 * 第 76 批（N-U9）：弹窗的焦点——打开时移进弹窗、Tab / Shift+Tab 在弹窗里循环、关闭时还给打开它的控件；与分层 Esc 共存，嵌套弹窗只由最上面一个处理 Tab。
 * 不引 jsdom：用极小的假元素（只有 focus / contains / querySelectorAll / getClientRects / isConnected）驱动 lib/modal-focus.ts，
 * 再用真实 EventTarget 派发 keydown，模拟 Modal 在 window 上的监听。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FIRST_FIELD_SELECTOR, focusableIn, initialFocusTarget, modalTab, restoreFocusTarget, tabTarget } from "../src/lib/modal-focus.ts";
import { modalEscape } from "../src/lib/escape-keys.ts";

/** 与 components/Modal.tsx 的 isTopModal 同一句（组件文件是 .tsx，用例不直接引；v94-b26 用例按源码锁住它）。 */
const isTopModal = (stack: readonly object[], me: object) => stack[stack.length - 1] === me;

type Kind = "field" | "button" | "box" | "page";
class Doc {
  active: El | null = null;
  readonly body: El;
  constructor() {
    this.body = new El(this, "body", "page");
    this.active = this.body;
  }
}
class El {
  children: El[] = [];
  parent: El | null = null;
  readonly doc: Doc;
  readonly name: string;
  readonly kind: Kind;
  readonly shown: boolean;
  constructor(doc: Doc, name: string, kind: Kind, shown = true) {
    this.doc = doc;
    this.name = name;
    this.kind = kind;
    this.shown = shown;
  }
  add(...kids: El[]): this {
    for (const k of kids) (k.parent = this), this.children.push(k);
    return this;
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    // 焦点所在的元素被移出文档：浏览器把焦点落回 body
    if (this.doc.active && this.contains(this.doc.active)) this.doc.active = this.doc.body;
  }
  get isConnected(): boolean {
    let n: El | null = this;
    while (n) {
      if (n === this.doc.body) return true;
      n = n.parent;
    }
    return false;
  }
  focus(): void {
    this.doc.active = this;
  }
  getClientRects(): { length: number } {
    return { length: this.shown ? 1 : 0 };
  }
  contains(o: unknown): boolean {
    let n = o instanceof El ? o : null;
    while (n) {
      if (n === this) return true;
      n = n.parent;
    }
    return false;
  }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (e: El) => {
      for (const c of e.children) {
        if (sel === FIRST_FIELD_SELECTOR ? c.kind === "field" : c.kind === "field" || c.kind === "button") out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

const key = (k: string, shift = false) => Object.assign(new Event("keydown", { cancelable: true }), { key: k, shiftKey: shift });

/** 模拟一个 Modal：打开（入栈、移焦点）、在 win 上听 keydown（Esc + Tab）、关闭（出栈、移出文档、还焦点）。 */
function openModal(doc: Doc, win: EventTarget, stack: object[], body: El[], opts: { autoFocus?: El } = {}) {
  const me = {};
  const opener = doc.active;
  const box = new El(doc, "dialog", "box");
  const close = new El(doc, "关闭", "button");
  box.add(close, ...body);
  doc.body.add(box);
  stack.push(me);
  opts.autoFocus?.focus();
  initialFocusTarget(box, doc.active)?.focus();
  let open = true;
  const shut = () => {
    if (!open) return;
    open = false;
    stack.splice(stack.lastIndexOf(me), 1);
    win.removeEventListener("keydown", on);
    box.remove();
    restoreFocusTarget(opener, doc.active, doc.body, box)?.focus();
  };
  const on = (e: Event) => {
    const ev = e as Event & { key: string; shiftKey: boolean };
    modalEscape(ev, isTopModal(stack, me), shut);
    modalTab(ev, isTopModal(stack, me), box, doc.active);
  };
  win.addEventListener("keydown", on);
  return { box, close, shut, isOpen: () => open };
}

test("N-U9 焦点移入：打开时焦点进弹窗——有填写项落在第一个填写项；没有就落在弹窗本身；已有 autoFocus 的不动", () => {
  const doc = new Doc();
  const opener = new El(doc, "新建事项", "button");
  doc.body.add(opener);
  opener.focus();
  const win = new EventTarget();
  const stack: object[] = [];

  const name = new El(doc, "事项名称", "field");
  const ok = new El(doc, "创建", "button");
  const m1 = openModal(doc, win, stack, [name, ok]);
  assert.equal(doc.active, name, "第一个填写项（不是标题栏的“关闭”，也不是“创建”）");
  m1.shut();

  opener.focus();
  const del = new El(doc, "确定删除", "button");
  const cancel = new El(doc, "取消", "button");
  const m2 = openModal(doc, win, stack, [del, cancel]);
  assert.equal(doc.active, m2.box, "确认类弹窗没有填写项：焦点在弹窗本身，不落在“确定删除”上");
  m2.shut();

  opener.focus();
  const del2 = new El(doc, "确定删除", "button");
  const cancel2 = new El(doc, "取消", "button");
  openModal(doc, win, stack, [del2, cancel2], { autoFocus: cancel2 });
  assert.equal(doc.active, cancel2, "autoFocus 的“取消”保持不动");

  // 看不见的填写项（收起的折叠区里）不算
  const hidden = new El(doc, "收起的输入框", "field", false);
  const box = new El(doc, "dialog", "box").add(hidden, new El(doc, "好", "button"));
  assert.equal(initialFocusTarget(box, doc.body), box);
});

test("N-U9 Tab 循环：最后一个按 Tab 回到第一个、第一个按 Shift+Tab 到最后一个、中间交给浏览器；弹窗外的焦点被拉回；没有控件时留在弹窗本身", () => {
  assert.equal(tabTarget(["a", "b", "c"], "c", false, "box"), "a");
  assert.equal(tabTarget(["a", "b", "c"], "a", true, "box"), "c");
  assert.equal(tabTarget(["a", "b", "c"], "b", false, "box"), null);
  assert.equal(tabTarget(["a", "b", "c"], "b", true, "box"), null);
  assert.equal(tabTarget(["a", "b", "c"], "box", true, "box"), "c", "焦点在弹窗本身按 Shift+Tab → 最后一个");
  assert.equal(tabTarget(["a", "b", "c"], "outside", false, "box"), "a", "焦点跑到弹窗外按 Tab → 第一个");
  assert.equal(tabTarget([], "outside", false, "box"), "box");

  const doc = new Doc();
  const win = new EventTarget();
  const stack: object[] = [];
  const field = new El(doc, "备注", "field");
  const ghost = new El(doc, "隐藏按钮", "button", false);
  const ok = new El(doc, "保存", "button");
  const m = openModal(doc, win, stack, [field, ghost, ok]);
  assert.deepEqual(focusableIn(m.box).map((e) => (e as El).name), ["关闭", "备注", "保存"], "看不见的控件不进循环");
  ok.focus();
  const t1 = key("Tab");
  win.dispatchEvent(t1);
  assert.equal(doc.active, m.close, "最后一个按 Tab → 回到第一个（关闭）");
  assert.equal(t1.defaultPrevented, true);
  const t2 = key("Tab", true);
  win.dispatchEvent(t2);
  assert.equal(doc.active, ok, "第一个按 Shift+Tab → 最后一个");
  field.focus();
  const t3 = key("Tab");
  win.dispatchEvent(t3);
  assert.equal(t3.defaultPrevented, false, "中间的 Tab 交给浏览器");
  assert.equal(doc.active, field);
  // 别的控件已经用掉这次 Tab（例如补全列表选中一项）：弹窗不再管
  ok.focus();
  const used = key("Tab");
  used.preventDefault();
  assert.equal(modalTab(used as Event & { key: string; shiftKey: boolean }, true, m.box, doc.active), false);
  assert.equal(doc.active, ok);
});

test("N-U9 关闭归还：焦点回到打开它的控件；控件已不在文档里、焦点已被别处接走、打开时焦点本在 body、弹窗还在文档里（开发模式重复挂载）都不还", () => {
  const doc = new Doc();
  const win = new EventTarget();
  const stack: object[] = [];
  const opener = new El(doc, "移出成员", "button");
  doc.body.add(opener);
  opener.focus();
  const m = openModal(doc, win, stack, [new El(doc, "确定移出", "button")]);
  assert.notEqual(doc.active, opener);
  win.dispatchEvent(key("Escape"));
  assert.equal(m.isOpen(), false, "Esc 关掉");
  assert.equal(doc.active, opener, "焦点回到“移出成员”");

  const gone = new El(doc, "已删除的行", "button");
  const box = new El(doc, "dialog", "box");
  assert.equal(restoreFocusTarget(gone, doc.body, doc.body, box), null, "打开它的控件已不在文档里");
  const other = new El(doc, "新页面的输入框", "field");
  doc.body.add(other);
  assert.equal(restoreFocusTarget(opener, other, doc.body, box), null, "关闭后新页面已自动聚焦输入框：不抢");
  assert.equal(restoreFocusTarget(doc.body, doc.body, doc.body, box), null, "打开时焦点本在 body");
  const live = new El(doc, "dialog", "box");
  doc.body.add(live);
  assert.equal(restoreFocusTarget(opener, doc.body, doc.body, live), null, "弹窗还在文档里");
  assert.equal(restoreFocusTarget(opener, doc.body, doc.body, box), opener);
});

test("N-U9 嵌套弹窗：只有最上面的处理 Tab 与 Esc；里层关掉后焦点回到外层里打开它的按钮，之后 Tab 由外层循环", () => {
  const doc = new Doc();
  const win = new EventTarget();
  const stack: object[] = [];
  const pageBtn = new El(doc, "开通同步", "button");
  doc.body.add(pageBtn);
  pageBtn.focus();
  const askBtn = new El(doc, "确认开通…", "button");
  const outerOk = new El(doc, "完成", "button");
  const outer = openModal(doc, win, stack, [askBtn, outerOk]);
  askBtn.focus();
  const innerYes = new El(doc, "确定", "button");
  const innerNo = new El(doc, "取消", "button");
  const inner = openModal(doc, win, stack, [innerYes, innerNo], { autoFocus: innerNo });
  assert.equal(doc.active, innerNo);

  // 里层最后一个按 Tab：回到里层第一个（关闭），外层不动
  win.dispatchEvent(key("Tab"));
  assert.equal(doc.active, inner.close);
  assert.ok(inner.box.contains(doc.active), "焦点留在里层");
  win.dispatchEvent(key("Tab", true));
  assert.equal(doc.active, innerNo, "里层第一个按 Shift+Tab → 里层最后一个");

  // Esc 只关里层；焦点回到外层的“确认开通…”
  win.dispatchEvent(key("Escape"));
  assert.equal(inner.isOpen(), false);
  assert.equal(outer.isOpen(), true, "外层弹窗还开着");
  assert.equal(doc.active, askBtn);

  // 现在由外层循环
  outerOk.focus();
  win.dispatchEvent(key("Tab"));
  assert.equal(doc.active, outer.close);
  win.dispatchEvent(key("Escape"));
  assert.equal(outer.isOpen(), false);
  assert.equal(doc.active, pageBtn, "外层关掉后焦点回到页面上的“开通同步”");
});

test("N-U9 接线：Modal 首次渲染时记下打开它的控件、effect 里移入与归还、同一个 keydown 监听里先 Esc 后 Tab；弹窗容器 tabIndex=-1、role=dialog、aria-modal", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/components/Modal.tsx", import.meta.url)), "utf8");
  assert.match(src, /const \[opener\] = useState<Element \| null>\(\(\) => \(typeof document === "undefined" \? null : document\.activeElement\)\);/);
  assert.match(src, /if \(el\) initialFocusTarget\(el, document\.activeElement\)\?\.focus\(\);/);
  assert.match(src, /restoreFocusTarget\(opener as HTMLElement \| null, document\.activeElement, document\.body, el\)/);
  assert.match(src, /modalEscape\(e, isTopModal\(openStack, me\), onClose\);\s*\/\/[^\n]*\n\s*modalTab\(e, isTopModal\(openStack, me\), box\.current, document\.activeElement\);/);
  assert.match(src, /role="dialog" aria-modal="true" aria-label=\{title\} tabIndex=\{-1\} ref=\{box\}/);
  const css = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");
  assert.match(css, /\.modal:focus \{ outline: none; \}/);
});
