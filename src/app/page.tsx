"use client";

import { useState, useEffect, useCallback, useRef } from "react";

const TEDDY_ADDRESS = "0xD724810BDFf66416cB61F6EcB1C50f5d423A6bA3";
const CACHE_SIZE = 10;

interface TokenData {
  name: string;
  symbol: string;
  address: string;
  price: string;
  fdv: number;
  volume24h: number;
  priceChange24h: number;
  buys24h: number;
  sells24h: number;
  liquidity: number;
  pairCreatedAt: number;
  dexUrl: string;
  imageUrl: string | null;
  headerImage: string | null;
  description: string | null;
  websites: { label: string; url: string }[];
  socials: { type: string; url: string }[];
}

interface VerdictBreakdownItem { score: number; weight: string }

interface Verdict {
  score: number; tier: string; emoji: string; label: string;
  breakdown: Record<string, VerdictBreakdownItem>;
}

interface HolderData {
  holderCount: number | string | null;
  concentration: number | null;
}

interface GPTAnalysis {
  social_sentiment?: string; sentiment_reasoning?: string;
  bot_activity_risk?: string; team_credibility?: string;
  red_flags?: string[]; green_flags?: string[];
  overall_risk_level?: string;
}

interface TokenDataResult {
  token: TokenData;
  holders: HolderData;
}

interface AIResult {
  analysis: { gemini: string; claude: string; gpt: string };
  verdict: Verdict;
}

interface CachedReport {
  tokenData: TokenDataResult;
  aiResult: AIResult;
  timestamp: number;
}

/* ── Utilities ── */

function formatNumber(n: number | null | undefined): string {
  if (n == null) return "N/A";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

function formatPrice(p: string | null | undefined): string {
  if (!p) return "N/A";
  const n = parseFloat(p);
  if (n < 0.0001) return `$${n.toExponential(2)}`;
  if (n < 1) return `$${n.toFixed(6)}`;
  return `$${n.toFixed(2)}`;
}

function parseGPTJson(raw: string): GPTAnalysis | null {
  if (!raw || raw.trim() === "") return null;
  try {
    const jsonMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) return JSON.parse(jsonMatch[1]);
    return JSON.parse(raw);
  } catch { return null; }
}

function renderMarkdown(text: string): React.ReactNode[] {
  if (!text) return [];
  const lines = text.split("\n");
  const elements: React.ReactNode[] = [];
  let currentParagraph: React.ReactNode[] = [];

  const processInline = (line: string, lineIdx: number): React.ReactNode[] => {
    const parts: React.ReactNode[] = [];
    const regex = /(\*\*(.+?)\*\*|\*(.+?)\*)/g;
    let lastIndex = 0;
    let match;
    while ((match = regex.exec(line)) !== null) {
      if (match.index > lastIndex) parts.push(line.slice(lastIndex, match.index));
      if (match[2]) {
        parts.push(<strong key={`b-${lineIdx}-${match.index}`} className="text-[var(--text-primary)] font-semibold">{match[2]}</strong>);
      } else if (match[3]) {
        parts.push(<em key={`i-${lineIdx}-${match.index}`}>{match[3]}</em>);
      }
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < line.length) parts.push(line.slice(lastIndex));
    if (parts.length === 0) parts.push(line);
    return parts;
  };

  const flushParagraph = (key: string) => {
    if (currentParagraph.length > 0) {
      elements.push(<p key={key} className="mb-2 last:mb-0">{currentParagraph}</p>);
      currentParagraph = [];
    }
  };

  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed === "") { flushParagraph(`p-${i}`); }
    else if (trimmed.startsWith("## ") || trimmed.startsWith("# ")) {
      flushParagraph(`p-${i}`);
      elements.push(<p key={`h-${i}`} className="font-semibold text-[var(--text-primary)] mb-1 mt-2 first:mt-0">{trimmed.replace(/^#+\s*/, "")}</p>);
    } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      flushParagraph(`p-${i}`);
      elements.push(<p key={`li-${i}`} className="mb-1 pl-3">&bull; {processInline(trimmed.slice(2), i)}</p>);
    } else {
      if (currentParagraph.length > 0) currentParagraph.push(" ");
      currentParagraph.push(...processInline(trimmed, i));
    }
  });
  flushParagraph("p-end");
  return elements;
}

