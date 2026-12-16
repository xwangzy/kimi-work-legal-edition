/** “学到的东西”、办案要点、我的方法与知识库的接口（V55 B3、C3、R-29、R-31）。返回形状以内核 learned-api.ts、library.ts 为准。 */
import { invoke } from "./api.ts";
import type { LearnedChoice, Scope } from "./lib/learned-page.ts";

export type LearnedStatus = "candidate" | "active" | "paused" | "retired";
export type BasisType = "law" | "court" | "client" | "judgment";
export interface MethodStep {
  text: string;
  from: string;
  /** 预览时：这一步里带了当事人等案情，提示改掉 */
  problem?: string | null;
}
export interface MethodBody {
  title: string;
  purpose: string;
  base_skill: string | null;
  steps: MethodStep[];
  checks: string[];
  version?: number;
}
interface ItemBase {
  item_id: string;
  status: LearnedStatus;
  scope: Scope;
  source_matter_id: string | null;
  source_title: { title: string; lifecycle: string } | null;
  source_state: "none" | "ok" | "gone" | "left";
  /** 文字里认出的来源事项当事人：改掉之前不会用到别的事项 */
  source_names: string[];
  uses: number;
  reverts: number;
  pause_reason: string | null;
  library_matter_id: string | null;
  library_item_id: string | null;
  created_at: string;
  updated_at: string;
}
export interface StyleItem extends ItemBase {
  kind: "style";
  tier: "format" | "wording";
  body: { text: string; from?: string; to?: string };
}
export interface PointItem extends ItemBase {
  kind: "point";
  tier: null;
  body: { text: string; basis: string | null; basis_type: BasisType };
}
export interface MethodItem extends ItemBase {
  kind: "method";
  tier: null;
  body: MethodBody & { version: number };
  base_title?: string | null;
  /** 底版在存下之后升级过 */
  base_moved?: { from: string; to: string } | null;
}
export type LearnedItem = StyleItem | PointItem | MethodItem;

export interface UsedIn {
  matter_id: string;
  matter_title: string;
  run_id: string;
  at: string;
  artifacts: { artifact_version_id: string; filename: string; status: string }[];
}
export interface Origin {
  matter_id: string;
  matter_title: string;
  artifact_version_id: string | null;
  filename: string | null;
  n: number;
  at: string;
  edits: { before: string; after: string }[];
}
export interface PickedItem {
  item_id: string;
  kind: "style" | "point";
  text: string;
  basis?: string | null;
  basis_type?: BasisType;
  from_library?: string;
}
export interface ForRun {
  use: PickedItem[];
  ask: { item_id: string; kind: "style" | "point"; text: string; source_title: string | null; members: string[]; reason: "members" | "source_gone" }[];
  blocked: { item_id: string; text: string }[];
  instructions: { id: string; text: string }[];
}
export interface UsedView {
  styles: number;
  points: number;
  mine: boolean;
  by?: string;
  by_name?: string | null;
  hidden?: number;
  /** 本人：每条与影响的段落；能签发的人：只有文字 */
  items: { item_id?: string; kind: "style" | "point"; text: string; blocks?: string[]; source_title?: { title: string } | null; library?: string; library_name?: string; status?: LearnedStatus }[];
  /** own：本人的方法；false = 知识库里的。 */
  method?: { item_id: string; title: string; own: boolean } | null;
}

export interface SharedMethod {
  item_id: string;
  body: MethodBody;
  scope: Scope;
  library: { matter_id: string; name: string; scope: "team" | "firm" };
  version: string;
  must: boolean;
  base_title: string | null;
  base_moved?: { from: string; to: string } | null;
}
export interface MethodDraft extends MethodBody {
  from_run_id: string | null;
  source_matter_id: string | null;
  scope: Scope;
  steps: MethodStep[];
  problem: string | null;
}

