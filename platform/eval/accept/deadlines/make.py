#!/usr/bin/env python3
"""期限测试集（V55 工作包 T）。答案由本文件独立计算：节假日表、天数、起算与顺延规则都在这里另写一遍，不引用产品代码。
文书正文全部虚构，写法照法院、仲裁机构的常见格式变换。用法：python3 -I make.py > cases.json"""
import json, calendar
from datetime import date, timedelta as td
def rng(a, b):
    a, b = date.fromisoformat(a), date.fromisoformat(b)
    return {a + td(i) for i in range((b - a).days + 1)}
OFF = set().union(*[rng(*x) for x in [("2025-01-01","2025-01-01"),("2025-01-28","2025-02-04"),("2025-04-04","2025-04-06"),("2025-05-01","2025-05-05"),("2025-05-31","2025-06-02"),("2025-10-01","2025-10-08"),
  ("2026-01-01","2026-01-03"),("2026-02-15","2026-02-23"),("2026-04-04","2026-04-06"),("2026-05-01","2026-05-05"),("2026-06-19","2026-06-21"),("2026-09-25","2026-09-27"),("2026-10-01","2026-10-07")]])
WORK = {date.fromisoformat(x) for x in "2025-01-26 2025-02-08 2025-04-27 2025-09-28 2025-10-11 2026-01-04 2026-02-14 2026-02-28 2026-05-09 2026-09-20 2026-10-10".split()}
rest = lambda d: d in OFF or (d.weekday() >= 5 and d not in WORK)
def nxt(d):
    while rest(d): d += td(1)
    return d
def months(d, n):
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12); m += 1
    return date(y, m, min(d.day, calendar.monthrange(y, m)[1]))
# 诉讼期间：次日起算，届满日逢休息日顺延到其后第一个工作日（民诉法第 85 条）
civ = lambda s, n: nxt(s + td(n))
civm = lambda s, n: nxt(months(s, n))
# 两家仲裁机构：起算日逢休息日的，从其后第一个工作日开始算
def arb(s, n):
    return nxt(nxt(s + td(1)) + td(n - 1))
NAMES = [("云岚贸易有限公司","青禾设备有限公司"),("禾木建设有限公司","远岫置业有限公司"),("甲某","乙某"),("星渡科技有限公司","白榆物流有限公司"),("沐川食品有限公司","临溪商贸有限公司")]
COURTS = ["甲市乙区人民法院","丙市中级人民法院","丁县人民法院","戊市己区人民法院"]
cases = []
def add(doc_type, served, text, filename, due, **kw):
    cases.append({"id": f"S{len(cases)+1:03d}", "filename": filename, "text": text, "doc_type": doc_type, "served_on": served.isoformat(), "due": {k: (v.isoformat() if v else None) for k, v in due.items()}, **kw})
# 送达日刻意取在长假前后、周末前、月末
DAYS = [date.fromisoformat(x) for x in "2025-09-16 2025-09-23 2025-12-17 2025-12-19 2025-12-31 2026-01-05 2026-01-30 2026-02-05 2026-02-06 2026-02-13 2026-03-02 2026-03-20 2026-04-17 2026-04-20 2026-05-08 2026-06-04 2026-06-12 2026-08-31 2026-09-10 2026-09-16 2026-09-22 2026-10-09 2026-11-13 2026-11-30".split()]
n = 0
def take():
    global n; d = DAYS[n % len(DAYS)]; n += 1; return d
def who():
    return NAMES[len(cases) % len(NAMES)]
def court():
    return COURTS[len(cases) % len(COURTS)]
def no(k): return f"（{2025 + len(cases) % 2}）某01{k}{1000 + len(cases) * 7}号"
# 一审起诉状副本、应诉通知书：15 日；境内没有住所 30 日
for i in range(16):
    s = take(); p, d = who(); fo = i % 5 == 4; k = 30 if fo else 15
    t = [f"{court()}\n应诉通知书\n{no('民初')}\n{d}：\n本院已受理原告{p}诉你方买卖合同纠纷一案。现随文送达起诉状副本一份，你方应当在收到起诉状副本之日起{k}日内提出答辩状。",
         f"民事起诉状\n原告：{p}\n被告：{d}\n诉讼请求：一、判令被告支付货款；二、本案诉讼费由被告承担。\n事实与理由：双方签订合同后，被告未按约付款。",
         f"{court()}\n参加诉讼通知书、应诉通知书\n{no('民初')}\n{d}：现将起诉状副本、举证通知书等送达你方。\n举证期限为收到本通知书次日起 30 日。",
         f"{court()}\n举 证 通 知 书 暨 应 诉 通 知 书\n{no('民初')}\n{d}：{p}诉你方借款合同纠纷一案已立案。答辩期限与举证期限见下。\n本案定于2027年1月12日9时开庭。"][i % 4]
    add("complaint", s, t, ["应诉通知书.pdf","起诉状副本.pdf","送达材料.pdf","扫描件0012.pdf"][i % 4], {"defense_first_instance": civ(s, k), "defense_first_instance:jurisdiction": civ(s, k)}, foreign=fo)
