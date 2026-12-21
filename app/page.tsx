"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ClaimImport from "./components/claim-import";
import { ApprovedClaimOptions, type ApprovedClaimOption } from "./components/approved-claim-options";
import { grassOverlapClip } from "./components/grass-overlap";
import IvyPrompt from "./components/ivy-prompt";
import ClaimProductSelect, { CLAIM_PRODUCTS } from "./components/claim-product-select";
import WorkshopClaimReview, { IvyRecommendedClaim } from "./components/workshop-claim-review";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  Beaker,
  CheckCircle2,
  Clock,
  ChevronDown,
  FileCheck2,
  FileText,
  Leaf,
  Layers3,
  LoaderCircle,
  MessageSquare,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import GlassEvidenceFolder from "./components/glass-evidence-folder";
import EvidenceChainPanel from "./components/evidence-chain-panel";
import ReviewPackageForm from "./components/review-package-form";
import { PRODUCT_REGISTRY, productCategory } from "../product-registry";
import { resolveVariety } from "../conventional-food";
import { parseAuditReady } from "./components/audit-ready";
import ClaimPipeline from "./components/claim-pipeline";
import RecentClaimsSidebar from "./components/recent-claims-sidebar";
import SubmissionClaimButton from "./components/submission-claim-button";
import { ClaimsGuide, WorkspaceNavigation, type WorkspaceTab } from "./components/workspace-navigation";
import { addSubmissionClaims, auditAvailabilityWarnings, claimFacts, marketingContext, parseDiscussionVariations, parseDualTrack, parseStudySources, readableAuditReport, reportField, splitStudySources, toggleSubmissionClaim, type DualTrack, type StudySourceDisplay } from "./components/dossier-utils";
import type { LabelNutrient } from "../supplement-nutrients";
import { detectProductMismatch, type ProductMention } from "./components/product-mismatch";

type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
  workshoppedClaim?: string;
  studySources?: StudySourceDisplay[];
  optionKey?: string;
  approvedOptions?: ApprovedClaimOption[];
  productMismatch?: ProductMention;
};

type ClaimStatus = "pending" | "processing" | "completed" | "failed";

type ClaimThread = {
  id: string;
  topic_title: string | null;
  proposed_claim: string;
  product: string | null;
  dual_track: DualTrack | null;
  target_tier: string | null;
  supporting_study: string | null;
  work_email: string | null;
  created_by_email: string | null;
  user_id: string | null;
  status: ClaimStatus;
  ai_evaluation: string | null;
  created_at: string;
};

type ClaimChatMessage = {
  id: string;
  submission_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  created_at: string;
};

type RdEvidenceType = "Clinical Study" | "Ingredient Research" | "Product & Lab Testing";

type RdUploadResult = {
  evidenceId: string;
  chunksStored: number;
  summary: string;
  webViewLink: string;
  driveUploadWarning?: string;
};

type RdCatalogSyncResult = {
  syncedRows: number;
  chunksSynced: number;
  graphNodesSynced: number;
  graphEdgesSynced: number;
};

const CLAIM_THREAD_COLUMNS = "id, user_id, topic_title, proposed_claim, product, dual_track, target_tier, supporting_study, work_email, created_by_email, status, ai_evaluation, created_at";
const CLAIM_CATEGORIES = ["Whole Health System", "Fruits & Veggies", "Fiber & Spice", "Guiltless Snacks"] as const;
const RD_EVIDENCE_TYPES: RdEvidenceType[] = ["Clinical Study", "Ingredient Research", "Product & Lab Testing"];
const RD_DEFAULT_AUTHOR_SOURCE = "Academic Studies / Internal Research Team";
const RECENT_THREAD_STORAGE_KEY = "claims-portal:recent-chats";
const MAX_RECENT_THREADS = 10;
const INITIAL_CHAT_MESSAGE: ChatMessage = {
  role: "assistant",
  content: "Hi, I’m Ivy—I’ll help workshop the wording and find supporting studies to strengthen your product benefit or draft claim.",
};

// Each claim belongs to exactly one product folder; legacy claims without a product fall back to the original default line.
function productFolder(product: string | null): typeof CLAIM_CATEGORIES[number] {
  const registered = product && Object.hasOwn(PRODUCT_REGISTRY, product) ? PRODUCT_REGISTRY[product].catalogFolder : null;
  if (registered && CLAIM_CATEGORIES.some((category) => category === registered)) return registered as typeof CLAIM_CATEGORIES[number];
  const value = (product ?? "").trim().toLowerCase();
  if (value.includes("whole health")) return "Whole Health System";
  if (value.includes("fiber") || value.includes("spice")) return "Fiber & Spice";
  if (value.includes("guiltless") || value.includes("snack")) return "Guiltless Snacks";
  return "Fruits & Veggies";
}

function formatEmailName(email: string | undefined): string {
  return (email ?? "").split("@")[0].split(/[._-]+/).filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function displayName(user: { email?: string; user_metadata?: Record<string, unknown> } | null | undefined): string {
  const meta = user?.user_metadata;
  const name = typeof meta?.full_name === "string" && meta.full_name.trim() ? meta.full_name : typeof meta?.name === "string" ? meta.name : "";
  return name.trim() || formatEmailName(user?.email);
}

function claimTopicTitle(claim: string): string {
  const words = claim.trim().split(/\s+/).slice(0, 4);
  const title = words.join(" ").replace(/[.,;:!?]+$/, "");
  return title.length > 36 ? `${title.slice(0, 33).trimEnd()}...` : title;
}

function supportingStudyNotes(supportingStudy: string | null): string {
  return (supportingStudy ?? "")
    .split(/\n\s*\n/)
    .filter((block) => !/^\s*Study:[\s\S]*\nSource:\s*https?:\/\//i.test(block))
    .join("\n\n")
    .replace(/https?:\/\/[^\s<>"')]+/g, "")
    .trim();
}

function parseChatStudySources(value: unknown): StudySourceDisplay[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.url !== "string" || typeof item.title !== "string") return [];
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      return [];
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];
    return [{
      url: url.toString(),
      title: item.title,
      authoritativeScore: typeof item.authoritativeScore === "number"
        && Number.isFinite(item.authoritativeScore)
        ? item.authoritativeScore
        : null,
      evidenceId: typeof item.evidenceId === "string" ? item.evidenceId : null,
    }];
  });
}

function parseClaimThread(value: unknown): ClaimThread | null {
  if (!isRecord(value)
    || typeof value.id !== "string"
    || typeof value.proposed_claim !== "string"
    || typeof value.created_at !== "string"
    || (value.status !== "pending" && value.status !== "processing" && value.status !== "completed" && value.status !== "failed")) {
    return null;
  }
  return {
    id: value.id,
    topic_title: typeof value.topic_title === "string" ? value.topic_title : null,
    proposed_claim: value.proposed_claim,
    product: typeof value.product === "string" ? value.product : null,
    dual_track: parseDualTrack(value.dual_track),
    target_tier: typeof value.target_tier === "string" ? value.target_tier : null,
    supporting_study: typeof value.supporting_study === "string" ? value.supporting_study : null,
    work_email: typeof value.work_email === "string" ? value.work_email : null,
    created_by_email: typeof value.created_by_email === "string" ? value.created_by_email.toLowerCase() : null,
    user_id: typeof value.user_id === "string" ? value.user_id : null,
    status: value.status,
    ai_evaluation: typeof value.ai_evaluation === "string" ? value.ai_evaluation : null,
    created_at: value.created_at,
  };
}

function parseClaimChatMessage(value: unknown): ClaimChatMessage | null {
  if (!isRecord(value)
    || typeof value.id !== "string"
    || typeof value.submission_id !== "string"
    || typeof value.content !== "string"
    || typeof value.created_at !== "string"
    || (value.role !== "user" && value.role !== "assistant" && value.role !== "system")) {
    return null;
  }
  return {
    id: value.id,
    submission_id: value.submission_id,
    role: value.role,
    content: value.content,
    created_at: value.created_at,
  };
}