export interface LibraryVersion {
  submission: string;
  content: { text?: string; basis?: string | null; basis_type?: BasisType } & Partial<MethodBody>;
  scope: Scope;
  note: string | null;
  /** 来源事项编号；null = 提交人说不来自任何在办案件 */
  source?: string | null;
  by: string;
  at: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decided_by: string | null;
  decided_at: string | null;
  decided_note: string | null;
}
export interface LibraryEntry {
  entry_id: string;
  type: "point" | "method";
  current: LibraryVersion | null;
  must: boolean;
  retired: boolean;
  versions: LibraryVersion[];
}
export interface LibraryView {
  matter_id: string;
  name: string;
  scope: "team" | "firm";
  my_role: string | null;
  can_approve: boolean;
  can_must: boolean;
  entries: LibraryEntry[];
  members: { user_id: string; name: string; role: string; can_approve: boolean }[];
  me: string;
  names: Record<string, string>;
}
export type LibraryLite = Omit<LibraryView, "entries" | "members" | "me" | "names">;

export const learnedApi = {
  list: () => invoke<{ items: LearnedItem[]; libraries: LibraryLite[] }>("learned.list", {}),
  setStatus: (item_id: string, status: "active" | "paused" | "retired") => invoke<{ item: LearnedItem; used_in: UsedIn[] }>("learned.set_status", { item_id, status }),
  pauseStyles: (paused: boolean) => invoke<{ changed: number }>("learned.pause_styles", { paused }),
  keepStyle: (item_id: string, onlyHere: boolean) => invoke<{ kept: "matter" | "always"; item?: LearnedItem }>("learned.keep_style", { item_id, ...(onlyHere ? { only_here: true } : {}) }),
  setStyleScope: (item_id: string, scope: Scope) => invoke<{ kept: "always" }>("learned.keep_style", { item_id, scope }),
  savePoint: (p: { item_id?: string; text: string; basis: string; basis_type: BasisType; scope: Scope; source_matter_id?: string | null; no_source?: boolean }) => invoke<{ item: PointItem }>("learned.save_point", p),
  draftPoint: (matter_id: string, text: string) => invoke<{ text: string; rewritten: boolean; scope: Scope; problem: string | null }>("learned.draft_point", { matter_id, text }),
  draftMethod: (run_id: string) => invoke<MethodDraft>("learned.draft_method", { run_id }),
  saveMethod: (p: MethodBody & { item_id?: string; scope: Scope; from_run_id?: string | null; source_matter_id?: string | null }) => invoke<{ item: MethodItem }>("learned.save_method", { ...p }),
  methods: () => invoke<{ mine: MethodItem[]; shared: SharedMethod[] }>("learned.methods", {}),
  forRun: (matter_id: string, p: { skill?: string; output?: string; goal?: string }) => invoke<ForRun>("learned.for_run", { matter_id, ...p }),
  usedIn: (item_id: string) => invoke<{ used_in: UsedIn[] }>("learned.used_in", { item_id }),
  origin: (item_id: string) => invoke<{ origins: Origin[] }>("learned.origin", { item_id }),
  fromMatter: (matter_id: string) => invoke<{ items: LearnedItem[] }>("learned.from_matter", { matter_id }),
  ofRun: (run_id: string) => invoke<UsedView>("learned.of_run", { run_id }),
  ofArtifact: (artifact_version_id: string) => invoke<UsedView>("learned.of_artifact", { artifact_version_id }),
};

export const libraryApi = {
  list: () => invoke<{ libraries: LibraryView[] }>("library.list", {}),
  create: (name: string, scope: "team" | "firm") => invoke<LibraryView>("library.create", { name, scope }),
  submit: (matter_id: string, item_id: string, note: string) => invoke<{ entry_id: string }>("library.submit", { matter_id, item_id, ...(note ? { note } : {}) }),
  decide: (matter_id: string, p: { entry_id: string; submission?: string; action: "approve" | "reject" | "retire"; must?: boolean; note?: string }) => invoke<LibraryView>("library.decide", { matter_id, ...p }),
  copy: (entry_id: string) => invoke<{ item: MethodItem }>("library.copy", { entry_id }),
};

export type { LearnedChoice };