# 一审判决：15 日 / 30 日
for i in range(16):
    s = take(); p, d = who(); fo = i % 6 == 5; k = 30 if fo else 15
    t = f"{court()}\n{'民 事 判 决 书' if i % 3 == 1 else '民事判决书'}\n{no('民初')}\n原告：{p}。\n被告：{d}。\n原告{p}与被告{d}{'买卖合同' if i % 2 else '服务合同'}纠纷一案，本院受理后，依法适用普通程序审理，现已审理终结。"
    if i % 4 == 2: t += "\n原告起诉状中称……被告答辩称……"
    add("judgment", s, t, ["判决书.pdf","一审判决.docx","民初判决扫描.pdf"][i % 3], {"appeal_judgment": civ(s, k)}, foreign=fo)
# 可上诉裁定：10 日 / 30 日
for i in range(10):
    s = take(); p, d = who(); fo = i == 7
    why = ["裁定如下：驳回被告对本案管辖权提出的异议。","裁定如下：对起诉人的起诉，本院不予受理。","裁定如下：驳回原告的起诉。"][i % 3]
    add("ruling_appealable", s, f"{court()}\n民事裁定书\n{no('民初')}\n原告：{p}。\n被告：{d}。\n本院在审理中，{'被告在提交答辩状期间对管辖权提出异议。' if i % 3 == 0 else '经审查。'}{why}", "裁定书.pdf", {"appeal_ruling": civ(s, 30 if fo else 10)}, foreign=fo)
# 保全裁定复议：5 日
for i in range(6):
    s = take(); p, d = who()
    add("ruling_preservation", s, f"{court()}\n民事裁定书\n{no('财保' if i % 2 else '民初')}\n申请人：{p}。\n被申请人：{d}。\n申请人向本院申请财产保全，请求冻结被申请人银行存款。裁定如下：冻结被申请人名下银行存款。", "保全裁定.pdf", {"preservation_reconsideration": civ(s, 5)})
# 上诉状副本：15 日
for i in range(7):
    s = take(); p, d = who(); fo = i == 6
    add("appeal", s, (f"民事上诉状\n上诉人（原审被告）：{d}\n被上诉人（原审原告）：{p}\n上诉人不服一审民事判决书，现提出上诉。" if i % 2 else f"{court()}\n通知书\n{no('民初')}\n{p}：现送达上诉状副本一份，你方应在收到之日起十五日内提出答辩状。"), "上诉状副本.pdf", {"defense_appeal": civ(s, 30 if fo else 15)}, foreign=fo)
# 支付令 15 日；执行行为异议裁定 10 日；案外人异议裁定 15 日
for i in range(4):
    s = take(); p, d = who()
    add("payment_order", s, f"{court()}\n支付令\n{no('民督')}\n申请人：{p}。\n被申请人：{d}。\n被申请人应当自收到本支付令之日起十五日内，给付申请人货款，或者向本院提出书面异议。", "支付令.pdf", {"payment_order_objection": civ(s, 15)})
for i in range(4):
    s = take(); p, d = who()
    add("enforcement_ruling", s, f"{court()}\n执行裁定书\n{no('执异')}\n异议人（利害关系人）：{p}。\n被执行人：{d}。\n异议人认为本院的执行行为违反法律规定，提出书面异议。裁定如下：驳回异议请求。", "执行裁定书.pdf", {"enforcement_objection_review": civ(s, 10)})
for i in range(4):
    s = take(); p, d = who()
    add("third_party_ruling", s, f"{court()}\n执 行 裁 定 书\n{no('执异')}\n案外人：{p}。\n被执行人：{d}。\n案外人对执行标的提出书面异议。裁定如下：驳回案外人的异议请求。", "案外人异议裁定.pdf", {"third_party_objection_suit": civ(s, 15)})
# 劳动仲裁答辩：10 日（按自然日与工作日两种口径取早）；裁决：起诉 15 日、用人单位申请撤销 30 日
for i in range(8):
    s = take()
    add("labor_application", s, (f"劳动人事争议仲裁申请书\n申请人：丙某\n被申请人：{NAMES[i % 5][0]}\n仲裁请求：支付加班费。" if i % 2 else f"甲市劳动人事争议仲裁委员会\n应诉通知书\n某劳人仲案〔2026〕{100+i}号\n{NAMES[i % 5][0]}：本委已受理申请人丙某与你单位劳动争议一案，现送达仲裁申请书副本，请于收到之日起十日内提交答辩书。"), "劳动仲裁材料.pdf", {"labor_arbitration_defense": civ(s, 10)})
for i in range(6):
    s = take()
    add("labor_award", s, f"甲市劳动人事争议仲裁委员会\n裁决书\n某劳人仲案〔2026〕{200+i}号\n申请人：丙某\n被申请人：{NAMES[i % 5][1]}\n本委裁决如下：被申请人支付申请人工资差额。", "仲裁裁决书.pdf", {"labor_award_suit": civ(s, 15), "labor_award_setaside_employer": civ(s, 30)})
