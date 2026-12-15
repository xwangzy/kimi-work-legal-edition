/**
 * 一句话认方法（V55 04 §3.2）：首页与事项里的输入框共用，不各写一套。
 * 先看是不是正好说了某个方法的名字，再用一次小调用从清单里挑；连不上、太慢、还不能发给模型时才按本机关键词认。
 */
import { matchIntent } from "../api-home.ts";
import { learnedApi } from "../api-learned.ts";
import { exactCard, exactOwn, intentOptions, ownOptions } from "./intent-options.ts";
import { methodFor, methodIdOf } from "./learned-page.ts";
import { SCENARIOS, suggestScenario, type BusinessLine, type ScenarioCard } from "./scenarios.ts";

export interface Picked {
  card: ScenarioCard;
  method?: { id: string; from: string };
}

/** null = 没有合适的方法，照律师写的做。onMatching：正在问的时候（约 1.5 秒）给界面显示。 */
export async function pickMethod(matterId: string, text: string, line: BusinessLine | null, onMatching: (v: boolean) => void = () => {}): Promise<Picked | null> {
  // 自己的、知识库里的方法：读本机的一份清单，读不到就只认内置的
  const own = await learnedApi.methods().catch(() => ({ mine: [], shared: [] }));
  const mine = (id: string | null): Picked | null => {
    const m = id ? methodFor(own, id) : null;
    return m ? { card: m.card, method: { id: id!, from: m.from } } : null;
  };
  const named = mine(exactOwn(text, own));
  if (named) return named;
  const exact = exactCard(text, line);
  if (exact) return { card: exact };
  if (text.length < 4) return null;
  let card: ScenarioCard | null | undefined;
  onMatching(true);
  try {
    const r = await matchIntent(matterId, text, [...intentOptions(line), ...ownOptions(own)]);
    const hit = mine(methodIdOf(r.id ?? undefined) ?? null);
    if (hit) return hit;
    // 明确说“没有合适的”就照描述交给助手；连不上、太慢、还不能发给模型才退回本机关键词
    card = r.id ? (SCENARIOS.find((c) => c.id === r.id) ?? null) : r.reason === "none" ? null : undefined;
  } catch {
    card = undefined;
  } finally {
    onMatching(false);
  }
  const c = card === undefined ? suggestScenario(text) : card;
  return c ? { card: c } : null;
}