function getDexScreenerUrl(address: string): string {
  return `https://dexscreener.com/base/${address}`;
}

function getSocialIcon(type: string): string {
  const t = type.toLowerCase();
  if (t === "twitter" || t === "x") return "\ud83d\udc26";
  if (t === "telegram") return "\u2709\ufe0f";
  if (t === "discord") return "\ud83d\udcac";
  if (t === "youtube") return "\u25b6\ufe0f";
  return "\ud83d\udd17";
}

function getSocialLabel(type: string): string {
  const t = type.toLowerCase();
  if (t === "twitter" || t === "x") return "Twitter/X";
  if (t === "telegram") return "Telegram";
  if (t === "discord") return "Discord";
  if (t === "youtube") return "YouTube";
  return type;
}

/* ── Components ── */

function ProgressIndicator({ status }: { status: string }) {
  const steps = [
    { key: "token", label: "Fetching token data..." },
    { key: "ai", label: "Running AI analysis..." },
    { key: "verdict", label: "Generating verdict..." },
    { key: "done", label: "Complete" },
  ];
  const currentIdx = status === "token" ? 0 : status === "ai" ? 1 : status === "verdict" ? 2 : 3;

  return (
    <div className="bg-[var(--bg-card)] border border-[var(--border)] rounded-xl p-4 mb-5">
      <div className="flex items-center gap-3 flex-wrap">
        {steps.map((step, i) => (
          <div key={step.key} className="flex items-center gap-2">
            {i < currentIdx ? (
              <svg className="w-3.5 h-3.5 text-green-400 flex-shrink-0" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
              </svg>
            ) : i === currentIdx ? (
              <div className="spinner" style={{ width: 14, height: 14, borderWidth: 2, borderColor: "var(--border)", borderTopColor: "var(--accent-blue)" }} />
            ) : (
              <div className="w-2 h-2 rounded-full bg-[var(--border)] flex-shrink-0" />
            )}
            <span className={`text-xs whitespace-nowrap ${
              i < currentIdx ? "text-green-400" : i === currentIdx ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
            }`}>
              {step.label}
            </span>
            {i < steps.length - 1 && (
              <div className={`w-6 h-px flex-shrink-0 ${i < currentIdx ? "bg-green-400/50" : "bg-[var(--border)]"}`} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function AILoadingSkeleton() {
  return (
    <div className="space-y-4">
      <div className="loading-shimmer rounded-2xl h-56" />
      <div className="loading-shimmer rounded-xl h-32" />
      <div className="loading-shimmer rounded-xl h-32" />
    </div>
  );
}

function VerdictCard({ verdict }: { verdict: Verdict }) {
  const tierColors: Record<string, string> = {
    bullish: "from-green-500/20 to-green-900/10 border-green-500/40",
    neutral: "from-yellow-500/20 to-yellow-900/10 border-yellow-500/40",
    risky: "from-red-500/20 to-red-900/10 border-red-500/40",
    suspicious: "from-orange-500/20 to-orange-900/10 border-orange-500/40",
  };
  const scoreColor: Record<string, string> = {
    bullish: "text-green-400", neutral: "text-yellow-400",
    risky: "text-red-400", suspicious: "text-orange-400",
  };
  const breakdownLabels: Record<string, string> = {
    holderGrowth: "Holder Growth", volumeConsistency: "Volume Consistency",
    holderConcentration: "Holder Distribution", socialSentiment: "Social Sentiment",
    ageTraction: "Age vs Traction",
  };

  return (
    <div className={`verdict-glow rounded-2xl border bg-gradient-to-br p-5 ${tierColors[verdict.tier] || tierColors.neutral}`}>
      <div className="text-center mb-4">
        <div className="text-4xl mb-1">{verdict.emoji}</div>
        <div className={`text-3xl font-bold ${scoreColor[verdict.tier]}`}>{verdict.score}/10</div>
        <div className="text-lg font-semibold mt-1 text-[var(--text-primary)]">{verdict.label}</div>
        <div className="text-xs text-[var(--text-secondary)] mt-0.5">Agent Verdict</div>
      </div>
      <div className="grid grid-cols-5 gap-2">
        {Object.entries(verdict.breakdown).map(([key, val]) => (
          <div key={key} className="text-center bg-black/20 rounded-lg p-2">
            <div className="text-[10px] text-[var(--text-secondary)] mb-0.5 leading-tight">{breakdownLabels[key] || key}</div>
            <div className="text-sm font-bold">{val.score}/10</div>
            <div className="text-[10px] text-[var(--text-secondary)]">{val.weight}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-[var(--bg-card)] border border-[var(--border)] rounded-lg p-3">
      <div className="text-[10px] text-[var(--text-secondary)] uppercase tracking-wider mb-0.5">{label}</div>
      <div className="text-sm font-bold text-[var(--text-primary)]">{value}</div>
      {sub && <div className="text-[10px] text-[var(--text-secondary)] mt-0.5">{sub}</div>}
    </div>
  );
}

function AnalysisSection({ title, model, icon, children }: { title: string; model: string; icon: string; children: React.ReactNode }) {
  return (
    <div className="bg-[var(--bg-card)] border border-[var(--border)] rounded-xl p-4">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-xl">{icon}</span>
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
          <span className="text-[10px] text-[var(--text-secondary)]">via {model}</span>
        </div>
      </div>
      <div className="text-sm text-[var(--text-secondary)] leading-relaxed">{children}</div>
    </div>
  );
}

function CommunitySentimentSection({ gptData }: { gptData: GPTAnalysis | null }) {
  if (!gptData) {
    return (
      <AnalysisSection title="Community Sentiment" model="GPT-5 Mini" icon="&#x1F6E1;">
        <div className="bg-black/20 rounded-lg p-4 text-center">
          <p className="text-sm text-[var(--text-primary)] mb-1">Live X sentiment coming soon</p>
          <p className="text-xs text-[var(--text-secondary)]">Connect xAI API key to enable real-time social monitoring from influencers and community members.</p>
        </div>
      </AnalysisSection>
    );
  }

  const sentimentColor: Record<string, string> = { positive: "text-green-400", negative: "text-red-400", neutral: "text-yellow-400" };
  const riskColor: Record<string, string> = { low: "text-green-400", medium: "text-yellow-400", high: "text-red-400" };

  return (
    <AnalysisSection title="Community Sentiment" model="GPT-5 Mini" icon="&#x1F6E1;">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-black/20 rounded-lg p-3">
            <div className="text-[10px] text-[var(--text-secondary)] uppercase tracking-wider">Sentiment</div>
            <div className={`font-semibold capitalize ${sentimentColor[(gptData.social_sentiment || "").toLowerCase()] || "text-[var(--text-primary)]"}`}>{gptData.social_sentiment || "Unknown"}</div>
          </div>
          <div className="bg-black/20 rounded-lg p-3">
            <div className="text-[10px] text-[var(--text-secondary)] uppercase tracking-wider">Bot Risk</div>
            <div className={`font-semibold capitalize ${riskColor[(gptData.bot_activity_risk || "").toLowerCase()] || "text-[var(--text-primary)]"}`}>{gptData.bot_activity_risk || "Unknown"}</div>
          </div>
          <div className="bg-black/20 rounded-lg p-3">
            <div className="text-[10px] text-[var(--text-secondary)] uppercase tracking-wider">Team Credibility</div>
            <div className="font-semibold text-[var(--text-primary)] capitalize">{gptData.team_credibility || "Unknown"}</div>
          </div>
          <div className="bg-black/20 rounded-lg p-3">
            <div className="text-[10px] text-[var(--text-secondary)] uppercase tracking-wider">Risk Level</div>
            <div className={`font-semibold capitalize ${riskColor[(gptData.overall_risk_level || "").toLowerCase()] || "text-[var(--text-primary)]"}`}>{gptData.overall_risk_level || "Unknown"}</div>
          </div>
        </div>
        {gptData.sentiment_reasoning && <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{gptData.sentiment_reasoning}</p>}
        {((gptData.red_flags && gptData.red_flags.length > 0) || (gptData.green_flags && gptData.green_flags.length > 0)) && (
          <div className="flex flex-wrap gap-1.5">
            {gptData.red_flags?.map((flag, i) => (
              <span key={`r-${i}`} className="bg-red-500/10 border border-red-500/30 text-red-400 text-[10px] px-2 py-0.5 rounded-full">{flag}</span>
            ))}
            {gptData.green_flags?.map((flag, i) => (
              <span key={`g-${i}`} className="bg-green-500/10 border border-green-500/30 text-green-400 text-[10px] px-2 py-0.5 rounded-full">{flag}</span>
            ))}
          </div>
        )}
      </div>
    </AnalysisSection>
  );
}

function ProjectHeaderCard({ token, customBanner, onUploadBanner }: {
  token: TokenData; customBanner: string | null; onUploadBanner: (dataUrl: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hasInfo = token.description || token.websites.length > 0 || token.socials.length > 0;
  const bannerSrc = customBanner || token.headerImage;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => { if (ev.target?.result) onUploadBanner(ev.target.result as string); };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <div className="bg-[var(--bg-card)] border border-[var(--border)] rounded-2xl overflow-hidden">
      <div className="relative w-full" style={{ height: "160px" }}>
        {bannerSrc ? (
          <img src={bannerSrc} alt="" className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#1a1a2e] via-[#16213e] to-[#0f3460]" />
        )}
        <button
          onClick={() => fileInputRef.current?.click()}
          className="absolute top-3 right-3 bg-black/50 hover:bg-black/70 backdrop-blur-sm text-white text-xs px-3 py-1.5 rounded-lg transition-colors border border-white/10"
        >Upload Banner</button>
        <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
      </div>
      <div className="p-5">
        <div className="flex items-center gap-4 mb-4">
          {token.imageUrl ? (
            <img src={token.imageUrl} alt={token.name} className="w-14 h-14 rounded-full border-2 border-[var(--border)] -mt-10 bg-[var(--bg-card)]" />
          ) : (
            <div className="w-14 h-14 rounded-full border-2 border-[var(--border)] -mt-10 bg-[var(--bg-secondary)] flex items-center justify-center text-xl font-bold text-[var(--text-secondary)]">{token.symbol?.[0] || "?"}</div>
          )}
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">{token.name}</h2>
            <div className="flex items-center gap-2">
              <span className="text-sm text-[var(--text-secondary)]">${token.symbol}</span>
              <span className="text-[10px] bg-blue-500/20 text-blue-400 px-2 py-0.5 rounded-full font-medium">Base</span>
            </div>
          </div>
        </div>
        {hasInfo ? (
          <>
            {token.description && <p className="text-sm text-[var(--text-secondary)] mb-4 leading-relaxed">{token.description}</p>}
            <div className="flex flex-wrap gap-2">
              {token.websites.map((w, i) => (
                <a key={`w-${i}`} href={w.url} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs bg-[var(--bg-primary)] border border-[var(--border)] hover:border-[var(--accent-blue)] text-[var(--text-secondary)] hover:text-[var(--accent-blue)] px-4 py-2 rounded-full transition-colors">
                  &#x1F310; {w.label || "Website"}
                </a>
              ))}
              {token.socials.map((s, i) => (
                <a key={`s-${i}`} href={s.url} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs bg-[var(--bg-primary)] border border-[var(--border)] hover:border-[var(--accent-blue)] text-[var(--text-secondary)] hover:text-[var(--accent-blue)] px-4 py-2 rounded-full transition-colors">
                  {getSocialIcon(s.type)} {getSocialLabel(s.type)}
                </a>
              ))}
            </div>
          </>
        ) : (
          <div className="bg-black/20 rounded-lg p-4">
            <p className="text-sm text-[var(--text-secondary)] mb-2">This project has not been verified on DexScreener.</p>
            <button disabled className="text-xs border border-[var(--border)] text-[var(--text-secondary)] px-3 py-1.5 rounded-full cursor-not-allowed opacity-60">
              Verify this project &rarr; <span className="text-[10px]">(coming soon)</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function FullLoadingSkeleton() {
  return (
    <div className="max-w-7xl mx-auto px-4 pt-6">
      <div className="loading-shimmer rounded-2xl h-56 mb-5" />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 space-y-4">
          <div className="loading-shimmer rounded-xl h-[600px]" />
          <div className="grid grid-cols-4 gap-2">
            {[1, 2, 3, 4].map((i) => (<div key={i} className="loading-shimmer rounded-lg h-16" />))}
          </div>
        </div>
        <div className="lg:col-span-5 space-y-4">
          <div className="loading-shimmer rounded-2xl h-56" />
          <div className="loading-shimmer rounded-xl h-32" />
          <div className="loading-shimmer rounded-xl h-32" />
        </div>
      </div>
    </div>
  );
}

/* ── Main Page ── */

export default function Home() {
  const [address, setAddress] = useState(TEDDY_ADDRESS);
  const [currentAddress, setCurrentAddress] = useState(TEDDY_ADDRESS);
  const [tokenData, setTokenData] = useState<TokenDataResult | null>(null);
  const [aiResult, setAiResult] = useState<AIResult | null>(null);
  const [loadingPhase, setLoadingPhase] = useState<"idle" | "token" | "ai" | "verdict" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [customBanner, setCustomBanner] = useState<string | null>(null);
  const cacheRef = useRef<Map<string, CachedReport>>(new Map());

  const analyze = useCallback(async (addr: string) => {
    // Check cache first
    const cached = cacheRef.current.get(addr.toLowerCase());
    if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) {
      setTokenData(cached.tokenData);
      setAiResult(cached.aiResult);
      setCurrentAddress(addr);
      setLoadingPhase("done");
      setCustomBanner(null);
      setError(null);
      return;
    }

    setLoadingPhase("token");
    setError(null);
    setTokenData(null);
    setAiResult(null);
    setCurrentAddress(addr);
    setCustomBanner(null);

    // Phase 1: Fetch token data
    let td: TokenDataResult;
    try {
      const res = await fetch("/api/token-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: addr }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to fetch token data");
      td = data;
      setTokenData(td);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to fetch token data");
      setLoadingPhase("idle");
      return;
    }

    // Phase 2: AI analysis (token data is already displayed)
    setLoadingPhase("ai");
    try {
      const res = await fetch("/api/ai-analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: td.token, holders: td.holders }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "AI analysis failed");
      setLoadingPhase("verdict");
      // Brief pause to show "Generating verdict..." before revealing results
      await new Promise((r) => setTimeout(r, 400));
      setAiResult(data);

      // Cache the result
      const cache = cacheRef.current;
      cache.set(addr.toLowerCase(), { tokenData: td, aiResult: data, timestamp: Date.now() });
      // Evict oldest if over limit
      if (cache.size > CACHE_SIZE) {
        const oldest = Array.from(cache.entries()).sort((a, b) => a[1].timestamp - b[1].timestamp)[0];
        if (oldest) cache.delete(oldest[0]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "AI analysis failed");
    }
    setLoadingPhase("done");
  }, []);

  useEffect(() => {
    analyze(TEDDY_ADDRESS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (address.trim()) analyze(address.trim());
  };

  const gptData = aiResult ? parseGPTJson(aiResult.analysis.gpt) : null;
  const dexUrl = getDexScreenerUrl(currentAddress);
  const isLoading = loadingPhase === "token" || loadingPhase === "ai" || loadingPhase === "verdict";

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="border-b border-[var(--border)] bg-[var(--bg-secondary)]/80 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
          <div>
            <h1 style={{ fontSize: "2.5rem", lineHeight: 1.1 }} className="font-bold tracking-tight text-[var(--text-primary)]">Agent Intelligence</h1>
            <p style={{ fontSize: "1.1rem" }} className="text-[var(--text-secondary)] mt-1">The first token intelligence layer built for the agentic era</p>
          </div>
          <div className="text-right">
            <div style={{ fontSize: "1rem" }} className="text-[var(--text-secondary)]">Powered by Bankr LLM Gateway</div>
          </div>
        </div>
      </header>

      {/* Search */}
      <div className="bg-[var(--bg-secondary)] border-b border-[var(--border)]">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <form onSubmit={handleSubmit} className="flex gap-2">
            <input type="text" value={address} onChange={(e) => setAddress(e.target.value)}
              placeholder="Paste Base network contract address..."
              className="flex-1 bg-[var(--bg-primary)] border border-[var(--border)] rounded-lg px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder-[var(--text-secondary)] focus:outline-none focus:border-[var(--accent-blue)] transition-colors"
            />
            <button type="submit" disabled={isLoading}
              className="bg-[var(--accent-blue)] hover:bg-blue-600 disabled:opacity-70 disabled:cursor-not-allowed text-white font-semibold px-5 py-2.5 rounded-lg text-sm transition-colors inline-flex items-center gap-2">
              {isLoading && <span className="spinner" />}
              {isLoading ? "Analyzing..." : "Analyze"}
            </button>
            <button type="button" disabled={isLoading}
              onClick={() => { setAddress(TEDDY_ADDRESS); analyze(TEDDY_ADDRESS); }}
              className="border border-[var(--border)] hover:border-[var(--accent-purple)] text-[var(--text-secondary)] hover:text-[var(--accent-purple)] px-4 py-2.5 rounded-lg text-sm transition-colors whitespace-nowrap disabled:opacity-40">
              $TEDDY Demo
            </button>
          </form>
        </div>
      </div>

      {/* Main content */}
      <main className="flex-1">
        {error && (
          <div className="max-w-7xl mx-auto px-4 mt-6">
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 text-red-400 text-sm">{error}</div>
          </div>
        )}

        {/* Full skeleton when no token data yet */}
        {loadingPhase === "token" && !tokenData && <FullLoadingSkeleton />}

        {/* Show content progressively once token data arrives */}
        {tokenData && (
          <div className="max-w-7xl mx-auto px-4 pt-6 pb-6 space-y-5">
            {/* Progress indicator while loading */}
            {isLoading && <ProgressIndicator status={loadingPhase} />}

            {/* Project Header */}
            <ProjectHeaderCard token={tokenData.token} customBanner={customBanner} onUploadBanner={setCustomBanner} />

            {/* Two-column layout */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* LEFT: Chart + Stats (always visible once token data loads) */}
              <div className="lg:col-span-7 space-y-4">
                <div className="bg-[var(--bg-card)] border border-[var(--border)] rounded-xl overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border)]">
                    <span className="text-sm text-[var(--text-secondary)]">Live Chart</span>
                    <a href={dexUrl} target="_blank" rel="noopener noreferrer"
                      className="text-sm text-[var(--accent-blue)] hover:text-blue-400 transition-colors font-medium">
                      View on DexScreener &#x2197;
                    </a>
                  </div>
                  <iframe src={dexUrl} className="w-full border-0" style={{ height: "600px", minHeight: "600px" }}
                    title="DexScreener Chart" sandbox="allow-scripts allow-same-origin allow-popups" allowFullScreen />
                </div>

                <div className="grid grid-cols-4 gap-2">
                  <StatCard label="Price" value={formatPrice(tokenData.token.price)} />
                  <StatCard label="FDV" value={formatNumber(tokenData.token.fdv)} />
                  <StatCard label="24h Volume" value={formatNumber(tokenData.token.volume24h)} />
                  <StatCard label="24h Change" value={`${tokenData.token.priceChange24h > 0 ? "+" : ""}${tokenData.token.priceChange24h?.toFixed(2) || 0}%`} />
                  <StatCard label="24h Txns" value={`${(tokenData.token.buys24h || 0) + (tokenData.token.sells24h || 0)}`} sub={`${tokenData.token.buys24h || 0}B / ${tokenData.token.sells24h || 0}S`} />
                  <StatCard label="Liquidity" value={formatNumber(tokenData.token.liquidity)} />
                  <StatCard label="Holders" value={String(tokenData.holders.holderCount || "N/A")} />
                  <StatCard label="Top 10 Conc." value={tokenData.holders.concentration != null ? `${tokenData.holders.concentration}%` : "N/A"} />
                </div>

                {/* Gemini overview — only when AI is done */}
                {aiResult ? (
                  <AnalysisSection title="Project Overview" model="Gemini 2.5 Flash" icon="&#x1F4CA;">
                    <div>{renderMarkdown(aiResult.analysis.gemini)}</div>
                  </AnalysisSection>
                ) : (loadingPhase === "ai" || loadingPhase === "verdict") ? (
                  <div className="loading-shimmer rounded-xl h-28" />
                ) : null}
              </div>

              {/* RIGHT: Verdict + Analysis */}
              <div className="lg:col-span-5 space-y-4">
                {aiResult ? (
                  <>
                    <VerdictCard verdict={aiResult.verdict} />
                    <AnalysisSection title="What's Happening" model="Claude Sonnet 4.5" icon="&#x1F9E0;">
                      <div>{renderMarkdown(aiResult.analysis.claude)}</div>
                    </AnalysisSection>
                    <CommunitySentimentSection gptData={gptData} />
                  </>
                ) : (loadingPhase === "ai" || loadingPhase === "verdict") ? (
                  <AILoadingSkeleton />
                ) : null}

                {/* CTAs */}
                <div className="flex flex-wrap gap-2">
                  <a href="https://bankr.bot/llm?tab=credits" target="_blank" rel="noopener noreferrer"
                    className="bg-[var(--accent-blue)] hover:bg-blue-600 text-white font-semibold px-5 py-2.5 rounded-lg text-sm transition-colors">
                    Fund with Bankr
                  </a>
                  <a href={dexUrl} target="_blank" rel="noopener noreferrer"
                    className="border border-[var(--border)] hover:border-[var(--accent-green)] text-[var(--text-secondary)] hover:text-[var(--accent-green)] px-5 py-2.5 rounded-lg text-sm transition-colors">
                    View on DexScreener &#x2197;
                  </a>
                </div>

                {/* How Bankr Powers This */}
                <div className="border border-[var(--border)] rounded-xl overflow-hidden">
                  <button onClick={() => setShowHowItWorks(!showHowItWorks)}
                    className="w-full flex items-center justify-between px-4 py-3 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
                    <span>How Bankr powers this</span>
                    <span className={`transition-transform ${showHowItWorks ? "rotate-180" : ""}`}>&#x25BC;</span>
                  </button>
                  {showHowItWorks && (
                    <div className="px-4 pb-4 text-sm text-[var(--text-secondary)] leading-relaxed border-t border-[var(--border)] pt-3">
                      Agent Intelligence routes every analysis through the{" "}
                      <a href="https://bankr.bot" target="_blank" rel="noopener noreferrer" className="text-[var(--accent-blue)] hover:underline">Bankr LLM Gateway</a>
                      , a unified API that provides access to multiple AI models through a single endpoint.
                      Each report uses three models in parallel: <strong>Gemini 2.5 Flash</strong> for fast
                      numerical summarization, <strong>Claude Sonnet 4.5</strong> for deep narrative analysis
                      of token activity patterns, and <strong>GPT-5 Mini</strong> for social sentiment
                      assessment and risk flagging. This multi-model approach gives you diverse analytical
                      perspectives without vendor lock-in — all powered by a single Bankr API key.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {!tokenData && loadingPhase === "idle" && !error && (
          <div className="text-center py-20 text-[var(--text-secondary)]">
            <div className="text-4xl mb-4">&#x1F50D;</div>
            <p className="text-lg">Paste a Base network contract address to get started</p>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-[var(--border)] py-4">
        <div className="max-w-7xl mx-auto px-4 text-center" style={{ fontSize: "1rem" }}>
          <span className="text-[var(--text-secondary)]">Built by Teddy Media</span>
        </div>
      </footer>
    </div>
  );
}