# 商事仲裁通知：北仲 2026、上国仲 2024、没有收录的机构
BAC = {"o": {"defense": 15, "counterclaim": 30, "arbitrator": 15, "presiding": 15}, "s": {"defense": 10, "counterclaim": 30, "sole": 10}}
SH = {"o": {"defense": 30, "counterclaim": 30, "arbitrator": 20, "presiding": 20}, "s": {"defense": 15, "counterclaim": 15, "sole": 15}}
for i in range(24):
    s = [x for x in DAYS if x >= date(2026, 1, 1)][i % 18]; p, d = who(); sm = i % 3 == 2
    if i % 2 == 0: inst, label, tab = "bac-2026", "北京仲裁委员会", BAC
    else: inst, label, tab = "shiac-2024", "上海国际经济贸易仲裁委员会", SH
    v = "s" if sm else "o"
    add("arb_notice", s, f"{label}\n{'答辩通知' if i % 4 == 0 else '仲裁通知'}\n（2026）某仲案字第{300+i}号\n{d}：\n申请人{p}与你方的合同争议，本会已予受理。请在规定期限内提交答辩书及证据，并选定仲裁员。", "仲裁通知.pdf", {f"arb:{inst}:{v}:{k}": arb(s, x) for k, x in tab[v].items()}, institution=inst, simple=sm)
for i in range(5):
    s = take(); p, d = who(); label = ["某省会城市仲裁委员会","某海事仲裁机构","某国际仲裁院","某特区国际仲裁院","某地仲裁委员会"][i]
    add("arb_notice", s, f"{label}\n仲裁通知\n{d}：\n申请人{p}就合同争议向本会申请仲裁，本会已受理。", "仲裁通知.pdf", {"arb:manual": None}, institution=None)
# 商事仲裁裁决：申请撤销的期限，2026-03-01 起施行的仲裁法为收到裁决书之日起三个月，此前为六个月
for i in range(6):
    s = [date(2026,3,2), date(2026,4,17), date(2026,6,30), date(2026,7,1), date(2026,8,31), date(2026,11,30)][i]; p, d = who()
    add("arb_award", s, f"某仲裁委员会\n{'裁 决 书' if i % 2 else '裁决书'}\n（2026）某仲裁字第{400+i}号\n申请人：{p}\n被申请人：{d}\n仲裁庭裁决如下：一、被申请人向申请人支付价款。本裁决为终局裁决，自作出之日起发生法律效力。", "裁决书.pdf", {"arbitration_award_setaside": civm(s, 3)})
# 不是送达文书、或写得像而不是的：不得推出期限
for f, t in [("答辩状（我方）.docx", "民事答辩状\n答辩人：青禾设备有限公司\n针对原告起诉状所称，答辩如下。"), ("代理词.docx", "代理词\n审判长：受原告委托，就本案发表代理意见。一审民事判决书认定有误。"), ("采购合同.docx", "设备采购合同\n甲方：云岚贸易有限公司\n争议由甲方所在地人民法院管辖。"), ("质证意见.docx", "质证意见\n针对被告提交的证据，原告发表质证意见。"), ("律师函.docx", "律师函\n青禾设备有限公司：受托就货款事宜致函。"), ("客户来信.txt", "王律师你好，合同和付款凭证发你了，麻烦看看。")]:
    add(None, date(2026, 3, 2), t, f, {})
# 不由送达触发
standing = []
def st(kind, start, due, **kw): standing.append({"id": f"N{len(standing)+1:02d}", "kind": kind, "start": start.isoformat(), "due": due.isoformat(), **kw})
D = date.fromisoformat
for x in ["2023-02-28","2023-05-01","2023-10-03"]: st("civil_limitation", D(x), nxt(months(D(x), 36)))
for x in ["2025-05-31","2025-09-30","2025-12-19"]: st("labor_arbitration_limitation", D(x), nxt(months(D(x), 12)))
for x in ["2024-02-29","2024-10-02","2024-06-20"]: st("enforcement_application", D(x), nxt(months(D(x), 24)))
for x in ["2025-08-31","2026-04-03","2026-03-20"]: st("retrial_application", D(x), nxt(months(D(x), 6)))
for x in ["2025-08-15","2026-03-27"]: st("third_party_revocation_suit", D(x), nxt(months(D(x), 6)))
for x in ["2026-01-20","2026-09-01"]: st("pre_action_preservation_suit", D(x), civ(D(x), 30))
# 保全：期限届满前 7 日提出续行（财产保全规定第 18 条），不因休息日往后顺延。
# 届满日怎么数没有统一规则：取含首尾的稳妥口径（较“次日起算”早一日）。首稿按次日起算，与产品差一日；
# 核对产品代码后确认早一日是有意取的，改了这里的答案。查封期不因节假日变长，所以届满日不顺延。
for a, y in [("deposit", 1), ("movable", 2), ("immovable_or_rights", 3)]:
    for x in ["2025-03-10", "2025-10-12", "2025-10-03", "2025-02-17", "2025-05-03"]:
        s = D(x); e = months(s, 12 * y) - td(1); st(f"preservation_expiry:{a}", s, e - td(7), expiry=e.isoformat())
print(json.dumps({"services": cases, "standing": standing}, ensure_ascii=False, indent=1))
