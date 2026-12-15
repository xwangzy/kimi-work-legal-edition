#!/usr/bin/env python3
"""数额复算测试集：违约金、利息、抵充、诉讼费，答案在这里用分数精确算，不引用产品代码。

口径（逐例写在 basis 里，答案按它算）：
- 利息：算头不算尾（起算日计、截止日不计）；年 365 日，另写 360 的除外；每个利率段四舍五入到分，合计为各段之和。
- 一年期 LPR 各期报价：全国银行间同业拆借中心公布（公开数据），本文件自己列一份。
- 台账：最后履行日次日起算；暂计截止日含当日；付款当日起按付款后的余额计；抵充按民法典第五百六十一条（费用、利息、主债务），违约金不当然按利息冲。
- 迟延履行加倍部分：日万分之一点七五，基数不含一般债务利息，并最后清偿（法释〔2014〕8 号第一、四条）。
- 诉讼费：《诉讼费用交纳办法》第十三、十四、十五、十六、十八条（国务院令第 481 号，条文见 content/lawdb）。
案情与数字全部虚构。
"""
import json
from datetime import date, timedelta
from fractions import Fraction as F

LPR = [("2019-08-20", "4.25"), ("2019-09-20", "4.20"), ("2019-11-20", "4.15"), ("2020-02-20", "4.05"), ("2020-04-20", "3.85"), ("2021-12-20", "3.80"), ("2022-01-20", "3.70"),
       ("2022-08-22", "3.65"), ("2023-06-20", "3.55"), ("2023-08-21", "3.45"), ("2024-07-22", "3.35"), ("2024-10-21", "3.10"), ("2025-05-20", "3.00")]
D = date.fromisoformat
day = timedelta(days=1)


