// V55 K 测试 9N：回稿里新出现的姓名（没有词典、令牌表是空的）按上下文与分词认出来；普通法律用语不误认。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MatterTokenizer } from "../src/index.ts";

const mk = () => new MatterTokenizer({ matterKey: Buffer.alloc(32, 7) });
const hidden = (text: string, name: string) => {
  const r = mk().tokenize(text);
  assert.ok(!r.text.includes(name), `${name} 以明文留在：${r.text}`);
};

describe("V55 上下文加分词的姓名识别", () => {
  it("身份词、亲属词之后", () => {
    for (const [t, n] of [["现场另有监理人员周景行在场见证。", "周景行"], ["送货司机为孙长庚。", "孙长庚"], ["其父翟守仁已去世。", "翟守仁"], ["房东蒋伯言要求搬离。", "蒋伯言"], ["押车的是邬思远。", "邬思远"]] as const) hidden(t, n);
  });
  it("介词加人际动作", () => {
    for (const [t, n] of [["双方代表与谢知非协商后改期。", "谢知非"], ["原告曾向叶南乔催款。", "叶南乔"], ["把货交给阎书白。", "阎书白"], ["股权由龚令仪代持。", "龚令仪"]] as const) hidden(t, n);
  });
  it("只有人才有的东西与才做的事", () => {
    for (const [t, n] of [["单据上有骆惟清的签字。", "骆惟清"], ["微信聊天中唐棣华承认收货。", "唐棣华"], ["登记在汤知秋名下。", "汤知秋"], ["裴向晚女士代为签收。", "裴向晚"]] as const) hidden(t, n);
  });
  it("并列与复姓", () => {
    hidden("收货人为赵闻溪、沈听澜两人。", "沈听澜");
    hidden("汪东升和毕若飞都在场。", "汪东升");
    hidden("现场另有监理人员尉迟景行在场见证。", "尉迟景行");
    hidden("货款由澹台若水代收，账号 6217000010022334455。", "澹台若水");
  });
  it("姓名后直接是身份证号的，直接换代号而不是只计数", () => hidden("本人徐静姝，身份证号 110101199003070011。", "徐静姝"));
  it("普通用语不认", () => {
    for (const t of [
      "任何一方不得向第三方披露。", "乙方应于到货后签收。", "由财务负责人确认。", "向双方送达。", "原告向被告支付货款。", "律师出具法律意见书。", "师全程参与复核。",
      "原票据的签章不符。", "中华人民共和国境外的仲裁。", "受益人利益受损的。", "金补足部分由担保人承担。", "会计师出具审计报告。", "高标准的签字要求。", "合同于2024年3月签订。",
    ]) {
      const r = mk().tokenize(t);
      assert.equal(r.counts.person ?? 0, 0, `误认：${r.text}`);
    }
  });
  it("还原逐字一致", () => {
    const t = "现场另有监理人员周景行在场见证，落款处有穆云舒签名。";
    const k = mk();
    const r = k.tokenize(t);
    let back = r.text;
    for (const e of r.entries) back = back.split(e.token).join(e.value);
    assert.equal(back, t);
  });
});
