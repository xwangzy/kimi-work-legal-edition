const P = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/kimi-legal-b72/platform";
const m = await import(`${P}/packages/tokenizer/src/index.ts`);
const { MatterTokenizer } = m;
const tz = new MatterTokenizer({ matterKey: Buffer.alloc(32, 7) });
const samples = ["司机刘晓峰驾车撞上护栏", "会计王芳确认了付款", "工作人员陈述了经过", "业务员孙浩然称其未收到货款", "经理：赵四海签字", "保安张伟、李娜在场", "被告公司法务部马丽丽出具说明", "证人周杰伦作证", "上海云启科技有限公司（以下简称“云启”）与刘建国签约"];
for (const s of samples) {
  let out;
  try { out = (tz.tokenize ? tz.tokenize(s) : tz.redact(s)); } catch (e) { out = String(e.message); }
  console.log(JSON.stringify(s), "→", JSON.stringify(typeof out === "string" ? out : out?.text ?? out));
}