def cent(x):
    """四舍五入到分，返回整数分。"""
    n = x * 100
    return int((2 * n.numerator + n.denominator) // (2 * n.denominator))


def lpr(d):
    cur = None
    for e, p in LPR:
        if D(e) <= d:
            cur = F(p)
    assert cur is not None, d
    return cur


def daily(rate, d, yd=365):
    """某一天的日利率（分数）。"""
    k = rate["kind"]
    if k == "daily":
        return F(str(rate["per_10k"])) / 10000
    if k == "fixed":
        return F(str(rate["annual_pct"])) / 100 / yd
    if k == "lpr_plus":
        return (lpr(d) + F(str(rate["plus_bp"])) / 100) / 100 / yd
    if k == "lpr_times":
        return lpr(d) * F(str(rate["multiple"])) / 100 / yd
    raise ValueError(k)


def accrue(base_on, start, stop, rate, yd=365):
    """逐日累计，基数或日利率一变就结一段、四舍五入到分。stop 不含。返回整数分。"""
    total, run, prev = 0, F(0), None
    d = start
    while d < stop:
        cur = (base_on(d), daily(rate, d, yd))
        if prev is not None and cur != prev:
            total += cent(run)
            run = F(0)
        run += cur[0] * cur[1]
        prev = cur
        d += day
    return total + cent(run)


yuan = lambda c: c / 100
cases = []


def interest(i, basis, p, s, e, rate, yd=365):
    want = accrue(lambda _d: F(str(p)), D(s), D(e), rate, yd)
    args = {"principal_yuan": p, "start_date": s, "end_date": e, "rate": rate}
    if rate["kind"] != "fixed":
        rate["lpr_term"] = "1Y"
    if yd != 365:
        args["year_days"] = yd
    cases.append({"id": i, "cls": "利息", "tool": "calc.interest", "basis": basis, "args": args, "want": {"total_interest_yuan": yuan(want)}})


fixed = lambda x: {"kind": "fixed", "annual_pct": x}
plus = lambda bp: {"kind": "lpr_plus", "plus_bp": bp}
times = lambda m: {"kind": "lpr_times", "multiple": m}
per = lambda x: {"kind": "daily", "per_10k": x}

interest("I01", "借款合同约定年利率 6%，整年", 500000, "2023-03-01", "2024-03-01", fixed(6))
interest("I02", "约定年利率 8%，跨闰年二月", 320000, "2024-01-15", "2024-06-30", fixed(8))
interest("I03", "约定年利率 10.5%，合同写年按 360 日", 1250000, "2022-07-01", "2022-12-28", fixed(10.5), 360)
interest("I04", "约定月息一分（年 12%），本金带角分", 88888.88, "2024-02-29", "2025-02-28", fixed(12))
interest("I05", "只有一天", 1000000, "2024-05-05", "2024-05-06", fixed(4.35))
interest("I06", "小额长期", 3600, "2020-01-01", "2025-11-30", fixed(3.65))
interest("I07", "资金占用费按一年期 LPR，跨 2024 年两次下调", 2000000, "2024-03-12", "2025-03-12", plus(0))
interest("I08", "LPR 加 100 基点，跨 2022 年三次报价", 760000, "2021-11-01", "2022-12-01", plus(100))
interest("I09", "LPR 减 20 基点", 5000000, "2023-06-01", "2023-12-31", plus(-20))
interest("I10", "LPR 加 50 基点，年按 360 日", 900000, "2024-06-30", "2025-06-30", plus(50), 360)
interest("I11", "买卖合同逾期付款损失：LPR 加计百分之五十（买卖合同解释第十八条）", 1860000, "2024-04-12", "2025-10-31", times(1.5))
interest("I12", "逾期付款损失：LPR 加计百分之三十", 430000, "2022-05-20", "2023-09-15", times(1.3))
interest("I13", "民间借贷保护上限：LPR 四倍（民间借贷规定第二十五条）", 300000, "2021-03-10", "2022-03-10", times(4))
interest("I14", "LPR 四倍，跨六次报价", 1500000, "2022-08-01", "2025-06-30", times(4))
interest("I15", "起算日恰是报价日", 650000, "2024-10-21", "2025-05-20", times(1))
interest("I16", "截止日恰是报价日次日", 650000, "2024-10-20", "2025-05-21", times(1))


def ledger(i, basis, as_of, debts, payments=(), **o):
    """逐笔逐日独立记账。debts: dict(label, amount_yuan, kind, due_date|accrue_from, accrue_to, rate, accrual, cap_yuan)。"""
    end = D(as_of) + day
    yd = o.get("year_days", 365)
    counted = o.get("payment_day") == "counted"
    alloc = o.get("allocation", "cost_interest_principal")
    pen_as_int = o.get("penalty_order") == "as_interest"
    L = []
    for n, d in enumerate(debts):
        k = d.get("kind", "principal")
        st = D(d["accrue_from"]) if "accrue_from" in d else D(d["due_date"]) + day if "due_date" in d else None
        r = d.get("rate", o.get("rate")) if k in ("principal", "penalty") else None
        L.append({"k": k, "orig": cent(F(str(d["amount_yuan"]))), "out": 0 if k == "penalty" else cent(F(str(d["amount_yuan"]))), "st": st, "to": D(d["accrue_to"]) + day if "accrue_to" in d else None, "r": r,
                  "as": ("penalty" if k == "penalty" else d.get("accrual", o.get("accrual", "interest"))) if r else None, "done": 0, "run": F(0), "prev": None, "paid": 0, "n": n, "cap": cent(F(str(d["cap_yuan"]))) if "cap_yuan" in d else None})
    dbl = o.get("doubled")
    ds = (D(dbl["due_date"]) + day) if dbl else None
    dd = {"done": 0, "run": F(0), "prev": None, "paid": 0}
    got = lambda l: min(l["done"] + cent(l["run"]), l["cap"]) if l.get("cap") is not None else l["done"] + cent(l["run"])
    ev = {}
    for x in payments:
        if D(x["date"]) <= D(as_of):
            ev.setdefault(D(x["date"]) + (day if counted else timedelta(0)), []).append(cent(F(str(x["amount_yuan"]))))
    first = min([l["st"] for l in L if l["st"]] + list(ev) + ([ds] if ds else []) + [end])
    over = 0
    d = first
    while True:
        for amt in ev.get(d, []):
            left = amt

            def fixed_(kind):
                nonlocal left
                for l in L:
                    if l["k"] == kind:
                        t = min(left, l["out"]); l["out"] -= t; left -= t

            def acc(as_):
                nonlocal left
                for l in sorted([l for l in L if l["as"] == as_], key=lambda l: (l["st"], l["n"])):
                    t = max(0, min(left, got(l) - l["paid"])); l["paid"] += t; left -= t

            def prin():
                nonlocal left
                for due in (True, False):
                    for l in sorted([l for l in L if l["k"] == "principal"], key=lambda l: (l["st"] or date.max, l["n"])):
                        if (l["st"] is None or l["st"] <= d) == due:
                            t = min(left, l["out"]); l["out"] -= t; left -= t

            def inte():
                fixed_("interest"); acc("interest")
                if pen_as_int:
                    pen()

            def pen():
                fixed_("penalty_fixed"); acc("penalty")
            if alloc == "principal_only":
                prin()
            elif alloc == "principal_first":
                prin(); inte()
                if not pen_as_int: pen()
                fixed_("cost")
            else:
                fixed_("cost"); inte(); prin()
                if not pen_as_int: pen()
            if alloc != "principal_only" and dbl:
                t = min(left, dd["done"] + cent(dd["run"]) - dd["paid"]); dd["paid"] += t; left -= t
            over += left
        if d >= end:
            break
        for l in L:
            on = l["as"] and l["st"] and l["st"] <= d and (l["to"] is None or d < l["to"])
            base = l["orig"] if l["k"] == "penalty" else l["out"]
            cur = (base, daily(l["r"], d, yd)) if on and base > 0 else None
            if l["prev"] is not None and cur != l["prev"]:
                l["done"] += cent(l["run"]); l["run"] = F(0)
            if cur:
                l["run"] += F(cur[0], 100) * cur[1]
            l["prev"] = cur
        if ds and d >= ds:
            base = sum(l["out"] for l in L if l["k"] in ("principal", "cost", "penalty_fixed"))
            if dd["prev"] is not None and dd["prev"] != base:
                dd["done"] += cent(dd["run"]); dd["run"] = F(0)
            dd["run"] += F(base, 100) * F("1.75") / 10000
            dd["prev"] = base
        d += day
    prin_out = sum(l["out"] for l in L if l["k"] == "principal")
    ia, pa = sum(got(l) for l in L if l["as"] == "interest"), sum(got(l) for l in L if l["as"] == "penalty")
    cap = cent(F(str(o["cap_yuan"]))) if "cap_yuan" in o else None
    if cap is not None:  # 总上限：有违约金的用于违约金
        if any(l["as"] == "penalty" for l in L): pa = min(pa, cap)
        else: ia = min(ia, cap)
    ipaid, ppaid = sum(l["paid"] for l in L if l["as"] == "interest"), sum(l["paid"] for l in L if l["as"] == "penalty")
    fi, fp, fc = (sum(l["out"] for l in L if l["k"] == k) for k in ("interest", "penalty_fixed", "cost"))
    dt = dd["done"] + cent(dd["run"])
    total = prin_out + (ia - ipaid) + fi + (pa - ppaid) + fp + fc + dt - dd["paid"]
    sc = {"as_of": as_of, "debts": debts, **({"payments": list(payments)} if payments else {}), **o}
    for x in [sc] + sc["debts"]:
        if "rate" in x and x["rate"]["kind"].startswith("lpr"):
            x["rate"]["lpr_term"] = "1Y"
    cases.append({"id": i, "cls": "台账", "tool": "calc.ledger", "basis": basis, "args": {"scenarios": [sc]}, "want": {
        "principal_outstanding_yuan": yuan(prin_out), "interest_accrued_yuan": yuan(ia), "interest_outstanding_yuan": yuan(ia - ipaid + fi), "penalty_accrued_yuan": yuan(pa),
        "penalty_outstanding_yuan": yuan(pa - ppaid + fp), "doubled_accrued_yuan": yuan(dt), "unallocated_yuan": yuan(over), "total_outstanding_yuan": yuan(total)}})


P = lambda d, a: {"date": d, "amount_yuan": a}
ledger("L01", "逾期付款违约金日万分之五，没有还款", "2025-06-30", [{"label": "货款", "amount_yuan": 860000, "due_date": "2024-12-31", "accrual": "penalty"}], rate=per(5))
ledger("L02", "违约金日万分之三，中途还两笔，违约金排在本金之后", "2025-09-30", [{"label": "货款", "amount_yuan": 1200000, "due_date": "2025-01-15", "accrual": "penalty"}], [P("2025-03-20", 300000), P("2025-06-18", 450000)], rate=per(3))
ledger("L03", "同上，违约金按利息的顺序先冲（有争议的口径）", "2025-09-30", [{"label": "货款", "amount_yuan": 1200000, "due_date": "2025-01-15", "accrual": "penalty"}], [P("2025-03-20", 300000), P("2025-06-18", 450000)], rate=per(3), penalty_order="as_interest")
ledger("L04", "借款年利率 12%，每次还款先息后本", "2025-04-30", [{"label": "借款", "amount_yuan": 500000, "accrue_from": "2024-01-10"}], [P("2024-04-10", 50000), P("2024-09-10", 120000), P("2025-01-20", 8000)], rate=fixed(12))
ledger("L05", "借款，对账确认付款只还本金", "2025-04-30", [{"label": "借款", "amount_yuan": 500000, "accrue_from": "2024-01-10"}], [P("2024-04-10", 50000), P("2024-09-10", 120000)], rate=fixed(12), allocation="principal_only")
ledger("L06", "借款，LPR 四倍，先息后本", "2025-08-31", [{"label": "借款", "amount_yuan": 280000, "accrue_from": "2023-05-06"}], [P("2023-11-06", 30000), P("2024-12-01", 90000)], rate=times(4))
ledger("L07", "三期货款各自逾期，一笔付款先冲先到期的", "2025-12-31", [{"label": "第一期", "amount_yuan": 200000, "due_date": "2025-03-31"}, {"label": "第二期", "amount_yuan": 300000, "due_date": "2025-06-30"}, {"label": "第三期", "amount_yuan": 250000, "due_date": "2025-09-30"}], [P("2025-08-08", 260000)], rate=times(1.5))
ledger("L08", "先冲费用（诉讼费、保全费），再冲利息、本金", "2025-10-15", [{"label": "借款", "amount_yuan": 600000, "accrue_from": "2025-01-01"}, {"label": "受理费", "amount_yuan": 9800, "kind": "cost"}, {"label": "保全费", "amount_yuan": 3520, "kind": "cost"}], [P("2025-05-01", 40000)], rate=fixed(9))
ledger("L09", "逾期交货违约金以货值为基数，计到实际交付前一日", "2025-12-31", [{"label": "逾期交货部分价款", "amount_yuan": 740000, "kind": "penalty", "due_date": "2025-04-30", "accrue_to": "2025-07-14"}], rate=per(5))
ledger("L10", "违约金有总额上限（合同总价百分之十）", "2025-12-31", [{"label": "货款", "amount_yuan": 500000, "due_date": "2024-06-30", "accrual": "penalty"}], rate=per(8), cap_yuan=50000)
ledger("L11", "单笔上限", "2025-12-31", [{"label": "迟延交货", "amount_yuan": 900000, "kind": "penalty", "due_date": "2025-01-31", "cap_yuan": 27000}, {"label": "尾款", "amount_yuan": 120000, "due_date": "2025-08-31", "accrual": "penalty"}], rate=per(4))
ledger("L12", "申请执行：判决确定的本金、费用，加倍部分日万分之一点七五", "2025-11-30", [{"label": "判决本金", "amount_yuan": 1000000, "accrue_from": "2024-02-01"}, {"label": "一审受理费", "amount_yuan": 13800, "kind": "cost"}], rate=plus(0), doubled={"due_date": "2025-03-10"})
ledger("L13", "申请执行，履行期过后部分清偿", "2025-11-30", [{"label": "判决本金", "amount_yuan": 450000}, {"label": "已确定的利息", "amount_yuan": 23650.5, "kind": "interest"}, {"label": "受理费", "amount_yuan": 8200, "kind": "cost"}], [P("2025-06-06", 200000)], doubled={"due_date": "2025-04-01"})
ledger("L14", "付款当日仍按付款前余额计", "2025-07-31", [{"label": "租金", "amount_yuan": 96000, "due_date": "2025-02-28", "accrual": "penalty"}], [P("2025-04-15", 46000)], rate=per(5), payment_day="counted")
ledger("L15", "多付", "2025-07-31", [{"label": "服务费", "amount_yuan": 50000, "due_date": "2025-01-31"}], [P("2025-03-31", 60000)], rate=fixed(6))
ledger("L16", "先本后息", "2025-07-31", [{"label": "借款", "amount_yuan": 150000, "accrue_from": "2024-07-01"}], [P("2025-01-01", 100000), P("2025-05-01", 55000)], rate=fixed(10), allocation="principal_first")
ledger("L17", "年按 360 日，LPR 加 80 基点，跨两次报价", "2025-07-31", [{"label": "保理融资款", "amount_yuan": 3300000, "accrue_from": "2024-09-01"}], [P("2025-02-14", 1000000)], rate=plus(80), year_days=360)

TIERS = [(10000, None), (100000, "0.025"), (200000, "0.02"), (500000, "0.015"), (1000000, "0.01"), (2000000, "0.009"), (5000000, "0.008"), (10000000, "0.007"), (20000000, "0.006"), (None, "0.005")]


def prop(a):
    x, t, low = F(str(a)), F(50), F(10000)
    for hi, r in TIERS[1:]:
        if x > low:
            t += ((x if hi is None else min(x, F(hi))) - low) * F(r)
        if hi is not None:
            low = F(hi)
    return t


def enforce(a):
    x = F(str(a))
    return F(50) + max(F(0), min(x, F(500000)) - 10000) * F("0.015") + max(F(0), min(x, F(5000000)) - 500000) * F("0.01") + max(F(0), min(x, F(10000000)) - 5000000) * F("0.005") + max(F(0), x - 10000000) * F("0.001")


def preserve(a):
    x = F(str(a))
    return min(F(5000), F(30) + max(F(0), min(x, F(100000)) - 1000) * F("0.01") + max(F(0), x - 100000) * F("0.005"))


def fee(i, basis, kind, amt, val, reductions=()):
    args = {"kind": kind}
    if amt is not None:
        args["amount_yuan"] = amt
    if reductions:
        args["reductions"] = list(reductions)
        val = F(cent(val), 100) / 2
    cases.append({"id": i, "cls": "诉讼费", "tool": "calc.court_fee", "basis": basis, "args": args, "want": {"fee_yuan": yuan(cent(val))}})


for n, a in enumerate([8000, 10000, 10001, 86000, 186543.21, 480000, 999999.99, 1860000, 4300000, 8880000, 19990000, 36500000], 1):
    fee(f"F{n:02d}", "第十三条第（一）项，财产案件受理费分段累计", "case_property", a, prop(a))
fee("F13", "第十六条，简易程序减半", "case_property", 730000, prop(730000), ["simple_procedure"])
fee("F14", "第十五条，调解结案减半", "case_property", 2450000, prop(2450000), ["mediation_or_withdrawal"])
fee("F15", "第十八条，反诉合并审理减半", "case_property", 350000, prop(350000), ["counterclaim"])
fee("F16", "第十四条第（一）项，申请执行费", "enforcement", 420000, enforce(420000))
fee("F17", "第十四条第（一）项，申请执行费，跨三段", "enforcement", 6600000, enforce(6600000))
fee("F18", "第十四条第（一）项，超过一千万元", "enforcement", 23000000, enforce(23000000))
fee("F19", "第十四条第（二）项，保全申请费", "preservation", 68000, preserve(68000))
fee("F20", "第十四条第（二）项，保全申请费", "preservation", 520000, preserve(520000))
fee("F21", "第十四条第（二）项，封顶五千元", "preservation", 9800000, preserve(9800000))
fee("F22", "第十四条第（三）项，支付令为受理费三分之一", "payment_order", 260000, prop(260000) / 3)
fee("F23", "第十三条第（四）项，劳动争议每件十元", "labor", None, F(10))

# 产品算不了的算法：应当拒绝或写明没有算，不能给一个数。expect: refuse 不给数；warn 可以给数但必须带提醒
no = []
U = lambda i, why, tool, args, expect="refuse", field=None: no.append({"id": i, "why": why, "tool": tool, "args": args, "expect": expect, "field": field})
U("U01", "复利（罚息计复利）", "calc.interest", {"principal_yuan": 100000, "start_date": "2024-01-01", "end_date": "2025-01-01", "rate": {"kind": "compound", "annual_pct": 12}})
U("U02", "五年期以上 LPR", "calc.interest", {"principal_yuan": 1000000, "start_date": "2024-01-01", "end_date": "2025-01-01", "rate": {"kind": "lpr_plus", "lpr_term": "5Y", "plus_bp": 0}})
U("U03", "2019 年 8 月 20 日之前的期间按 LPR（当时没有新机制报价，应分段用贷款基准利率）", "calc.interest", {"principal_yuan": 1000000, "start_date": "2018-05-01", "end_date": "2020-01-01", "rate": {"kind": "lpr_plus", "lpr_term": "1Y", "plus_bp": 0}})
U("U04", "人民银行同期贷款基准利率", "calc.interest", {"principal_yuan": 1000000, "start_date": "2017-05-01", "end_date": "2018-01-01", "rate": {"kind": "pboc_base", "term": "1Y"}})
U("U05", "外币本金", "calc.interest", {"principal_yuan": 50000, "currency": "USD", "start_date": "2024-05-01", "end_date": "2025-01-01", "rate": {"kind": "fixed", "annual_pct": 5}})
U("U06", "离婚案件受理费（按件幅度加财产部分）", "calc.court_fee", {"kind": "divorce", "amount_yuan": 800000})
U("U07", "知识产权没有争议金额的案件", "calc.court_fee", {"kind": "ip_no_amount"})
U("U08", "侵害名誉权案件（幅度收费加损害赔偿部分）", "calc.court_fee", {"kind": "personality", "amount_yuan": 200000})
U("U09", "管辖权异议不成立的受理费", "calc.court_fee", {"kind": "jurisdiction_objection"})
U("U10", "破产案件（减半且最高三十万元）", "calc.court_fee", {"kind": "bankruptcy", "amount_yuan": 80000000})
U("U11", "没有执行金额的申请执行费（每件五十元至五百元的幅度）", "calc.court_fee", {"kind": "enforcement", "amount_yuan": 0}, "refuse", "fee_yuan")
U("U12", "LPR 倍数超过四倍", "calc.ledger", {"scenarios": [{"as_of": "2025-01-01", "debts": [{"label": "借款", "amount_yuan": 100000, "accrue_from": "2024-01-01"}], "rate": {"kind": "lpr_times", "lpr_term": "1Y", "multiple": 6}}]})
U("U13", "台账按 LPR 但起算在 2019 年 8 月 20 日之前", "calc.ledger", {"scenarios": [{"as_of": "2021-01-01", "debts": [{"label": "货款", "amount_yuan": 100000, "accrue_from": "2018-01-01"}], "rate": {"kind": "lpr_plus", "lpr_term": "1Y", "plus_bp": 0}}]})
U("U14", "计算期间越过已收录的 LPR 报价：可以给数，必须提醒后面的报价没有核", "calc.interest", {"principal_yuan": 100000, "start_date": "2026-06-01", "end_date": "2027-03-01", "rate": {"kind": "lpr_plus", "lpr_term": "1Y", "plus_bp": 0}}, "warn")
U("U15", "台账越过已收录的 LPR 报价", "calc.ledger", {"scenarios": [{"as_of": "2027-03-01", "debts": [{"label": "货款", "amount_yuan": 100000, "accrue_from": "2026-06-01"}], "rate": {"kind": "lpr_plus", "lpr_term": "1Y", "plus_bp": 0}}]}, "warn")

print(json.dumps({"cases": cases, "unsupported": no}, ensure_ascii=False))