function upsertClaimThread(threads: ClaimThread[], thread: ClaimThread): ClaimThread[] {
  return [thread, ...threads.filter((item) => item.id !== thread.id)]
    .sort((left, right) => right.created_at.localeCompare(left.created_at));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function localDateInputValue(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabase: SupabaseClient | null = supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

type CatalogMatch = { id: string; item_code: string; path_type: string; status: string; package_code: string; copy: string | null; disclaimer: string | null; can_view: boolean };

function parseCatalogMatches(value: unknown): CatalogMatch[] {
  if (!value || typeof value !== "object" || !("matches" in value) || !Array.isArray(value.matches)) return [];
  return value.matches.flatMap((entry: unknown): CatalogMatch[] => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    return typeof row.id === "string" && typeof row.item_code === "string" && typeof row.path_type === "string" && typeof row.status === "string" && typeof row.package_code === "string"
      ? [{ id: row.id, item_code: row.item_code, path_type: row.path_type, status: row.status, package_code: row.package_code,
        copy: typeof row.copy === "string" ? row.copy : null, disclaimer: typeof row.disclaimer === "string" ? row.disclaimer : null, can_view: row.can_view === true }] : [];
  });
}

async function authenticatedHeaders(): Promise<Record<string, string>> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error("Sign in with an authorized Google account first.");
  return { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}` };
}

async function verifiedHeaders(): Promise<Record<string, string>> {
  const headers = await authenticatedHeaders();
  const result = await fetch("/api/prototype/identity", { headers });
  const payload: unknown = await result.json();
  if (!result.ok || !isRecord(payload) || typeof payload.email !== "string") {
    throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "Could not verify your reviewer identity.");
  }
  return headers;
}

async function findApprovedOptions(product: string, copy: string, variety: string | null, existing: string[]): Promise<ApprovedClaimOption[]> {
  const response = await fetch("/api/approved-claim-options", { method: "POST", headers: await authenticatedHeaders(),
    body: JSON.stringify({ product, copy: copy.slice(0, 500), variety }) });
  const body: unknown = await response.json();
  if (!response.ok || !isRecord(body) || !Array.isArray(body.matches)) {
    throw new Error(isRecord(body) && typeof body.error === "string" ? body.error : "Approved claim options could not be loaded.");
  }
  const normalize = (value: string) => value.toLowerCase().trim().replace(/[\s.,;:!?'"()]+$/g, "");
  const shown = new Set(existing.map(normalize));
  return body.matches.flatMap((item: unknown): ApprovedClaimOption[] => {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.copy !== "string"
      || (item.path_type !== "Path A" && item.path_type !== "Path C")
      || (item.source !== "pipeline" && item.source !== "legacy_approved")
      || !(item.approved_channels === null || Array.isArray(item.approved_channels) && item.approved_channels.every((channel: unknown) => typeof channel === "string"))
      || shown.has(normalize(item.copy))) return [];
    shown.add(normalize(item.copy));
    return [{ id: item.id, copy: item.copy, path_type: item.path_type, source: item.source, approved_channels: item.approved_channels }];
  });
}

export default function MarketingWorkspace() {
  const [started, setStarted] = useState(false);
  const [search, setSearch] = useState("");
  const [claimFilter, setClaimFilter] = useState("All claims");
  const [openFolder, setOpenFolder] = useState("");
  const [pathFilter, setPathFilter] = useState<"all" | "A" | "C">("all");
  const [claim, setClaim] = useState("");
  const [ivyLoadedClaim, setIvyLoadedClaim] = useState<string | null>(null);
  const [claimHandoffPulse, setClaimHandoffPulse] = useState(0);
  const [claimHandoffScroll, setClaimHandoffScroll] = useState(0);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([INITIAL_CHAT_MESSAGE]);
  const [firstMarketingMessage, setFirstMarketingMessage] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [claimStudySearching, setClaimStudySearching] = useState(false);
  const [filedBanner, setFiledBanner] = useState<{ id: string; copy: string } | null>(null);
  const [filedClaim, setFiledClaim] = useState<{ id: string; copy: string; product: string; status: ClaimStatus } | null>(null);
  const [claimProduct, setClaimProduct] = useState<string>("Whole Health System");
  const [claimThreads, setClaimThreads] = useState<ClaimThread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [recentThreadIds, setRecentThreadIds] = useState<string[]>([]);
  const [recentThreadsInitialized, setRecentThreadsInitialized] = useState(false);
  const [recentSidebarOpen, setRecentSidebarOpen] = useState(true);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("workshop");
  const [activeThreadId, setActiveThreadId] = useState("main");
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [pipelineItemId, setPipelineItemId] = useState<string | undefined>();
  const [catalogMatches, setCatalogMatches] = useState<CatalogMatch[]>([]);
  const [catalogDismissed, setCatalogDismissed] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [pipelineView, setPipelineView] = useState<"board" | "queue">("board");
  const [reviewAccess, setReviewAccess] = useState(false);
  const [teams, setTeams] = useState<string[]>([]);
  const [teamsLoaded, setTeamsLoaded] = useState(false);
  const isAdmin = teams.includes("Admin");
  const [authChecked, setAuthChecked] = useState(false);
  const alertsAccess = teams.some((team) => team === "Admin" || team === "R&D" || team === "Compliance");
  const rdAccess = teams.some((team) => team === "Admin" || team === "R&D");
  const [selectedClaimId, setSelectedClaimId] = useState("");
  const [submissionCarts, setSubmissionCarts] = useState<Record<string, string[]>>({});
  const [labelNutrients, setLabelNutrients] = useState<{ submissionId: string; nutrients: LabelNutrient[] } | null>(null);
  const receiveLabelNutrients = useCallback((submissionId: string, nutrients: LabelNutrient[]) => setLabelNutrients({ submissionId, nutrients }), []);
  const [unreadThreadIds, setUnreadThreadIds] = useState<Set<string>>(new Set());
  const [threadMessages, setThreadMessages] = useState<ClaimChatMessage[]>([]);
  const [threadApprovedOptions, setThreadApprovedOptions] = useState<Record<string, ApprovedClaimOption[]>>({});
  const [threadInput, setThreadInput] = useState("");
  const [threadSending, setThreadSending] = useState(false);
  const [ivyExpanded, setIvyExpanded] = useState(false);
  const [rdPortalOpen, setRdPortalOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [signedInEmail, setSignedInEmail] = useState("");
  const [signedInName, setSignedInName] = useState("");
  const [signedInUserId, setSignedInUserId] = useState("");
  const [rdStudyTitle, setRdStudyTitle] = useState("");
  const [rdProductIngredient, setRdProductIngredient] = useState("");
  const [rdEvidenceType, setRdEvidenceType] = useState<RdEvidenceType>("Clinical Study");
  const [rdAuthorSource, setRdAuthorSource] = useState(RD_DEFAULT_AUTHOR_SOURCE);
  const [rdPublicationDate, setRdPublicationDate] = useState(localDateInputValue);
  const [rdStudyText, setRdStudyText] = useState("");
  const [rdFileName, setRdFileName] = useState("");
  const [rdFileBase64, setRdFileBase64] = useState("");
  const [rdFileMimeType, setRdFileMimeType] = useState("");
  const [rdUploading, setRdUploading] = useState(false);
  const [rdResult, setRdResult] = useState<RdUploadResult | null>(null);
  const [rdError, setRdError] = useState("");
  const [rdCatalogSyncing, setRdCatalogSyncing] = useState(false);
  const [rdCatalogSyncResult, setRdCatalogSyncResult] = useState<RdCatalogSyncResult | null>(null);
  const [rdCatalogSyncError, setRdCatalogSyncError] = useState("");
  const [rdDragOver, setRdDragOver] = useState(false);
  const claimThreadsRef = useRef<ClaimThread[]>([]);
  const signedInUserIdRef = useRef("");
  const activeThreadIdRef = useRef("main");
  const workspaceTabRef = useRef<WorkspaceTab>("workshop");
  const pipelineOpenRef = useRef(false);
  const workspaceTabsRef = useRef<HTMLDivElement>(null);
  const recentListRef = useRef<HTMLDivElement>(null);
  const ivyPanelRef = useRef<HTMLDivElement>(null);
  const ivyPromptButtonRef = useRef<HTMLButtonElement>(null);
  const workshopCardRef = useRef<HTMLElement>(null);
  const claimReviewRef = useRef<HTMLDivElement>(null);
  const draftedClaimsCardRef = useRef<HTMLElement>(null);
  const workshopGrassRef = useRef<HTMLDivElement>(null);
  const draftedClaimsGrassRef = useRef<HTMLDivElement>(null);
  const titleAttemptedRef = useRef("");
  const unreadThreadIdsRef = useRef(new Set<string>());
  const rdFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!filedBanner) return;
    const timer = window.setTimeout(() => setFiledBanner(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [filedBanner]);

  useEffect(() => {
    if (filedClaim && recentSidebarOpen && recentListRef.current) recentListRef.current.scrollTop = 0;
  }, [filedClaim, recentSidebarOpen]);

  useEffect(() => {
    if (!claimHandoffScroll) return;
    claimReviewRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "center",
    });
  }, [claimHandoffScroll]);

  // Clip the viewport-fixed meadow fringe to each card's lower edge as it scrolls.
  useEffect(() => {
    if (!started || pipelineOpen || workspaceTab !== "workshop" || !signedInEmail) return;
    const pairs = [
      [workshopCardRef.current, workshopGrassRef.current],
      [draftedClaimsCardRef.current, draftedClaimsGrassRef.current],
    ] as const;
    let frame = 0;
    const update = () => {
      frame = 0;
      for (const [card, grass] of pairs) {
        if (!card || !grass) continue;
        grass.style.clipPath = grassOverlapClip(card.getBoundingClientRect(), grass.getBoundingClientRect());
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    for (const [card] of pairs) if (card) observer?.observe(card);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("transitionend", schedule);
    schedule();
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionend", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [started, pipelineOpen, workspaceTab, signedInEmail]);

  useEffect(() => {
    pipelineOpenRef.current = pipelineOpen;
  }, [pipelineOpen]);

  useEffect(() => {
    if (!ivyExpanded) return;
    const panel = ivyPanelRef.current;
    if (!panel) return;
    panel.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    panel.querySelector("textarea")?.focus({ preventScroll: true });
  }, [ivyExpanded]);

  function resetRdStudyForm() {
    setRdStudyTitle("");
    setRdProductIngredient("");
    setRdEvidenceType("Clinical Study");
    setRdAuthorSource(RD_DEFAULT_AUTHOR_SOURCE);
    setRdPublicationDate(localDateInputValue());
    setRdStudyText("");
    setRdFileName("");
    setRdFileBase64("");
    setRdFileMimeType("");
    setRdResult(null);
    setRdError("");
    setRdDragOver(false);
    if (rdFileInputRef.current) rdFileInputRef.current.value = "";
  }

  async function selectRdFile(file: File) {
    try {
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (!extension || !["pdf", "txt", "md"].includes(extension)) {
        setRdError("Choose a PDF, TXT, or Markdown study file.");
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        setRdError("PDF files must be 12 MB or smaller.");
        return;
      }
      setRdError("");
      setRdResult(null);
      setRdFileName(file.name);
      if (extension !== "pdf") {
        setRdFileBase64("");
        setRdFileMimeType("");
        setRdStudyText(await file.text());
        return;
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000) {
        const end = Math.min(index + 0x8000, bytes.length);
        for (let byteIndex = index; byteIndex < end; byteIndex += 1) {
          binary += String.fromCharCode(bytes[byteIndex]);
        }
      }
      setRdStudyText("");
      setRdFileBase64(btoa(binary));
      setRdFileMimeType("application/pdf");
    } catch (error) {
      setRdError(error instanceof Error ? `Could not read the selected study file: ${error.message}` : "Could not read the selected study file.");
      setRdFileName("");
      setRdFileBase64("");
      setRdFileMimeType("");
    }
  }

  async function submitRdStudy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRdError("");
    setRdResult(null);
    setRdUploading(true);
    try {
      const response = await fetch("/api/rd-upload", {
        method: "POST",
        headers: await authenticatedHeaders(),
        body: JSON.stringify({
          studyTitle: rdStudyTitle,
          productIngredient: rdProductIngredient,
          evidenceType: rdEvidenceType,
          authorSource: rdAuthorSource,
          publicationDate: rdPublicationDate,
          studyText: rdStudyText,
          ...(rdFileBase64 ? {
            fileBase64: rdFileBase64,
            fileMimeType: rdFileMimeType,
            fileName: rdFileName,
          } : {}),
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok || !isRecord(payload) || payload.ok !== true
        || typeof payload.evidenceId !== "string"
        || typeof payload.chunksStored !== "number"
        || typeof payload.summary !== "string"
        || typeof payload.webViewLink !== "string") {
        const message = isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "The Academic Studies study could not be uploaded.";
        throw new Error(message);
      }
      setRdResult({
        evidenceId: payload.evidenceId,
        chunksStored: payload.chunksStored,
        summary: payload.summary,
        webViewLink: payload.webViewLink,
        ...(typeof payload.driveUploadWarning === "string"
          ? { driveUploadWarning: payload.driveUploadWarning }
          : {}),
      });
    } catch (error) {
      setRdError(error instanceof Error ? error.message : "The Academic Studies study could not be uploaded.");
    } finally {
      setRdUploading(false);
    }
  }

  async function syncEvidenceCatalog() {
    setRdCatalogSyncing(true);
    setRdCatalogSyncError("");
    setRdCatalogSyncResult(null);
    try {
      const response = await fetch("/api/sync-catalog", { method: "POST", headers: await authenticatedHeaders() });
      const payload: unknown = await response.json();
      if (!response.ok || !isRecord(payload) || payload.ok !== true
        || typeof payload.syncedRows !== "number"
        || typeof payload.chunksSynced !== "number"
        || typeof payload.graphNodesSynced !== "number"
        || typeof payload.graphEdgesSynced !== "number") {
        const message = isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "The Evidence Catalog could not be synced.";
        throw new Error(message);
      }
      const result = {
        syncedRows: payload.syncedRows,
        chunksSynced: payload.chunksSynced,
        graphNodesSynced: payload.graphNodesSynced,
        graphEdgesSynced: payload.graphEdgesSynced,
      };
      setRdCatalogSyncResult(result);
      toast.success(`${result.syncedRows} Evidence Catalog ${result.syncedRows === 1 ? "study" : "studies"} synced to Supabase.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The Evidence Catalog could not be synced.";
      setRdCatalogSyncError(message);
      toast.error("Could not sync Evidence Catalog", { description: message });
    } finally {
      setRdCatalogSyncing(false);
    }
  }

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    function setSessionUser(user: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null | undefined) {
      const id = user?.id || "";
      if (id !== signedInUserIdRef.current) {
        signedInUserIdRef.current = id;
        claimThreadsRef.current = [];
        activeThreadIdRef.current = "main";
        unreadThreadIdsRef.current = new Set();
        setClaimThreads([]);
        setRecentThreadIds([]);
        setFiledClaim(null);
        setRecentThreadsInitialized(false);
        setSelectedClaimId("");
        setActiveThreadId("main");
        setUnreadThreadIds(new Set());
        setThreadMessages([]);
        setSubmissionCarts({});
        setTeams([]);
        setTeamsLoaded(false);
        setThreadsLoading(Boolean(id));
      }
      setSignedInUserId(id);
      setSignedInEmail(user?.email || "");
      setSignedInName(displayName(user));
      setAuthChecked(true);
    }
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) toast.error("Could not read the Google session", { description: error.message });
      setSessionUser(data.session?.user);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setSessionUser(session?.user));
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    setReviewAccess(false);
    setTeams([]);
    setTeamsLoaded(false);
    if (!signedInEmail) return;
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/claim-pipeline?teams=1", { headers: await authenticatedHeaders() });
        const body: unknown = await response.json();
        if (!response.ok || !isRecord(body) || !Array.isArray(body.teams)) throw new Error("Could not verify workspace permissions.");
        const found = body.teams.filter((team): team is string => typeof team === "string");
        if (active) setTeams(found);
        if (active) setReviewAccess(found.some((team) => team === "R&D" || team === "Compliance" || team === "IA" || team === "Admin"));
      } catch (error) {
        if (active) toast.error("Could not verify workspace permissions", { description: error instanceof Error ? error.message : "Only your drafts will be shown." });
      } finally {
        if (active) setTeamsLoaded(true);
      }
    })();
    return () => { active = false; };
  }, [signedInEmail, signedInUserId]);

  const catalogText = (claim.trim() || chatInput.trim()).slice(0, 600);
  const catalogVariety = productCategory(claimProduct) === "conventional_food"
    ? resolveVariety(catalogQuery, ...chatMessages.filter((message) => message.role === "user").map((message) => message.content).reverse()) : null;
  useEffect(() => {
    setCatalogMatches([]);
    if (!signedInEmail || catalogQuery.length < 8 || !claimProduct) return;
    let active = true;
    void (async () => {
      try {
        const response = await fetch(`/api/claim-pipeline?match=1&sku=${encodeURIComponent(claimProduct)}&q=${encodeURIComponent(catalogQuery)}${catalogVariety ? `&variety=${encodeURIComponent(catalogVariety)}` : ""}`, { headers: await authenticatedHeaders() });
        if (response.ok && active) setCatalogMatches(parseCatalogMatches(await response.json()));
      } catch { /* the duplicate check is advisory */ }
    })();
    return () => { active = false; };
  }, [signedInEmail, catalogQuery, claimProduct, catalogVariety]);

  async function toggleGoogleSignIn() {
    if (!supabase) {
      toast.error("Supabase is not configured.");
      return;
    }
    if (signedInEmail) {
      const { error } = await supabase.auth.signOut();
      if (error) toast.error("Could not sign out", { description: error.message });
    } else {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}${window.location.pathname}` },
      });
      if (error) toast.error("Could not sign in", { description: error.message });
    }
  }

  useEffect(() => {
    if (threadsLoading || recentThreadsInitialized || !signedInUserId) return;

    try {
      const saved = window.localStorage.getItem(`${RECENT_THREAD_STORAGE_KEY}:${signedInUserId}`);
      if (saved === null) {
        setRecentThreadIds((current) => Array.from(new Set([...current, ...claimThreads.map((thread) => thread.id)])).slice(0, MAX_RECENT_THREADS));
      } else {
        const parsed: unknown = JSON.parse(saved);
        if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string")) {
          throw new Error("Recent chat history has an invalid format.");
        }
        const availableIds = new Set(claimThreads.map((thread) => thread.id));
        setRecentThreadIds((current) => Array.from(new Set([...current, ...parsed.filter((id: string) => availableIds.has(id))])).slice(0, MAX_RECENT_THREADS));
      }
    } catch (error) {
      toast.error("Could not load recent chats", {
        description: error instanceof Error ? error.message : "Recent chat history is unavailable.",
      });
      setRecentThreadIds((current) => Array.from(new Set([...current, ...claimThreads.map((thread) => thread.id)])).slice(0, MAX_RECENT_THREADS));
    }
    setRecentThreadsInitialized(true);
  }, [claimThreads, recentThreadsInitialized, threadsLoading, signedInUserId]);

  useEffect(() => {
    if (!recentThreadsInitialized || !signedInUserId) return;
    try {
      window.localStorage.setItem(`${RECENT_THREAD_STORAGE_KEY}:${signedInUserId}`, JSON.stringify(recentThreadIds));
    } catch (error) {
      toast.error("Could not save recent chats", {
        description: error instanceof Error ? error.message : "Recent chat history is unavailable.",
      });
    }
  }, [recentThreadIds, recentThreadsInitialized, signedInUserId]);

  useEffect(() => {
    if (!supabase) {
      setThreadsLoading(false);
      return;
    }
    if (!signedInUserId || !signedInEmail || !teamsLoaded) return;

    const client = supabase;
    const ownerEmail = signedInEmail.trim().toLowerCase();
    let active = true;
    let refreshing = false;
    function notifyCompletedTransition(thread: ClaimThread, previous?: ClaimThread) {
      if (thread.status !== "completed" || previous?.status === "completed") return;
      if ((activeThreadIdRef.current !== thread.id || workspaceTabRef.current !== "dossier" || pipelineOpenRef.current)
        && !unreadThreadIdsRef.current.has(thread.id)) {
        const nextUnread = new Set(unreadThreadIdsRef.current);
        nextUnread.add(thread.id);
        unreadThreadIdsRef.current = nextUnread;
        setUnreadThreadIds(nextUnread);
      }
      toast.success(`Analysis complete: ${thread.topic_title || "Claim audit"}`);
    }
    const channel = client
      .channel("claim-submissions-lifecycle")
      .on("postgres_changes", { event: "*", schema: "public", table: "claim_submissions" }, (payload) => {
        if (!active) return;
        if (payload.eventType === "DELETE") return;
        const thread = parseClaimThread(payload.new);
        if (!thread || (!isAdmin && thread.created_by_email?.trim().toLowerCase() !== ownerEmail)) return;

        const previous = claimThreadsRef.current.find((item) => item.id === thread.id);
        const nextThreads = upsertClaimThread(claimThreadsRef.current, thread);
        claimThreadsRef.current = nextThreads;
        setClaimThreads(nextThreads);
        if (!previous) {
          setRecentThreadIds((current) => [thread.id, ...current.filter((id) => id !== thread.id)].slice(0, MAX_RECENT_THREADS));
        }

        if (payload.eventType === "UPDATE") notifyCompletedTransition(thread, previous);
      })
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          toast.error("Live claim updates are unavailable", { description: "Refresh to check for audit updates." });
        }
      });

    async function loadClaimThreads(initialLoad = false) {
      if (refreshing) return;
      refreshing = true;
      const threadsAtStart = new Map(claimThreadsRef.current.map((thread) => [thread.id, thread]));
      try {
        const loaded: ClaimThread[] = [];
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
          let query = client.from("claim_submissions").select(CLAIM_THREAD_COLUMNS)
            .order("created_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + pageSize - 1);
          if (!isAdmin) query = query.eq("created_by_email", ownerEmail);
          const { data, error } = await query;
          if (!active) return;
          if (error) {
            if (initialLoad) {
              setThreadsLoading(false);
              toast.error("Could not load drafted claims", { description: error.message });
            } else {
              console.error("Could not refresh drafted claims.", error);
            }
            return;
          }
          loaded.push(...(data ?? []).map(parseClaimThread).filter((thread): thread is ClaimThread =>
            thread !== null && (isAdmin || thread.created_by_email?.trim().toLowerCase() === ownerEmail)));
          if (!data || data.length < pageSize) break;
        }
        if (!initialLoad) {
          for (const thread of loaded) {
            const previous = claimThreadsRef.current.find((item) => item.id === thread.id);
            notifyCompletedTransition(thread, previous);
          }
        }
        const nextThreads = claimThreadsRef.current.reduce((threads, thread) =>
          threadsAtStart.get(thread.id) !== thread ? upsertClaimThread(threads, thread) : threads, loaded);
        claimThreadsRef.current = nextThreads;
        setClaimThreads(nextThreads);
        setThreadsLoading(false);
      } finally {
        refreshing = false;
      }
    }
    void loadClaimThreads(true);

    const refreshInterval = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadClaimThreads();
    }, 5_000);
    const refreshOnVisible = () => {
      if (document.visibilityState === "visible") void loadClaimThreads();
    };
    document.addEventListener("visibilitychange", refreshOnVisible);

    return () => {
      active = false;
      window.clearInterval(refreshInterval);
      document.removeEventListener("visibilitychange", refreshOnVisible);
      void client.removeChannel(channel);
    };
  }, [signedInUserId, signedInEmail, teamsLoaded, isAdmin]);

  useEffect(() => {
    if (!supabase || activeThreadId === "main") {
      setThreadMessages([]);
      return;
    }

    const client = supabase;
    let active = true;
    const threadId = activeThreadId;
    const channel = client
      .channel(`claim-chat-${threadId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "claim_chat_messages",
        filter: `submission_id=eq.${threadId}`,
      }, (payload) => {
        if (!active) return;
        const message = parseClaimChatMessage(payload.new);
        if (!message) return;
        setThreadMessages((previous) => previous.some((item) => item.id === message.id)
          ? previous
          : [...previous, message].sort((left, right) => left.created_at.localeCompare(right.created_at)));
      })
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          toast.error("Live claim discussion updates are unavailable");
        }
      });

    async function loadThreadMessages() {
      const { data, error } = await client
        .from("claim_chat_messages")
        .select("id, submission_id, role, content, created_at")
        .eq("submission_id", threadId)
        .order("created_at", { ascending: true });
      if (!active) return;
      if (error) {
        toast.error("Could not load claim discussion", { description: error.message });
        return;
      }
      const loaded = (data ?? []).map(parseClaimChatMessage).filter((message): message is ClaimChatMessage => message !== null);
      setThreadMessages((current) => {
        const merged = new Map(loaded.map((message) => [message.id, message]));
        current.forEach((message) => {
          if (message.submission_id === threadId) merged.set(message.id, message);
        });
        return Array.from(merged.values()).sort((left, right) => left.created_at.localeCompare(right.created_at));
      });
    }
    void loadThreadMessages();

    return () => {
      active = false;
      void client.removeChannel(channel);
    };
  }, [activeThreadId]);

  const visibleClaims = useMemo(() => claimThreads.filter((thread) => {
    const matchesText = `${thread.topic_title ?? ""} ${thread.proposed_claim} ${thread.supporting_study ?? ""}`.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = claimFilter === "All claims" || productFolder(thread.product) === claimFilter;
    const matchesPath = pathFilter === "all"
      || (pathFilter === "A" ? Boolean(thread.dual_track?.path_a.copy) : Boolean(thread.dual_track?.path_c.copy));
    return matchesText && matchesCategory && matchesPath;
  }), [claimThreads, search, claimFilter, pathFilter]);

  const groupedClaims = useMemo(() => CLAIM_CATEGORIES.map((category) => [
    category,
    visibleClaims.filter((thread) => productFolder(thread.product) === category),
  ] as const), [visibleClaims]);
  const claimFilterOptions = ["All claims", ...CLAIM_CATEGORIES];
  const recentThreads = recentThreadIds
    .map((id) => claimThreads.find((thread) => thread.id === id))
    .filter((thread): thread is ClaimThread => thread !== undefined);
  const currentFiledClaim = filedClaim && filedClaim.product === claimProduct
    && filedClaim.copy === claim.trim().replace(/\s+/g, " ") ? filedClaim : null;
  const filedStatus = currentFiledClaim
    ? claimThreads.find((thread) => thread.id === currentFiledClaim.id)?.status ?? currentFiledClaim.status : undefined;
  const savedSelectedClaim = claimThreads.find((thread) => thread.id === selectedClaimId);
  const selectedClaim = savedSelectedClaim?.dual_track && !savedSelectedClaim.dual_track.supplement_nutrients?.length
    && labelNutrients?.submissionId === savedSelectedClaim.id && labelNutrients.nutrients.length
    ? { ...savedSelectedClaim, dual_track: { ...savedSelectedClaim.dual_track, supplement_nutrients: labelNutrients.nutrients } }
    : savedSelectedClaim;
  const selectedFacts = claimFacts(selectedClaim?.dual_track ?? null)
    ?? (labelNutrients && labelNutrients.submissionId === selectedClaim?.id && labelNutrients.nutrients.length ? { nutrients: labelNutrients.nutrients } : null);
  const selectedSubmissionClaims = submissionCarts[selectedClaimId] ?? [];
  const toggleCartClaim = (copy: string) => setSubmissionCarts((current) => ({
    ...current, [selectedClaimId]: toggleSubmissionClaim(current[selectedClaimId] ?? [], copy),
  }));
  const addCartClaims = (copies: string[]) => setSubmissionCarts((current) => ({
    ...current, [selectedClaimId]: addSubmissionClaims(current[selectedClaimId] ?? [], copies),
  }));
  const removeCartClaims = (copies: string[]) => setSubmissionCarts((current) => ({
    ...current, [selectedClaimId]: (current[selectedClaimId] ?? []).filter((copy) => !copies.includes(copy)),
  }));
  const selectedPathA = selectedClaim?.dual_track?.path_a.copy;
  const selectedPathATitle = selectedClaim?.dual_track?.path_a_title;
  useEffect(() => {
    if (!selectedClaimId || selectedClaim?.status !== "completed" || !selectedPathA || selectedPathATitle) {
      titleAttemptedRef.current = "";
      return;
    }
    if (titleAttemptedRef.current === selectedClaimId) return;
    titleAttemptedRef.current = selectedClaimId;
    const submissionId = selectedClaimId;
    void (async () => {
      try {
        const response = await fetch("/api/claim-title", {
          method: "POST",
          headers: await authenticatedHeaders(),
          body: JSON.stringify({ submissionId }),
        });
        const payload: unknown = await response.json();
        if (!response.ok || !isRecord(payload) || typeof payload.title !== "string" || !payload.title.trim()) {
          throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "The title service returned an invalid response.");
        }
        const title = payload.title;
        const current = claimThreadsRef.current.find((thread) => thread.id === submissionId);
        if (!current?.dual_track || current.dual_track.path_a.copy !== selectedPathA) return;
        const nextThreads = upsertClaimThread(claimThreadsRef.current, {
          ...current, topic_title: title, dual_track: { ...current.dual_track, path_a_title: title },
        });
        claimThreadsRef.current = nextThreads;
        setClaimThreads(nextThreads);
      } catch (error) {
        toast.error("Could not update the dossier title", {
          description: error instanceof Error ? error.message : "Reopen the dossier to try again.",
        });
      }
    })();
  }, [selectedClaimId, selectedClaim?.status, selectedPathA, selectedPathATitle]);
  const selectedClaimStudySources = selectedClaim
    ? parseStudySources(selectedClaim.supporting_study, selectedClaim.ai_evaluation)
    : [];
  const { featured: featuredStudies, remaining: otherStudySources } = splitStudySources(selectedClaimStudySources);
  const renderStudySource = (study: StudySourceDisplay) => <div className="fd-study-source" key={study.url}>
    <a href={study.url} target="_blank" rel="noreferrer">{study.title}</a>
    <span>Authoritative score: {study.authoritativeScore === null ? "Not available" : study.authoritativeScore.toFixed(2)}</span>
    {study.design && <span>AI-extracted, unverified: {study.design} · n: {study.sampleSize} · Dose: {study.dose} · Form: {study.form || "Not specified"} · Tested: {study.testedIngredients} · Outcomes: {study.outcomes}</span>}
  </div>;
  const selectedClaimStudyNotes = selectedClaim ? supportingStudyNotes(selectedClaim.supporting_study) : "";
  const selectedClaimRisk = reportField(selectedClaim?.ai_evaluation ?? "", ["Substantiation Risk", "Regulatory risk", "Risk level"]);
  const selectedClaimWarnings = auditAvailabilityWarnings(selectedClaim?.ai_evaluation ?? "");
  const pendingClaimCount = claimThreads.filter((thread) => thread.status === "pending" || thread.status === "processing").length;

  function trackClaimThread(thread: ClaimThread) {
    const nextThreads = upsertClaimThread(claimThreadsRef.current, thread);
    claimThreadsRef.current = nextThreads;
    setClaimThreads(nextThreads);
    setRecentThreadIds((current) => [thread.id, ...current.filter((id) => id !== thread.id)].slice(0, MAX_RECENT_THREADS));
  }

  function clearUnread(threadId: string) {
    if (!unreadThreadIdsRef.current.has(threadId)) return;
    const nextUnread = new Set(unreadThreadIdsRef.current);
    nextUnread.delete(threadId);
    unreadThreadIdsRef.current = nextUnread;
    setUnreadThreadIds(nextUnread);
  }

  function changeWorkspaceTab(tab: WorkspaceTab) {
    workspaceTabRef.current = tab;
    setWorkspaceTab(tab);
    if (tab === "dossier") clearUnread(activeThreadIdRef.current);
  }

  function selectThread(threadId: string) {
    setPipelineOpen(false);
    const changed = activeThreadIdRef.current !== threadId;
    activeThreadIdRef.current = threadId;
    setActiveThreadId(threadId);
    setSelectedClaimId(threadId === "main" ? "" : threadId);
    if (threadId !== "main") {
      setRecentThreadIds((current) => [threadId, ...current.filter((id) => id !== threadId)].slice(0, MAX_RECENT_THREADS));
    }
    if (changed) {
      setThreadMessages([]);
      setThreadInput("");
      setIvyExpanded(false);
    }
    if (threadId !== "main") {
      changeWorkspaceTab("dossier");
      workspaceTabsRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }
  }

  // Already-approved wording needs no study search: stage it in a completed dossier and go straight to Review and Submit.
  async function checkOutApprovedClaim(copy: string) {
    const approvedCopy = copy.trim();
    if (!supabase || !approvedCopy || approvedCopy.length > 180 || !CLAIM_PRODUCTS.some((product) => product === claimProduct) || claimStudySearching) return;
    setClaimStudySearching(true);
    try {
      await verifiedHeaders();
      const context = marketingContext(chatMessages);
      const variety = claimProduct === "Guiltless Snacks" ? resolveVariety(approvedCopy, context ?? "") : null;
      const why = "Company-approved wording already on file; no new study search was run.";
      const { data, error } = await supabase.from("claim_submissions").insert({
        proposed_claim: approvedCopy, product: claimProduct, topic_title: claimTopicTitle(approvedCopy), target_tier: "T2",
        supporting_study: null, work_email: null, user_id: signedInUserId, created_by_email: signedInEmail.trim().toLowerCase(), status: "completed",
        dual_track: { path_c: { copy: approvedCopy, why }, path_a: { copy: approvedCopy, why }, general_sources: [], general_search_status: "not_requested",
          pre_approved: true, path_c_status: "available", selected_track: "path_c", path_a_title: claimTopicTitle(approvedCopy),
          ...(context ? { marketing_context: context } : {}), ...(variety ? { conventional_variety: variety } : {}) },
      }).select(CLAIM_THREAD_COLUMNS).single();
      const thread = error ? null : parseClaimThread(data);
      if (error || !thread) {
        toast.error("The approved claim could not be opened", { description: error?.message ?? "Please try again." });
        return;
      }
      if (signedInUserIdRef.current !== signedInUserId) return;
      trackClaimThread(thread);
      setSubmissionCarts((current) => ({ ...current, [thread.id]: addSubmissionClaims(current[thread.id] ?? [], [approvedCopy]) }));
      selectThread(thread.id);
      toast.success("Approved claim staged", { description: "Choose channels and send the submission form." });
    } catch (error) {
      toast.error("The approved claim could not be opened", { description: error instanceof Error ? error.message : "Check your connection and try again." });
    } finally {
      setClaimStudySearching(false);
    }
  }

  async function sendChatTurn(messageText: string) {
    const content = messageText.trim();
    if (!content || chatLoading) return;
    if (!claimProduct) {
      toast.error("Select a product before workshopping a claim.");
      return;
    }
    const productMismatch = detectProductMismatch(content, claimProduct);

    const userMessage: ChatMessage = { role: "user", content, ...(productMismatch ? { productMismatch } : {}) };
    const conversation = [...chatMessages.slice(-19), userMessage];
    setChatMessages(conversation);
    setChatInput("");
    setChatLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: await authenticatedHeaders(),
        body: JSON.stringify({
          messages: conversation.map((message) => ({
            role: message.role,
            content: message.workshoppedClaim
              ? `${message.content}\n[AUDIT_READY: ${message.workshoppedClaim}]`
              : message.content,
          })),
          workshopProduct: claimProduct,
        }),
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The chat service returned an unreadable response.");
      }

      if (!isRecord(payload)) {
        throw new Error("The chat service returned an invalid response.");
      }
      if (!response.ok) {
        throw new Error(typeof payload.error === "string" ? payload.error : "The chat request failed.");
      }
      if (typeof payload.reply !== "string") {
        throw new Error("The chat service did not return a reply.");
      }

      const reply = payload.reply.trim();
      const auditReady = parseAuditReady(reply);
      const strippedContent = auditReady ? auditReady.body : reply;
      const replyWorkshoppedClaim = typeof payload.workshoppedClaim === "string"
        && payload.workshoppedClaim.trim().length <= 180
        ? payload.workshoppedClaim.trim()
        : auditReady?.claim;
      const assistantContent = strippedContent;
      const studySources = parseChatStudySources(payload.studySources);
      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: assistantContent || "This claim is ready to prepare for review.",
        optionKey: crypto.randomUUID(),
        ...(replyWorkshoppedClaim ? { workshoppedClaim: replyWorkshoppedClaim } : {}),
        ...(studySources.length > 0 ? { studySources } : {}),
        ...(productMismatch ? { productMismatch } : {}),
      };
      if (replyWorkshoppedClaim) {
        setClaim(replyWorkshoppedClaim);
        setIvyLoadedClaim(replyWorkshoppedClaim);
        setClaimHandoffPulse((pulse) => pulse + 1);
      }
      setFirstMarketingMessage((first) => first || content);
      setChatMessages([...conversation, assistantMessage].slice(-20));
      const optionKey = assistantMessage.optionKey;
      const matchCopy = replyWorkshoppedClaim;
      if (optionKey && matchCopy) void findApprovedOptions(claimProduct, matchCopy, resolveVariety(content, matchCopy), [replyWorkshoppedClaim || assistantContent])
        .then((options) => setChatMessages((current) => current.map((item) => item.optionKey === optionKey ? { ...item, approvedOptions: options } : item)))
        .catch((error) => console.warn("Optional approved claim lookup failed.", error));
    } catch (error) {
      setChatMessages(chatMessages);
      setChatInput(content);
      toast.error("Could not get a chat reply", {
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setChatLoading(false);
    }
  }

  async function sendChatMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await sendChatTurn(chatInput);
  }

  const switchMismatchedProduct = (mismatch: ProductMention) => {
    setClaimProduct(mismatch.detectedProduct);
    setChatInput(mismatch.sourceText);
    setIvyLoadedClaim(null);
    toast.info(`Switched to ${mismatch.detectedProduct}`, {
      description: "Your prompt is ready in the message box. Send it again to use the selected product rules.",
    });
    requestAnimationFrame(() => document.getElementById("claim-chat-input")?.focus());
  };

  async function findStudiesForClaim() {
    const proposedClaim = claim.trim().replace(/\s+/g, " ");
    if (!supabase) {
      toast.error("Connect Supabase before searching for studies.");
      return;
    }
    if (!proposedClaim || proposedClaim.length > 180) {
      toast.error("The proposed claim must contain 1-180 characters before searching.");
      return;
    }
    if (!CLAIM_PRODUCTS.some((product) => product === claimProduct)) {
      toast.error("Select the product before searching for studies.");
      return;
    }
    if (claimStudySearching) return;

    setClaimStudySearching(true);
    try {
      await verifiedHeaders();
      const contextMessages = firstMarketingMessage && !chatMessages.some((message) => message.role === "user" && message.content === firstMarketingMessage)
        ? [{ role: "user", content: firstMarketingMessage }, ...chatMessages] : chatMessages;
      const originalMarketingContext = marketingContext(contextMessages);
      const { data, error } = await supabase
        .from("claim_submissions")
        .insert({
          proposed_claim: proposedClaim,
          product: claimProduct,
          dual_track: originalMarketingContext ? { marketing_context: originalMarketingContext } : null,
          topic_title: claimTopicTitle(proposedClaim),
          target_tier: "T2",
          supporting_study: null,
          work_email: null,
          user_id: signedInUserId,
          created_by_email: signedInEmail.trim().toLowerCase(),
          status: "pending",
        })
        .select(CLAIM_THREAD_COLUMNS)
        .single();
      if (error) {
        toast.error("The study search could not be started", { description: error.message });
        return;
      }

      setIvyLoadedClaim((loaded) => loaded === claim ? null : loaded);
      const newThread = parseClaimThread(data);
      if (!newThread) {
        toast.error("The study search was submitted, but its status could not be read. Refresh the workspace.");
        return;
      }
      if (signedInUserIdRef.current !== signedInUserId) return;
      const currentThread = claimThreadsRef.current.find((thread) => thread.id === newThread.id) ?? newThread;
      trackClaimThread(currentThread);
      setFiledClaim({ id: newThread.id, copy: proposedClaim, product: claimProduct, status: currentThread.status });
      setRecentSidebarOpen(true);
      setFiledBanner({ id: newThread.id, copy: proposedClaim });
      toast.success("Claim filed", {
        description: "Follow its processing status in Recent claims.",
      });
    } catch (error) {
      toast.error("The study search could not be started", {
        description: error instanceof Error ? error.message : "Check your connection and try again.",
      });
    } finally {
      setClaimStudySearching(false);
    }
  }

  async function sendThreadMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await sendThreadTurn(threadInput, true);
  }

  async function sendThreadTurn(message: string, fromComposer = false) {
    const submissionId = activeThreadIdRef.current;
    const content = message.trim();
    if (!content || !supabase || submissionId === "main" || threadSending) return;

    let headers: Record<string, string>;
    try {
      headers = await verifiedHeaders();
    } catch (error) {
      toast.error("Could not send your message", { description: error instanceof Error ? error.message : "Sign in first." });
      return;
    }
    if (fromComposer) setThreadInput("");
    setThreadSending(true);
    const { data, error } = await supabase
      .from("claim_chat_messages")
      .insert({ submission_id: submissionId, role: "user", content })
      .select("id, submission_id, role, content, created_at")
      .single();
    if (error) {
      if (fromComposer) setThreadInput(content);
      setThreadSending(false);
      toast.error("Your discussion message could not be saved", { description: error.message });
      return;
    }

    const savedUserMessage = parseClaimChatMessage(data);
    if (savedUserMessage && activeThreadIdRef.current === submissionId) {
      setThreadMessages((previous) => previous.some((item) => item.id === savedUserMessage.id)
        ? previous
        : [...previous, savedUserMessage].sort((left, right) => left.created_at.localeCompare(right.created_at)));
    }

    try {
      const previousMessages: ChatMessage[] = threadMessages
        .filter((message) => message.role === "user" || message.role === "assistant")
        .slice(-4)
        .map(({ role, content: messageContent }) => ({ role, content: messageContent.slice(-1000) }));
      const response = await fetch("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          messages: [...previousMessages, { role: "user", content }],
          submissionId,
        }),
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The chat service returned an unreadable response.");
      }
      if (!isRecord(payload) || typeof payload.reply !== "string") {
        throw new Error(isRecord(payload) && typeof payload.error === "string" ? payload.error : "The chat service did not return a reply.");
      }
      if (!response.ok) {
        throw new Error(typeof payload.error === "string" ? payload.error : "The chat request failed.");
      }

      const assistantContent = payload.reply.replace(/\s*\[AUDIT_READ(?:Y|INESS)?:\s*[^\]]+\]\s*$/, "").trim();
      if (!assistantContent) return;
      const { data: assistantData, error: assistantError } = await supabase
        .from("claim_chat_messages")
        .insert({ submission_id: submissionId, role: "assistant", content: assistantContent })
        .select("id, submission_id, role, content, created_at")
        .single();
      if (assistantError) {
        toast.error("The reply was generated but could not be saved", { description: assistantError.message });
        return;
      }
      const savedAssistantMessage = parseClaimChatMessage(assistantData);
      if (savedAssistantMessage && activeThreadIdRef.current === submissionId) {
        setThreadMessages((previous) => previous.some((item) => item.id === savedAssistantMessage.id)
          ? previous
          : [...previous, savedAssistantMessage].sort((left, right) => left.created_at.localeCompare(right.created_at)));
        const options = parseDiscussionVariations(assistantContent, productCategory(selectedClaim?.product), selectedFacts).variations;
        const matchCopy = options[0]?.copy;
        if (selectedClaim?.product && matchCopy) void findApprovedOptions(selectedClaim.product, matchCopy,
          resolveVariety(selectedClaim.proposed_claim, assistantContent), options.map((option) => option.copy))
          .then((matches) => {
            if (activeThreadIdRef.current === submissionId) setThreadApprovedOptions((current) => ({ ...current, [savedAssistantMessage.id]: matches }));
          })
          .catch((error) => console.warn("Optional approved claim lookup failed.", error));
      }
    } catch (error) {
      toast.error("Could not generate a claim discussion reply", {
        description: error instanceof Error ? error.message : "The user message was saved; try again for a reply.",
      });
    } finally {
      setThreadSending(false);
    }
  }

  if (!supabase || !authChecked || !signedInEmail) {
    return (
      <main className="fd-signin">
        <header className="fd-signin-nav">
          <span className="fd-signin-logo"><span className="fd-signin-logo-mark"><Leaf aria-hidden="true" /></span>Claims Portal</span>
        </header>
        <div className="fd-signin-center">
          <div className="fd-signin-frame">
            <section className="fd-signin-card" aria-labelledby="signin-heading">
              <div className="fd-brand-mark"><Leaf aria-hidden="true" /></div>
              <h1 id="signin-heading">Claims Portal</h1>
              <p>{!supabase ? "Supabase is not configured." : !authChecked ? "Checking your session…" : "Sign in with your Google Workspace account to continue."}</p>
              {supabase && authChecked && <button type="button" onClick={() => void toggleGoogleSignIn()}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                  <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
                  <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
                  <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
                </svg>
                <span>Sign in with Google</span>
              </button>}
            </section>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className={`fd-workspace${started ? " is-started" : ""}`}>
      <div className={`workspace-stage${started ? " is-started" : ""}${workspaceTab === "guide" && !pipelineOpen ? " is-guide" : ""}`}>
        <div className="stage-sky" aria-hidden="true" />
        <div className="stage-grass" aria-hidden="true" />
        <svg width="0" height="0" aria-hidden="true" focusable="false">
          <filter id="stage-grass-fringe" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feMorphology in="SourceAlpha" operator="erode" radius="6" result="interior" />
            <feComposite in="SourceAlpha" in2="interior" operator="out" result="fringe" />
            <feComposite in="SourceGraphic" in2="fringe" operator="in" />
          </filter>
        </svg>
        <div ref={workshopGrassRef} className={`stage-grass-fringe${started && !pipelineOpen && workspaceTab === "workshop" ? " is-visible" : ""}`} aria-hidden="true" />
        <div ref={draftedClaimsGrassRef} className={`stage-grass-fringe${started && !pipelineOpen && workspaceTab === "workshop" ? " is-visible" : ""}`} aria-hidden="true" />
      <header className="stage-nav">
        <button type="button" className="stage-brand" onClick={() => { setStarted(false); window.scrollTo({ top: 0, behavior: "auto" }); }} aria-label="Return to Claims Portal home"><span><Leaf aria-hidden="true" /></span><span className="stage-brand-text"><strong>Claims Portal</strong><small>Ivy Evergreen</small></span></button>
        <nav className="stage-switcher" aria-label="Workspace navigation">
          <button type="button" className={started && !pipelineOpen && workspaceTab !== "guide" ? "is-active" : ""} onClick={() => { setPipelineOpen(false); changeWorkspaceTab("workshop"); setStarted(true); }} aria-current={started && !pipelineOpen && workspaceTab !== "guide" ? "page" : undefined}>Workspace</button>
          <button type="button" className={started && pipelineOpen && pipelineView === "board" ? "is-active" : ""} onClick={() => { setPipelineItemId(undefined); setPipelineView("board"); setPipelineOpen(true); setStarted(true); }} aria-current={started && pipelineOpen && pipelineView === "board" ? "page" : undefined}>Claims Pipeline</button>
          {reviewAccess && <button type="button" className={started && pipelineOpen && pipelineView === "queue" ? "is-active" : ""} onClick={() => { setPipelineItemId(undefined); setPipelineView("queue"); setPipelineOpen(true); setStarted(true); }} aria-current={started && pipelineOpen && pipelineView === "queue" ? "page" : undefined}>Review Queue</button>}
        </nav>
        <button className="stage-account" type="button" onClick={() => void toggleGoogleSignIn()} title={signedInEmail}>
          <span className="stage-account-avatar">{(signedInName || signedInEmail).charAt(0).toUpperCase()}</span><span className="stage-account-name">{signedInName || signedInEmail}</span><span>Sign out</span>
        </button>
      </header>

        <section className="stage-intro" aria-labelledby="stage-heading">
          <div className="stage-intro-content">
            <span className="stage-badge" aria-hidden={started}><Sparkles aria-hidden="true" /> Powered by Ivy AI</span>
            <h1 id="stage-heading">
              <span>Good claims start</span>
              <span>with good evidence.</span>
            </h1>
            <button type="button" className="stage-start" inert={started} aria-hidden={started} onClick={() => { setPipelineOpen(false); changeWorkspaceTab("workshop"); setStarted(true); }}>Start working <span aria-hidden="true">↗</span></button>
          </div>
          <div className="stage-preview" aria-hidden="true">
            <div><small>Claims Drafted</small><strong>{threadsLoading ? "—" : claimThreads.length.toString().padStart(2, "0")}</strong><span>drafted</span></div>
            <div><small>Background reviews</small><strong>{pendingClaimCount ? `${pendingClaimCount} running` : "In motion"}</strong><span>while you work</span></div>
          </div>
        </section>
      </div>

        <div className="stage-workspace" inert={!started} aria-hidden={!started}>
      {!pipelineOpen && (workspaceTab === "dossier" || workspaceTab === "guide") && <div ref={workspaceTabsRef} className="fd-workspace-tabs-slot">
        <WorkspaceNavigation active={workspaceTab} onChange={changeWorkspaceTab} />
      </div>}
      <main className="fd-main">
        {pipelineOpen ? <ClaimPipeline key={`${pipelineView}-${pipelineItemId ?? ""}`} initialItemId={pipelineItemId} view={reviewAccess ? pipelineView : "board"} headers={authenticatedHeaders} onClose={() => { setPipelineOpen(false); setPipelineItemId(undefined); }} /> : <>
        {workspaceTab !== "guide" && <div className="fd-topline">
          <div className="fd-breadcrumb"><span>Campaign workspace</span><b>/</b><strong>01</strong></div>
          <div className="fd-user-area">
            {rdAccess && <button className="rd-portal-trigger" type="button" onClick={() => setRdPortalOpen(true)}>
              <Beaker aria-hidden="true" /><span>Academic Studies Portal</span><i>Academic</i>
            </button>}
            {teams.includes("Admin") && <button className="rd-portal-trigger" type="button" onClick={() => setImportOpen(true)}>
              <Upload aria-hidden="true" /><span>Import Claims</span><i>Admin</i>
            </button>}
          </div>
        </div>}

        {filedBanner && <div className="fd-filed-banner" role="status">
          <div><strong>✓ Your claim was filed and is processing</strong>
            <span>Look for “{filedBanner.copy.length > 60 ? `${filedBanner.copy.slice(0, 57).trimEnd()}…` : filedBanner.copy}” in <b>Recent claims</b>. Click it once it shows Analysis complete to review and submit.</span></div>
          <button type="button" onClick={() => {
            setRecentSidebarOpen(true); recentListRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); setFiledBanner(null);
          }}>Show Recent claims</button>
          <button type="button" className="fd-filed-banner-close" aria-label="Close" title="Close" onClick={() => setFiledBanner(null)}>×</button>
        </div>}
        <div className={`fd-shared-grid${recentSidebarOpen ? "" : " is-recent-collapsed"}`} hidden={workspaceTab === "guide"}>
          <RecentClaimsSidebar claims={recentThreads} loading={threadsLoading} maxClaims={MAX_RECENT_THREADS}
            selectedId={workspaceTab === "dossier" ? activeThreadId : "main"} newlyFiledId={filedClaim?.id} listRef={recentListRef}
            unreadIds={unreadThreadIds} isOpen={recentSidebarOpen}
            onToggle={() => setRecentSidebarOpen((open) => !open)} onSelect={selectThread}
            onRemove={(id) => {
              setRecentThreadIds((current) => current.filter((threadId) => threadId !== id));
              setFiledClaim((current) => current?.id === id ? null : current);
            }} />

        <div className="fd-shared-content">
        <div hidden={workspaceTab !== "workshop"}>
        <div className="fd-content-grid">
          <section ref={workshopCardRef} className="fd-panel fd-draft" aria-labelledby="draft-heading">
            {workspaceTab === "workshop" && <div ref={workspaceTabsRef} className="fd-workspace-tabs-slot">
              <WorkspaceNavigation active={workspaceTab} onChange={changeWorkspaceTab} />
            </div>}
            <div className="fd-section-head"><div><h2 id="draft-heading">Workshop a claim</h2><p>Talk through your idea, then prepare a claim for review.</p></div></div>
            <ClaimProductSelect value={claimProduct} disabled={chatLoading || claimStudySearching} onChange={(product) => {
              setClaimProduct(product);
              setClaim(""); setIvyLoadedClaim(null); setFirstMarketingMessage(""); setChatMessages([INITIAL_CHAT_MESSAGE]);
            }} />
            <div className="fd-chat">
              <div className="fd-chat-log" role="log" aria-live="polite" aria-label="Claim workshop conversation">
                {chatMessages.map((message, index) => {
                  const parsed = message.role === "assistant" ? parseAuditReady(message.content) : null;
                  const cardClaim = message.role === "assistant" ? message.workshoppedClaim ?? parsed?.claim : undefined;
                  const body = parsed ? parsed.body : message.content;
                  const isCurrent = Boolean(cardClaim) && ivyLoadedClaim === claim && claim.trim() === cardClaim?.trim();
                  return <div className={`fd-chat-message ${message.role === "user" ? "is-user" : "is-assistant"}`} key={`${index}-${message.role}`}>
                  {message.role === "assistant" && <Sparkles aria-hidden="true" />}
                  {message.role === "assistant" && message.productMismatch && <div className="fd-product-mismatch" role="status">
                    <p>{message.productMismatch.reason === "combo"
                      ? `It looks like you're referencing both Fruits & Veggies and Fiber & Spice, but ${message.productMismatch.selectedProduct} is currently selected.`
                      : `It looks like you're referencing ${message.productMismatch.detectedProduct}, but ${message.productMismatch.selectedProduct} is currently selected.`}</p>
                    <button type="button" onClick={() => switchMismatchedProduct(message.productMismatch!)}>
                      Switch to {message.productMismatch.detectedProduct}
                    </button>
                  </div>}
                  <p>{body}</p>
                  {cardClaim && <IvyRecommendedClaim claim={cardClaim} selected={isCurrent} onUse={(selectedClaim) => {
                      setClaim(selectedClaim); setIvyLoadedClaim(selectedClaim);
                      setClaimHandoffPulse((pulse) => pulse + 1); setClaimHandoffScroll((scroll) => scroll + 1);
                    }} />}
                  {message.approvedOptions && <ApprovedClaimOptions options={message.approvedOptions} onUse={(copy) => void checkOutApprovedClaim(copy)} />}
                  {message.studySources?.map((source) => <a
                    className="fd-chat-source"
                    href={source.url}
                    target="_blank"
                    rel="noreferrer"
                    key={source.url}
                  >
                    {source.evidenceId ? `${source.evidenceId} · ` : ""}{source.title}
                  </a>)}
                </div>;
                })}
                {chatLoading && <div className="fd-chat-message is-assistant" role="status"><Sparkles aria-hidden="true" /><p>Thinking through the claim…</p></div>}
              </div>
              {!chatLoading && chatInput.trim() && detectProductMismatch(chatInput, claimProduct) && (() => {
                const mismatch = detectProductMismatch(chatInput, claimProduct)!;
                return <div className="fd-product-mismatch fd-product-mismatch-live" role="status">
                  <p>{mismatch.reason === "combo"
                    ? `It looks like you're referencing both Fruits & Veggies and Fiber & Spice, but ${claimProduct} is currently selected.`
                    : `It looks like you're referencing ${mismatch.detectedProduct}, but ${claimProduct} is currently selected.`}</p>
                  <button type="button" onClick={() => switchMismatchedProduct(mismatch)}>Switch to {mismatch.detectedProduct}</button>
                </div>;
              })()}
              <form className="fd-chat-compose" onSubmit={(event) => { setCatalogQuery(catalogText); void sendChatMessage(event); }}>
                <label className="fd-sr-only" htmlFor="claim-chat-input">Message Ivy</label>
                <textarea id="claim-chat-input" onBlur={() => setCatalogQuery(catalogText)} value={chatInput} onChange={(event) => setChatInput(event.target.value)} placeholder="Describe the product benefit or claim you want to explore..." maxLength={3000} required />
                <button type="submit" aria-label="Send message" disabled={chatLoading || !chatInput.trim() || !claimProduct}><Send aria-hidden="true" /></button>
              </form>
              <p className="fd-chat-foot">AI brainstorming is not legal advice. Claims need human review.</p>
            </div>
            {catalogMatches.length > 0 && catalogDismissed !== `${claimProduct}|${catalogQuery}` && <div className="fd-catalog-matches" role="status">
              {catalogMatches.map((match) => <div className={`fd-catalog-card${match.status === "approved" ? " is-approved" : ""}`} key={match.id}>
                <strong>{match.status === "approved" ? "Existing Approved Claim Found" : "Already in Review"}: {match.item_code}</strong>
                <span>{match.package_code} · {match.path_type}{match.status === "approved" ? "" : ` · ${match.status.replace(/_/g, " ")}`}</span>
                {match.copy && <blockquote>“{match.copy}”</blockquote>}
                {match.disclaimer && <small>{match.disclaimer}</small>}
                <div>{match.can_view ? <button type="button" onClick={() => { setPipelineItemId(match.id); setPipelineOpen(true); }}>{match.status === "approved" ? "View Dossier" : "Open active review"}</button> : <small>Open it from the pipeline if you have access.</small>}
                  {match.status === "approved" && <button type="button" className="is-secondary" onClick={() => setCatalogDismissed(`${claimProduct}|${catalogQuery}`)}>Generate New Variant Anyway</button>}</div>
              </div>)}
            </div>}
            {claim && detectProductMismatch(claim, claimProduct) && (() => {
              const mismatch = detectProductMismatch(claim, claimProduct)!;
              return <div className="fd-product-mismatch fd-product-mismatch-draft" role="status">
                <p>{mismatch.reason === "combo"
                  ? `It looks like this draft references both Fruits & Veggies and Fiber & Spice, but ${claimProduct} is currently selected.`
                  : `It looks like this draft references ${mismatch.detectedProduct}, but ${claimProduct} is currently selected.`}</p>
                <button type="button" onClick={() => switchMismatchedProduct(mismatch)}>Switch to {mismatch.detectedProduct}</button>
              </div>;
            })()}
            {(claim || (!chatLoading && chatMessages.some((message) => message.role === "user"))) && <WorkshopClaimReview
              claim={claim} ivyLoaded={ivyLoadedClaim !== null && ivyLoadedClaim === claim} searching={claimStudySearching}
              productSelected={Boolean(claimProduct)} pulse={claimHandoffPulse} containerRef={claimReviewRef} filedStatus={filedStatus}
              onChange={(value) => {
                if (!claim.trim() && value.trim()) setClaimHandoffPulse((pulse) => pulse + 1);
                setClaim(value); setIvyLoadedClaim(null);
              }}
              onBlur={() => setCatalogQuery(catalogText)} onFindStudies={() => void findStudiesForClaim()} />}
            <div className="fd-stats-area">
            <section className="fd-stats" aria-label="Workspace overview">
              <div className="fd-stat">
                <div className="fd-metric-label">Claims Drafted <FileCheck2 aria-hidden="true" /></div>
                <div className="fd-metric-line"><span className="fd-metric-value">{threadsLoading ? "—" : claimThreads.length.toString().padStart(2, "0")}</span><span>drafted</span></div>
                <div className="fd-metric-track"><i style={{ width: claimThreads.length ? `${Math.min(claimThreads.length / 10, 1) * 100}%` : "0%" }} /></div>
                <p className="fd-metric-caption">{isAdmin ? "All drafted claims and dossiers" : "Your drafted claims and dossiers"}</p>
              </div>
              <div className="fd-stat fd-stat-featured">
                <div className="fd-metric-label">Background reviews <Activity aria-hidden="true" /></div>
                <div className="fd-featured-line">{pendingClaimCount ? `${pendingClaimCount} running` : "In motion"}</div>
                <div className="fd-activity-bars" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></div>
                <p className="fd-metric-caption">Keep brainstorming while audits run</p>
              </div>
            </section>
            </div>
          </section>
          <div className="scenic-catalog">
          <section ref={draftedClaimsCardRef} className="fd-panel fd-library" aria-labelledby="library-heading">
            <div className="fd-section-head"><div><h2 id="library-heading">Drafted Claims</h2><p>Drafted claims grouped by product line, with live status updates.</p></div><span className="fd-results">{visibleClaims.length} {visibleClaims.length === 1 ? "claim" : "claims"}</span></div>
            <label className="fd-search"><Search aria-hidden="true" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search claims, studies, and reports..." aria-label="Search claims, supporting studies, and reports" /></label>
            <div className="fd-filters" role="group" aria-label="Filter claims by product">
              {claimFilterOptions.map((category) => <button className={claimFilter === category ? "selected" : ""} type="button" key={category} onClick={() => setClaimFilter(category)} aria-pressed={claimFilter === category}>{category}</button>)}
              <span className="fd-path-toggle" role="group" aria-label="Filter by path">{(["all", "A", "C"] as const).map((value) => <button className={pathFilter === value ? "selected" : ""} type="button" key={value} onClick={() => setPathFilter(value)} aria-pressed={pathFilter === value}>{value === "all" ? "Any path" : `Path ${value}`}</button>)}</span>
            </div>
            {threadsLoading && <div className="fd-message">Loading drafted claims…</div>}
            {!threadsLoading && claimThreads.length === 0 && <div className="fd-message">{isAdmin ? "Drafted claims will appear here." : "Your drafted claims will appear here."}</div>}
            {!threadsLoading && claimThreads.length > 0 && visibleClaims.length === 0 && <div className="fd-message">No drafted claims match this search.</div>}
            <div className="fd-folder-grid">
              {!threadsLoading && groupedClaims.filter(([category, categoryClaims]) =>
                (claimFilter === "All claims" || claimFilter === category) && ((!search.trim() && pathFilter === "all") || categoryClaims.length > 0)
              ).map(([category, categoryClaims]) => {
                const isOpen = openFolder === category;
                const files = categoryClaims.map((thread) => ({
                  id: thread.id,
                  title: thread.topic_title || thread.proposed_claim,
                  meta: `${thread.status} · ${thread.target_tier || "No tier"}`,
                  fitScore: thread.status === "completed" ? 1 : 0,
                }));
                return <div className="fd-folder-cell" data-open={isOpen || undefined} key={category}>
                <GlassEvidenceFolder
                  category={category}
                  itemLabel="claim"
                  width={220}
                  files={files}
                  selectedId={selectedClaimId}
                  onSelect={(id) => selectThread(id)}
                  open={isOpen}
                  onOpenChange={(next) => setOpenFolder(next ? category : "")}
                />
              </div>;
              })}
            </div>
          </section>
          </div>
        </div>
        </div>
        <div hidden={workspaceTab !== "dossier"}>
        {!selectedClaim && <section className="fd-panel fd-dossier-empty">
          <h2>No claim selected</h2>
          <p>Choose a claim from your drafts or start a study search to open its dossier.</p>
          <button type="button" onClick={() => changeWorkspaceTab("workshop")}>Back to Workshop</button>
        </section>}
        {selectedClaim && <section className="fd-panel fd-dossier" aria-labelledby="dossier-heading">
          <div className="fd-dossier-header">
            <div><span className="fd-field-label">Review and Submit</span><h3 id="dossier-heading">{selectedClaim.topic_title || "Audited claim"}</h3></div>
            <span className={`fd-status-pill is-${selectedClaim.status}`}>{selectedClaim.status === "pending" || selectedClaim.status === "processing" ? <Clock aria-hidden="true" /> : selectedClaim.status === "failed" ? <AlertCircle aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}{selectedClaim.status}</span>
          </div>
          <div className="fd-dossier-layout">
            <div className="fd-dossier-evidence">
              {alertsAccess && (selectedClaimRisk !== "Not specified in audit report" || selectedClaimWarnings.length > 0 || selectedClaim.status === "failed") && <section className="fd-dossier-alert" aria-label="Review and availability alerts">
                <h4><ShieldAlert aria-hidden="true" /> Review alerts</h4>
                {selectedClaim.status === "failed" && <p>The background audit failed. Check the worker logs before retrying.</p>}
                {selectedClaimRisk !== "Not specified in audit report" && <p><strong>Regulatory risk:</strong> {selectedClaimRisk}</p>}
                {selectedClaimWarnings.map((warning) => <p key={warning}>{warning}</p>)}
              </section>}
              <EvidenceChainPanel key={selectedClaim.id} supabase={supabase} submissionId={selectedClaim.id} claimStatus={selectedClaim.status} dualTrack={selectedClaim.dual_track} product={selectedClaim.product} showTechnical={reviewAccess} onLabelNutrients={receiveLabelNutrients} selectedSubmissionClaims={selectedSubmissionClaims} onToggleSubmissionClaim={toggleCartClaim} headerAction={!ivyExpanded && <div className="fd-ivy-panel">
                <IvyPrompt value={threadInput} onChange={setThreadInput} onOpen={() => setIvyExpanded(true)}
                  onSend={(prompt) => sendThreadTurn(prompt, true)} disabled={threadSending || !supabase || selectedClaim.status !== "completed"}
                  messageCount={threadMessages.length} buttonRef={ivyPromptButtonRef} />
              </div>} />
              <details className="fd-dossier-details">
                <summary>Study and dossier details</summary>
                <dl className="fd-dossier-properties">
                  <div><dt>Category</dt><dd>{productFolder(selectedClaim.product)}{selectedClaim.target_tier ? ` · ${selectedClaim.target_tier}` : ""}</dd></div>
                  <div><dt>Product</dt><dd>{selectedClaim.product || "Not selected (legacy dossier)"}</dd></div>
                  <div><dt>Audited claim copy</dt><dd className="fd-dossier-claim">{selectedClaim.proposed_claim}</dd></div>
                  <div><dt>General Nutritional &amp; Well-Being Evidence (Path C)</dt><dd>
                    {!selectedClaim.dual_track && <span>Not available for this dossier.</span>}
                    {selectedClaim.dual_track && <>
                      <span>Candidate sources for review; relevance and peer-review status are not verified.</span>
                      {[...selectedClaim.dual_track.general_sources]
                        .sort((a, b) => (b.authoritativeScore ?? 0) - (a.authoritativeScore ?? 0))
                        .slice(0, 3).map(renderStudySource)}
                      {selectedClaim.dual_track.general_search_status !== "completed" && <span>General evidence search unavailable; retry the claim audit.</span>}
                      {selectedClaim.dual_track.general_search_status === "completed" && !selectedClaim.dual_track.general_sources.length && <span>No general-evidence sources were saved for this search; see targeted evidence below.</span>}
                    </>}
                  </dd></div>
                  <div><dt>Targeted Structure/Function Evidence (Path A)</dt><dd>
                    {selectedClaimStudyNotes && <p>{selectedClaimStudyNotes}</p>}
                    {selectedClaimStudySources.length === 0 && <span>No supporting study was linked directly.</span>}
                    {featuredStudies.map(renderStudySource)}
                    {!featuredStudies.length && selectedClaimStudySources.length > 0 && <span>No human RCTs identified in the extracted study details; other linked candidate sources are listed below.</span>}
                    {otherStudySources.map(renderStudySource)}
                  </dd></div>
                  <div><dt>AI assessment summary</dt><dd><span>AI-generated, not a source. Verify each study claim against the linked sources above.</span></dd></div>
                  <div><dt>Study design</dt><dd>{reportField(selectedClaim.ai_evaluation ?? "", ["Study design", "Study methodology"])}</dd></div>
                  <div><dt>Sample size (n)</dt><dd>{reportField(selectedClaim.ai_evaluation ?? "", ["Sample size", "Sample size (n)"])}</dd></div>
                  <div><dt>Documented clinical outcomes</dt><dd>{reportField(selectedClaim.ai_evaluation ?? "", ["Documented clinical outcomes", "Clinical outcomes"])}</dd></div>
                  <div><dt>Regulatory risk</dt><dd>{reportField(selectedClaim.ai_evaluation ?? "", ["Substantiation Risk", "Regulatory risk", "Risk level"])}</dd></div>
                  <div><dt>Confidence level</dt><dd>{reportField(selectedClaim.ai_evaluation ?? "", ["Confidence level", "Confidence"])}</dd></div>
                </dl>
              </details>
              {reviewAccess && <details className="fd-dossier-report">
                <summary>Full regulatory assessment</summary>
                {selectedClaim.ai_evaluation
                  ? <p>{readableAuditReport(selectedClaim.ai_evaluation)}</p>
                  : <p className="is-pending">{selectedClaim.status === "failed" ? "The background audit failed. Check the worker logs before retrying." : "The background worker is researching this claim. Findings will appear here when the audit completes."}</p>}
              </details>}
            </div>
            <div className="fd-dossier-actions">
              {selectedClaim.status === "completed"
                ? <ReviewPackageForm key={selectedClaim.id} defaultName={signedInName} defaultDepartment={teams.find((team) => team !== "Admin") ?? ""} submissionId={selectedClaim.id} track={selectedClaim.dual_track} product={selectedClaim.product} storedFacts={selectedFacts} headers={authenticatedHeaders} selectedSubmissionClaims={selectedSubmissionClaims} onRemoveClaim={(copy) => removeCartClaims([copy])} onAddClaims={addCartClaims} onRemoveClaims={removeCartClaims}
                  approvedClaims={threadMessages.flatMap((message) => threadApprovedOptions[message.id] ?? [])}
                  onOpenSharedClaim={(id) => { setPipelineView("board"); setPipelineItemId(id); setPipelineOpen(true); }} onViewPipeline={() => { setPipelineView("board"); setPipelineItemId(undefined); setPipelineOpen(true); }} />
                : <div className="fd-review-package"><h4>Send Submission Form</h4><p>{selectedClaim.status === "failed" ? "The dossier could not be completed. Retry the study search before sending it for review." : "The dossier is still being prepared. Review options will appear here when the results are ready."}</p></div>}
              <div ref={ivyPanelRef} id="ivy-refinement-panel" className="fd-ivy-expanded" hidden={!ivyExpanded}>
                {ivyExpanded && <div className="fd-dossier-chat fd-dossier-chat-is-expanded">
                  <div className="fd-dossier-chat-heading"><h4><MessageSquare aria-hidden="true" /> Refine with Ivy</h4><div className="fd-dossier-chat-actions"><span className="fd-chat-count">{threadMessages.length} {threadMessages.length === 1 ? "message" : "messages"}</span><button type="button" className="fd-chat-minimize" aria-label="Minimize Refine with Ivy" onClick={() => { setIvyExpanded(false); requestAnimationFrame(() => ivyPromptButtonRef.current?.focus()); }}><ChevronDown aria-hidden="true" /></button></div></div>
                  <div className="fd-dossier-chat-log" role="log" aria-live="polite" aria-label="Claim audit discussion">
                    {threadMessages.length === 0 && <p className="fd-thread-empty">Ask the Claims Researcher to clarify a finding or suggest a revision.</p>}
                    {threadMessages.map((message) => {
                      const parsed = message.role === "assistant" ? parseDiscussionVariations(message.content, productCategory(selectedClaim.product), selectedFacts) : null;
                      return <div key={message.id} className={`fd-dossier-message${message.role === "user" ? " is-user" : ""}`}><span>{message.role === "user" ? "You" : "Claims Researcher"}</span><p>{parsed?.text ?? message.content}</p>
                        {parsed?.variations.map((option, index) => <div className="fd-variation-card" key={index}>
                          <p>{option.copy}</p><span className="fd-claim-path" data-path={option.path}>Path {option.path} · {option.claim_type}</span>
                          <SubmissionClaimButton copy={option.copy} selected={selectedSubmissionClaims.includes(option.copy.trim())} onToggle={toggleCartClaim} />
                        </div>)}
                        {threadApprovedOptions[message.id] && <ApprovedClaimOptions options={threadApprovedOptions[message.id]} onUse={(copy) => addCartClaims([copy])} />}
                      </div>;
                    })}
                    {threadSending && <p className="fd-thread-empty" role="status">Preparing a reply…</p>}
                  </div>
                  <form className="fd-thread-compose" onSubmit={sendThreadMessage}>
                    <label className="fd-sr-only" htmlFor="claim-thread-input">Message Claims Researcher</label>
                    <textarea id="claim-thread-input" value={threadInput} onChange={(event) => setThreadInput(event.target.value)} maxLength={3000} placeholder="Suggest a revision or ask whether the studies support it…" required />
                    <button type="submit" disabled={threadSending || !threadInput.trim() || !supabase} aria-label="Send discussion message"><Send aria-hidden="true" /></button>
                  </form>
                  <div className="fd-prompt-chips">
                    {[
                      ["Suggest 3 Path C options", "Please suggest three distinct Path C options for this dossier, following the Path C wording rules and using only known product facts."],
                      ["Make copy more conversational", "Please make the current copy more conversational while keeping it compliant and supported by the dossier."],
                    ].map(([label, prompt]) => <button className="fd-path-c-request" type="button" key={label} disabled={threadSending || !supabase || selectedClaim.status !== "completed"} onClick={() => void sendThreadTurn(prompt)}>{label}</button>)}
                  </div>
                </div>}
              </div>
            </div>
          </div>
        </section>}
        </div>
        </div>
        </div>
        <div hidden={workspaceTab !== "guide"}><ClaimsGuide /></div>
        <footer className="fd-footer"><span>Claims Portal · Ivy Evergreen</span><span>Research informed · Copy ready</span></footer>
        </>}
      </main>
        </div>
      {importOpen && teams.includes("Admin") && <ClaimImport getHeaders={authenticatedHeaders} onClose={() => setImportOpen(false)} />}
      {rdPortalOpen && rdAccess && <div className="rd-portal-overlay">
        <section className="rd-portal-view" role="dialog" aria-modal="true" aria-labelledby="rd-portal-heading">
          <header className="rd-portal-header">
            <button className="rd-back-button" type="button" onClick={() => setRdPortalOpen(false)}>
              <ArrowLeft aria-hidden="true" /> Back to compliance workspace
            </button>
            <div className="rd-portal-brand"><span><Beaker aria-hidden="true" /></span><div><small>Evidence Catalog · Dedicated intake</small><h1 id="rd-portal-heading">Academic Studies Portal</h1></div></div>
            <button className="rd-close-button" type="button" onClick={() => setRdPortalOpen(false)} aria-label="Close Academic Studies Portal"><X aria-hidden="true" /></button>
          </header>
          <div className="rd-portal-content">
            <div className="rd-portal-intro">
              <span className="rd-portal-kicker">Research ingestion</span>
              <h2>Bring your study<br /><em>into the evidence catalog.</em></h2>
              <p>Upload an internal study or paste its text. We'll extract the study details, store searchable sections, and add this Academic Studies record to the Evidence Catalog sheet.</p>
              <div className="rd-ingestion-note"><FileCheck2 aria-hidden="true" /><span>Academic Studies submissions are kept separate from claim audits.</span></div>
            </div>
            <form className="rd-study-form" onSubmit={submitRdStudy}>
              <div className="rd-form-heading"><div><span className="rd-portal-kicker">New submission</span><h3>Study details</h3></div><span className="rd-required-note">* Required</span></div>
              <div className="rd-catalog-sync">
                <button className="rd-catalog-sync-button" type="button" onClick={() => void syncEvidenceCatalog()} disabled={rdCatalogSyncing || rdUploading}>
                  {rdCatalogSyncing ? <LoaderCircle className="rd-spinner" aria-hidden="true" /> : <Layers3 aria-hidden="true" />}
                  {rdCatalogSyncing ? "Syncing Evidence Catalog..." : "Sync Sheet to DB"}
                </button>
                {rdCatalogSyncResult && <p role="status">{rdCatalogSyncResult.syncedRows} studies, {rdCatalogSyncResult.chunksSynced} chunks, and {rdCatalogSyncResult.graphNodesSynced} graph nodes synced.</p>}
                {rdCatalogSyncError && <p role="alert">{rdCatalogSyncError}</p>}
              </div>
              <label className="rd-field rd-field-wide">
                <span>Study Title <b>*</b></span>
                <input value={rdStudyTitle} onChange={(event) => { setRdStudyTitle(event.target.value); setRdResult(null); }} maxLength={300} placeholder="e.g., Effects of daily fiber intake on digestive comfort" required />
              </label>
              <div className="rd-field-grid">
                <label className="rd-field">
                  <span>Product / Ingredient</span>
                  <input list="rd-product-options" value={rdProductIngredient} onChange={(event) => setRdProductIngredient(event.target.value)} maxLength={300} placeholder="Select or enter a custom ingredient" />
                  <datalist id="rd-product-options">
                    <option value="Fruits & Veggies" />
                    <option value="Fiber & Spice" />
                    <option value="Whole Health System" />
                    <option value="Guiltless Snacks" />
                  </datalist>
                </label>
                <label className="rd-field">
                  <span>Evidence Type</span>
                  <select value={rdEvidenceType} onChange={(event) => setRdEvidenceType(event.target.value as RdEvidenceType)}>
                    {RD_EVIDENCE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
                <label className="rd-field">
                  <span>Author / Source</span>
                  <input value={rdAuthorSource} onChange={(event) => setRdAuthorSource(event.target.value)} maxLength={300} />
                </label>
                <label className="rd-field">
                  <span>Publication / Test Date</span>
                  <input type="date" value={rdPublicationDate} onChange={(event) => setRdPublicationDate(event.target.value)} required />
                </label>
              </div>
              <div className="rd-study-input-heading"><div><span className="rd-field-label">Study Document Input</span><small>Choose a file or paste the readable study text.</small></div></div>
              <div
                className={`rd-dropzone${rdDragOver ? " is-dragging" : ""}`}
                onDragOver={(event) => { event.preventDefault(); setRdDragOver(true); }}
                onDragLeave={() => setRdDragOver(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setRdDragOver(false);
                  const file = event.dataTransfer.files[0];
                  if (file) void selectRdFile(file);
                }}
              >
                <input
                  ref={rdFileInputRef}
                  className="rd-file-input"
                  type="file"
                  accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) void selectRdFile(file);
                    event.currentTarget.value = "";
                  }}
                  aria-label="Upload a PDF, TXT, or Markdown study file"
                />
                <span className="rd-upload-icon"><Upload aria-hidden="true" /></span>
                <div><strong>{rdFileName || "Drop your study file here"}</strong><span>PDF, TXT, or Markdown · PDF max 12 MB</span></div>
                <button type="button" onClick={() => rdFileInputRef.current?.click()}>Browse files</button>
              </div>
              {rdFileBase64 && <p className="rd-file-hint"><FileText aria-hidden="true" /> PDF will be securely sent to Gemini for native text extraction.</p>}
              <label className="rd-field rd-paste-field">
                <span>Paste Study Text <small>Optional when uploading a PDF; required when no file is selected.</small></span>
                <textarea value={rdStudyText} onChange={(event) => { setRdStudyText(event.target.value); setRdResult(null); }} maxLength={200000} placeholder="Paste the full study text, including methods, population, results, and conclusions…" />
              </label>
              {rdError && <p className="rd-form-error" role="alert">{rdError}</p>}
              {rdUploading && <div className="rd-upload-progress" role="status" aria-live="polite">
                <div className="rd-progress-current"><span className="rd-progress-number">01</span><span>Extracting study metadata while uploading the PDF to Drive...</span></div>
                <div className="rd-progress-next"><span className="rd-progress-number">02</span><span>Embedding and saving to Supabase &amp; Priority Pending Studies...</span></div>
              </div>}
              {rdResult && <div className="rd-success-card" role="status">
                <CheckCircle2 aria-hidden="true" />
                <div><strong>Study ingested successfully</strong><p><b>{rdResult.evidenceId}</b> · {rdResult.chunksStored} searchable {rdResult.chunksStored === 1 ? "chunk" : "chunks"} stored in Supabase and synced to Priority Pending Studies.</p><small>{rdResult.summary}</small>{rdResult.driveUploadWarning && <p className="rd-drive-warning" role="alert">The study was ingested, but its PDF was not archived in Google Drive: {rdResult.driveUploadWarning}</p>}{rdResult.webViewLink && <a className="rd-drive-link" href={rdResult.webViewLink} target="_blank" rel="noreferrer">View Study in Drive</a>}<button className="rd-reset-button" type="button" onClick={resetRdStudyForm}>Start another upload</button></div>
              </div>}
              <button className="rd-submit-button" type="submit" disabled={rdUploading || (!rdFileBase64 && !rdStudyText.trim())}>
                {rdUploading ? "Extracting study metadata & embeddings..." : "Ingest Academic Study"}
                {rdUploading ? <LoaderCircle className="rd-spinner" aria-hidden="true" /> : <Send aria-hidden="true" />}
              </button>
              <p className="rd-form-foot">Only submissions from this portal are pushed to the Academic Studies Evidence Catalog sheet.</p>
            </form>
          </div>
        </section>
      </div>}
    </div>
  );
}
