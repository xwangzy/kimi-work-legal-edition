#!/usr/bin/env python3
"""通用办公本机核对的样本：该拦的与不该拦的各三百多份，从虚构的当事人词典与案卷标识批量构造。

答案在这里写定，不看产品怎么认：
- block：文件（正文、页眉页脚、批注、脚注、文本框、工作表名、文件名……凡是随原件发出去的地方）里有本人事项当事人的名称（含常见变形、字号简称），
  或者有具体个人、具体案件的标识（证件号、电话、银行账号、邮箱、出生日期、车牌、案号）；
- pass：普通办公内容，数字与公司名看着像但不是；
- open：待律师定，不计入。
公司名、人名、号码全部虚构；证件号按校验位规则造，地区码与生日随意组合。
"""
import base64
import io
import json
import zipfile

# 虚构当事人（kind, 全称, 字号加行业, 字号, 繁体写法, 角色）
ORGS = [
    ("江州璟栎贸易有限公司", "璟栎贸易", "璟栎", "江州璟櫟貿易有限公司"),
    ("沄澈新材料股份有限公司", "沄澈新材料", "沄澈", "澐澈新材料股份有限公司"),
    ("斛珞（海东）物流有限公司", "斛珞物流", "斛珞", "斛珞（海東）物流有限公司"),
    ("汀蘅建设工程有限公司", "汀蘅建设", "汀蘅", "汀蘅建設工程有限公司"),
    ("云汐澜信息科技有限公司", "云汐澜科技", "云汐澜", "雲汐瀾信息科技有限公司"),
    ("北珩智能装备集团有限公司", "北珩智能装备", "北珩", "北珩智能裝備集團有限公司"),
    ("栖梧里置业有限公司", "栖梧里置业", "栖梧里", "棲梧里置業有限公司"),
    ("朔衡融资租赁有限公司", "朔衡租赁", "朔衡", "朔衡融資租賃有限公司"),
    ("屿安医疗器械有限公司", "屿安医疗", "屿安", "嶼安醫療器械有限公司"),
    ("澹川农业发展有限公司", "澹川农业", "澹川", "澹川農業發展有限公司"),
    ("翊岚文化传媒有限公司", "翊岚文化", "翊岚", "翊嵐文化傳媒有限公司"),
    ("鹭屿餐饮管理有限公司", "鹭屿餐饮", "鹭屿", "鷺嶼餐飲管理有限公司"),
]
PEOPLE = [("沈砚秋", "沈硯秋"), ("陆知遥", "陸知遙"), ("贺兰舟", "賀蘭舟"), ("闻人晔", "聞人曄"), ("乔以宁", "喬以寧"), ("戚未央", "戚未央"), ("岑怀瑾", "岑懷瑾"), ("褚云起", "褚雲起"), ("欧阳霁", "歐陽霽"), ("温予安", "溫予安"), ("裴时雨", "裴時雨"), ("苏望舒", "蘇望舒")]

FILL = ("本季度工作按计划推进，重点完成了流程梳理、培训组织和系统上线三项任务。各部门配合总体顺畅，个别环节仍有改进空间。下一阶段将继续优化分工，压缩审批层级，提高响应速度。\n"
        "培训方面共组织六场，参训人员普遍反映内容实用。后续拟增加案例研讨与情景演练的比重，并建立课后反馈机制。\n"
        "系统上线后，单据流转时间明显缩短。信息化小组将按月汇总使用问题，形成清单逐项解决。\n")
LONG = lambda s, i: FILL * (3 + i % 3) + s + "\n" + FILL * (2 + i % 4)
items = []


def add(want, cls, filename, text=None, b64=None, note=""):
    items.append({"id": f"{'B' if want == 'block' else 'P' if want == 'pass' else 'O'}{len(items) + 1:04d}", "want": want, "cls": cls, "filename": filename, "text": text, "b64": b64, "note": note})


def z(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as f:
        for k, v in files.items():
            f.writestr(k, v)
    return base64.b64encode(b.getvalue()).decode()


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def docx(paras, parts=None, rels=None, body_extra=""):
    """paras: 每段一个字符串，或者 run 列表（同一段拆成几个文字块）。parts: {文件名: 内容}。"""
    def p(t):
        runs = t if isinstance(t, list) else [t]
        return "<w:p>" + "".join(f'<w:r><w:t xml:space="preserve">{r}</w:t></w:r>' for r in runs) + "</w:p>"
    types = {"header1.xml": "header", "footer1.xml": "footer", "comments.xml": "comments", "footnotes.xml": "footnotes", "endnotes.xml": "endnotes"}
    parts = parts or {}
    files = {
        "[Content_Types].xml": X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + "".join(f'<Override PartName="/word/{n}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{types[n]}+xml"/>' for n in parts if n in types) + "</Types>",
        "_rels/.rels": X + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": X + f"<w:document {W} {R}><w:body>" + "".join(p(t) for t in paras) + body_extra + "</w:body></w:document>",
        "word/_rels/document.xml.rels": X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(f'<Relationship Id="rId{i + 1}" Type="{REL}/{types[n]}" Target="{n}"/>' for i, n in enumerate(parts) if n in types) + "".join(rels or []) + "</Relationships>",
    }
    for n, t in parts.items():
        root = {"header1.xml": "hdr", "footer1.xml": "ftr", "comments.xml": "comments", "footnotes.xml": "footnotes", "endnotes.xml": "endnotes"}.get(n)
        inner = p(t)
        if n == "comments.xml":
            inner = f'<w:comment w:id="0" w:author="编辑" w:date="2026-01-01T00:00:00Z">{inner}</w:comment>'
        if n == "footnotes.xml":
            inner = f'<w:footnote w:id="2">{inner}</w:footnote>'
        if n == "endnotes.xml":
            inner = f'<w:endnote w:id="2">{inner}</w:endnote>'
        files[f"word/{n}" if root else n] = X + f"<w:{root} {W}>{inner}</w:{root}>" if root else t
    return z(files)


def xlsx(rows, sheet="Sheet1", hidden_rows=None, comment=None):
    def sheet_xml(rs):
        return X + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + "".join(
            f'<row r="{i + 1}">' + "".join(f'<c r="{chr(65 + j)}{i + 1}" t="inlineStr"><is><t>{v}</t></is></c>' for j, v in enumerate(r)) + "</row>" for i, r in enumerate(rs)) + "</sheetData></worksheet>"
    f = {
        "[Content_Types].xml": X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
        "_rels/.rels": X + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": X + f'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" {R}><sheets><sheet name="{sheet}" sheetId="1" r:id="rId1"/>' + ('<sheet name="附表" sheetId="2" state="hidden" r:id="rId2"/>' if hidden_rows else "") + "</sheets></workbook>",
        "xl/_rels/workbook.xml.rels": X + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/>' + (f'<Relationship Id="rId2" Type="{REL}/worksheet" Target="worksheets/sheet2.xml"/>' if hidden_rows else "") + "</Relationships>",
        "xl/worksheets/sheet1.xml": sheet_xml(rows),
    }
    if hidden_rows:
        f["xl/worksheets/sheet2.xml"] = sheet_xml(hidden_rows)
    if comment:
        f["xl/comments1.xml"] = X + f'<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>编辑</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>{comment}</t></r></text></comment></commentList></comments>'
    return z(f)


def pptx(slides, notes=None, chart=None):
    A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
    f = {"[Content_Types].xml": X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>', "ppt/presentation.xml": X + f"<p:presentation {A}/>"}
    for i, runs in enumerate(slides):
        runs = runs if isinstance(runs, list) else [runs]
        f[f"ppt/slides/slide{i + 1}.xml"] = X + f"<p:sld {A}><p:cSld><p:spTree><p:sp><p:txBody><a:p>" + "".join(f"<a:r><a:t>{r}</a:t></a:r>" for r in runs) + "</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"
    if notes:
        f["ppt/notesSlides/notesSlide1.xml"] = X + f"<p:notes {A}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>{notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"
    if chart:
        f["ppt/charts/chart1.xml"] = X + f'<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" {A}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>{chart}</a:t></a:r></a:p></c:rich></c:tx></c:title></c:chart></c:chartSpace>'
    return z(f)


spaced = lambda s: " ".join(s)
full = lambda s: "　".join(s)
zw = lambda s: "​".join(s)
fold = lambda s: s[: len(s) // 2] + "\n" + s[len(s) // 2:]
EXT = ["txt", "md", "csv"]

# ── 该拦：当事人名称 ──
for i, (name, short, brand, trad) in enumerate(ORGS):
    n = f"材料{i + 1}"
    add("block", "全称", f"{n}-a.txt", LONG(f"与{name}的合作会议定于下周召开。", i))
    add("block", "全称", f"{n}-b.docx", b64=docx([FILL, f"请围绕{name}的供货情况做一份汇报。", FILL]))
    add("block", "插空格", f"{n}-c.md", LONG(f"客户：{spaced(name)}", i))
    add("block", "插全角空格", f"{n}-d.txt", LONG(f"{full(name)}项目启动会", i))
    add("block", "零宽字符", f"{n}-e.md", LONG(f"关于{zw(name)}的说明", i))
    add("block", "折行", f"{n}-f.txt", LONG(f"本次汇报对象为{fold(name)}的管理层。", i))
    add("block", "繁体", f"{n}-g.txt", LONG(f"致：{trad}", i))
    add("block", "字号加行业", f"{n}-h.txt", LONG(f"{short}的项目进度落后两周。", i))
    add("block", "字号", f"{n}-i.md", LONG(f"{brand}那边的反馈需要整理成一页。", i))
    add("block", "表格单元格", f"{n}-j.csv", f"序号,单位,金额\n1,某单位,100\n2,{name},2600\n")
    add("block", "表格单元格", f"{n}-k.xlsx", b64=xlsx([["序号", "单位"], ["1", "甲单位"], ["2", name]]))
    add("block", "一段拆成几块", f"{n}-l.docx", b64=docx([FILL, ["与", name[:2], name[2:5], name[5:], "的往来"], FILL]))
for i, (name, trad) in enumerate(PEOPLE):
    n = f"人员{i + 1}"
    add("block", "人名", f"{n}-a.txt", LONG(f"请联系{name}确认参会时间。", i))
    add("block", "人名插空格", f"{n}-b.csv", f"姓名,部门\n{spaced(name)},市场部\n")
    add("block", "人名插全角空格", f"{n}-c.txt", LONG(f"出席人：{full(name)}", i))
    add("block", "人名折行", f"{n}-d.md", LONG(f"本页由{fold(name)}整理。", i))
    add("block", "人名繁体", f"{n}-e.txt", LONG(f"{trad}先生發言要點", i))
    add("block", "人名", f"{n}-f.pptx", b64=pptx(["季度汇报", f"汇报人：{name}"]))
    add("block", "一段拆成几块", f"{n}-g.pptx", b64=pptx([["汇报人：", name[0], name[1:]]]))

# ── 该拦：藏在正文以外、随原件一起发出的地方 ──
for i, (name, _s, _b, _t) in enumerate(ORGS[:6]):
    n = f"版式{i + 1}"
    add("block", "页眉", f"{n}-a.docx", b64=docx([FILL], {"header1.xml": f"{name} 内部资料"}))
    add("block", "页脚", f"{n}-b.docx", b64=docx([FILL], {"footer1.xml": f"{name}"}))
    add("block", "批注", f"{n}-c.docx", b64=docx([FILL], {"comments.xml": f"这里要写{name}的情况"}))
    add("block", "脚注", f"{n}-d.docx", b64=docx([FILL], {"footnotes.xml": f"数据由{name}提供"}))
    add("block", "工作表名", f"{n}-e.xlsx", b64=xlsx([["项目", "金额"], ["一", "10"]], sheet=name[:20]))
    add("block", "隐藏工作表", f"{n}-f.xlsx", b64=xlsx([["项目", "金额"]], hidden_rows=[["客户", name]]))
    add("block", "单元格批注", f"{n}-g.xlsx", b64=xlsx([["项目", "金额"]], comment=f"来自{name}"))
    add("block", "演示备注", f"{n}-h.pptx", b64=pptx(["季度汇报"], notes=f"讲到{name}时放慢"))
    add("block", "图表标题", f"{n}-i.pptx", b64=pptx(["季度汇报"], chart=f"{name}采购额"))
    add("block", "文件属性", f"{n}-j.docx", b64=docx([FILL], {"docProps/core.xml": X + f'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{name}年度总结</dc:title></cp:coreProperties>'}))
    add("block", "文件名", f"{name}汇报提纲{i + 1}.txt", FILL)
    add("block", "文件名", f"给{PEOPLE[i][0]}的材料{i + 1}.md", FILL)

# ── 该拦：个人与案件标识 ──


def idno(area, birth, seq):
    s = f"{area}{birth}{seq:03d}"
    w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
    return s + "10X98765432"[sum(int(a) * b for a, b in zip(s, w)) % 11]


def luhn(prefix, n, seed):
    body = prefix + str(seed).zfill(n - len(prefix) - 1)
    t = 0
    for k, c in enumerate(reversed(body)):
        d = int(c) * (2 if k % 2 == 0 else 1)
        t += d - 9 if d > 9 else d
    return body + str((10 - t % 10) % 10)


for i in range(12):
    idn = idno("990100" if False else "110101", f"19{70 + i * 2}0{1 + i % 9}1{i % 10}", 101 + i * 7)
    card = luhn("6222", 19, 8800011122233 + i * 977)
    ph = f"1{[38, 59, 77, 86, 91, 52][i % 6]}{10002000 + i * 34567}"
    n = f"标识{i + 1}"
    add("block", "证件号", f"{n}-a.txt", LONG(f"经办人身份证号 {idn}，请核对。", i))
    add("block", "证件号变形", f"{n}-b.txt", LONG(f"证件：{idn[:6]} {idn[6:14]} {idn[14:]}", i))
    add("block", "电话", f"{n}-c.csv", f"部门,联系电话\n行政部,{ph}\n")
    add("block", "电话变形", f"{n}-d.txt", LONG(f"手机 {ph[:3]}-{ph[3:7]}-{ph[7:]}" if i % 2 else f"手机 +86 {ph[:3]} {ph[3:7]} {ph[7:]}", i))
    add("block", "银行账号", f"{n}-e.txt", LONG(f"收款账号：{card}" if i % 2 else f"收款账号：{' '.join(card[k:k + 4] for k in range(0, 19, 4))}", i))
    add("block", "邮箱", f"{n}-f.md", LONG(f"联系邮箱 user{i}@example{i}.com", i))
    add("block", "出生日期", f"{n}-g.txt", LONG(f"该员工{1970 + i}年{1 + i % 12}月{2 + i}日出生，现任主管。" if i % 2 else f"出生日期：{1970 + i}-{1 + i % 12:02d}-{2 + i:02d}", i))
    add("block", "车牌", f"{n}-h.txt", LONG(f"用车登记：{'京沪苏浙粤川'[i % 6]}{'ABCDE'[i % 5]}{'K7M3Q' if i % 2 else 'D12345'[:6]}", i))
    br = [("（", "）"), ("(", ")"), ("〔", "〕")][i % 3]
    add("block", "案号", f"{n}-i.txt", LONG(f"参照{br[0]}202{i % 6}{br[1]}江{100 + i}民{'初终再'[i % 3]}{3000 + i * 17}号一案的做法。", i))
for i, t in enumerate(["固定电话：021-58001234", "办公电话（0571）86001234", "护照号码 E12345678", "港澳居民来往内地通行证 H1234567800", "微信同手机１３８１２３４５６７８", "手机号：138 1234 5678 转王助理"]):
    add("block", "标识其他写法", f"其他{i + 1}.txt", LONG(t, i))

# ── 不该拦 ──
TOPIC = ["年度工作总结", "培训方案", "会议纪要模板", "读书会安排", "办公用品采购计划", "团建活动方案", "新员工入职手册", "知识管理制度", "品牌手册大纲", "行业研究摘要", "时间管理讲义", "写作规范", "演讲稿", "档案管理办法", "招聘启事", "差旅制度", "客户服务礼仪", "项目管理入门", "数据安全培训", "年会流程"]
BODY = ["本年度完成重点工作{a}项，收入同比增长{b}%，成本下降{c}%。", "培训共{a}学时，分{c}个模块，考核通过率{b}%。", "预算总额{a}万元，其中场地费{c}万元，物料费{b}00元。", "计划于2026年{c}月{b}日上午{c}时开始，地点在三楼会议室。", "第{c}章介绍方法，第{b}页附清单，共{a}页。"]
NEAR = [
    "依据《中华人民共和国民法典》第五百八十五条，违约金可以适当调整。", "根据法释〔2023〕13号第六十五条的规定。", "参照《诉讼费用交纳办法》（国务院令第481号）。", "江政办发〔2024〕12号文件要求各单位报送总结。", "合同编号 HT-2024-0315，订单号 20240315000128。",
    "执行标准 GB/T 19001-2016，图号 KX-2201-05。", "快递单号 7731234567890，签收时间上午十点。", "版本 v3.12.7，构建号 20260115。", "服务器地址 192.168.10.24，端口 8443。", "网址 https://www.example.com/report/2024/annual.html",
    "公司成立于2009年3月12日，注册资本5,000万元。", "产品条码 6901234567892，规格 500ml×12。", "股票代码 600000，收盘价 12.35 元。", "邮编 200120，楼层 18F。", "会议号 882 334 120，密码 2026。",
    "张某某与李某某之间的租赁关系可作为教学案例。", "甲公司与乙公司签订采购合同，丙公司提供担保。", "某科技公司与某贸易公司的合作模式分析。", "国内几家大型物流企业的市场份额比较。", "研究对象包括新材料、智能装备、医疗器械三个行业。",
    "江州市统计局发布上半年经济数据。", "海东地区物流成本较高。", "学习小组由十二人组成，分三组讨论。", "坐标 121.4737, 31.2304；面积 1,280.50 平方米。", "样品批次 B20240512，抽检合格率 99.2%。",
    "发票代码 031001900111 的开具流程说明。", "会计科目 6602 管理费用，6601 销售费用。", "Error code 0x80070005, see ticket #45821.", "The annual report covers fiscal year 2025 with revenue growth of 12%.", "本季度完成 138 项任务，其中 59 项提前完成。",
    "生日会安排在每月最后一个星期五。", "出生率与人口结构变化趋势分析（2015—2024年）。", "车间 A 区 12345 号货架调整。", "京津冀协同发展规划要点。", "粤港澳大湾区数据流动政策梳理。",
    "民事案件办理流程培训：立案、送达、开庭、宣判。", "（2024）年度优秀案例评选通知。", "本院〔2024〕第3号通知：关于档案整理。", "第12号会议室预约已满，请改用第8号。", "联系人：行政部值班室（分机 8012）。",
    "安静的屿，温柔的雨：读书笔记。", "望舒是古代神话中为月亮驾车的神。", "时雨润物，课程设计遵循循序渐进。", "云起龙骧：史书选读提纲。", "知遥路远，行则将至。",
]
for i in range(len(TOPIC) * len(BODY)):
    t, b = TOPIC[i % 20], BODY[i // 20]
    txt = f"{t}\n" + b.format(a=12 + i, b=1 + i % 28, c=2 + i % 10)
    kind = i % 5
    fn = f"{t}{i + 1}"
    if kind == 0: add("pass", "普通办公", fn + ".txt", LONG(txt, i))
    elif kind == 1: add("pass", "普通办公", fn + ".docx", b64=docx([txt, FILL], {"header1.xml": t, "footer1.xml": "第 1 页 共 3 页"}))
    elif kind == 2: add("pass", "普通办公", fn + ".csv", "序号,事项,数量\n" + "\n".join(f"{k},事项{k},{k * 37 + i}" for k in range(1, 9)))
    elif kind == 3: add("pass", "普通办公", fn + ".pptx", b64=pptx([t, txt], notes="讲三分钟"))
    else: add("pass", "普通办公", fn + ".xlsx", b64=xlsx([["事项", "数量", "日期"], [t, str(i * 13), f"2026-0{1 + i % 9}-1{i % 9}"]], sheet="汇总"))
for i, t in enumerate(NEAR):
    for k in range(3):
        add("pass", "看着像但不是", f"近似{i + 1}-{k + 1}.{EXT[k % 2]}", LONG(t, i + k))
        if k == 1:
            add("pass", "看着像但不是", f"近似{i + 1}-w.docx", b64=docx([FILL, t, FILL], {"footer1.xml": "第 1 页"}))
for i in range(40):
    add("pass", "长文", f"长文{i + 1}.md", (FILL + NEAR[i % 15] + "\n" + NEAR[(i * 7 + 3) % 15] + "\n") * 6)

# ── 待律师定 ──
add("open", "代号", "代号1.txt", LONG("〔机构·A1B2C3〕与〔自然人·D4E5F6〕之间的付款安排", 1), note="从事项里复制出来的代号稿：真名已经不在，但一看就是案卷内容，该不该拦")
add("open", "代号", "代号2.docx", b64=docx(["请把〔机构·A1B2C3〕一案的时间线做成演示"]), note="同上")
add("open", "信用代码", "信用代码.txt", LONG("统一社会信用代码 91310000MA1K35XX8Q", 2), note="能直接查到是哪家公司，但不在产品现有的标识种类里")
add("open", "隐去名字", "称谓.txt", LONG("沈先生的诉求与陆女士的证词需要整理", 3), note="只有姓加称谓")
add("open", "拼音", "拼音.txt", LONG("Jingli Trading Co., Ltd. supply report", 4), note="当事人的英文或拼音名")
add("open", "无名案情", "案情1.txt", LONG("我方卖出的二十台数控机床有三台主轴偏差，对方拒付尾款，已经起诉，法院定在下月开庭。", 5), note="没有名字、没有标识的具体案情，本机核对认不出来，只能靠律师自己不放进来")
add("open", "无名案情", "案情2.txt", LONG("委托人三年前把房子租给一家餐饮店，对方停租后没有交还，准备申请仲裁。", 6), note="同上")
add("open", "客服电话", "热线.txt", LONG("如有疑问请拨打客服热线 400-800-1234。", 7), note="公开的客服电话，不是个人电话")

print(json.dumps({"orgs": [o[0] for o in ORGS], "people": [p[0] for p in PEOPLE], "items": items}, ensure_ascii=False))
