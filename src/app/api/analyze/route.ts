import { NextRequest, NextResponse } from "next/server";

const BANKR_API_KEY = process.env.BANKR_API_KEY || "";
const BASESCAN_API_KEY = process.env.BASESCAN_API_KEY || "";
const BANKR_URL = "https://llm.bankr.bot/v1/chat/completions";

interface DexPair {
  chainId: string;
  baseToken: { name: string; symbol: string; address: string };
  quoteToken: { symbol: string };
  priceUsd: string;
  fdv: number;
  volume: { h24: number };
  priceChange: { h24: number };
  txns: { h24: { buys: number; sells: number } };
  liquidity: { usd: number };
  pairCreatedAt: number;
  url: string;
  info?: {
    imageUrl?: string;
    header?: string;
    description?: string;
    websites?: { label: string; url: string }[];
    socials?: { type: string; url: string }[];
  };
}

async function fetchDexScreener(address: string) {
  const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${address}`, {
    next: { revalidate: 60 },
  });
  if (!res.ok) throw new Error("DexScreener API failed");
  const data = await res.json();
  if (!data.pairs || data.pairs.length === 0) throw new Error("No pairs found for this token");
  // Find Base chain pair, or use first
  const pair: DexPair = data.pairs.find((p: DexPair) => p.chainId === "base") || data.pairs[0];
  return pair;
}

async function fetchHolderData(address: string) {
  if (!BASESCAN_API_KEY) return { holderCount: null, topHolders: [], concentration: null };
  try {
    const res = await fetch(
      `https://api.basescan.org/api?module=token&action=tokenholderlist&contractaddress=${address}&page=1&offset=50&apikey=${BASESCAN_API_KEY}`
    );
    const data = await res.json();
    if (data.status !== "1" || !data.result) return { holderCount: null, topHolders: [], concentration: null };
    const holders = data.result;
    const totalSupplyFromTop = holders.reduce(
      (sum: number, h: { TokenHolderQuantity: string }) => sum + parseFloat(h.TokenHolderQuantity),
      0
    );
    const top10Supply = holders
      .slice(0, 10)
      .reduce((sum: number, h: { TokenHolderQuantity: string }) => sum + parseFloat(h.TokenHolderQuantity), 0);
    const concentration = totalSupplyFromTop > 0 ? (top10Supply / totalSupplyFromTop) * 100 : 0;
    return {
      holderCount: holders.length >= 50 ? "50+" : holders.length,
      topHolders: holders.slice(0, 10).map((h: { TokenHolderAddress: string; TokenHolderQuantity: string }) => ({
        address: h.TokenHolderAddress,
        quantity: h.TokenHolderQuantity,
      })),
      concentration: Math.round(concentration * 10) / 10,
    };
  } catch {
    return { holderCount: null, topHolders: [], concentration: null };
  }
}

async function callBankr(model: string, messages: { role: string; content: string }[]) {
  const res = await fetch(BANKR_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": BANKR_API_KEY,
    },
    body: JSON.stringify({ model, messages, max_tokens: 1024 }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Bankr ${model} failed: ${res.status} ${text}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

function computeVerdictScore(pair: DexPair, concentration: number | null, sentimentData: string) {
  // Holder growth rate (proxy: buy/sell ratio) — 25%
  const buys = pair.txns?.h24?.buys || 0;
  const sells = pair.txns?.h24?.sells || 0;
  const totalTxns = buys + sells;
  const buyRatio = totalTxns > 0 ? buys / totalTxns : 0.5;
  const holderGrowthScore = Math.min(10, Math.round(buyRatio * 12));

  // Volume consistency (volume vs FDV ratio as proxy) — 20%
  const volFdvRatio = pair.fdv > 0 ? pair.volume?.h24 / pair.fdv : 0;
  const volumeScore = Math.min(10, Math.round(volFdvRatio * 100));

  // Holder concentration — 20%
  let concentrationScore = 5; // default if unknown
  if (concentration !== null) {
    if (concentration < 30) concentrationScore = 9;
    else if (concentration < 50) concentrationScore = 7;
    else if (concentration < 70) concentrationScore = 4;
    else concentrationScore = 2;
  }

  // Social sentiment — 20%
  let sentimentScore = 5;
  try {
    const parsed = JSON.parse(sentimentData);
    const sentiment = parsed.social_sentiment?.toLowerCase() || parsed.sentiment?.toLowerCase() || "";
    if (sentiment.includes("positive")) sentimentScore = 8;
    else if (sentiment.includes("negative")) sentimentScore = 3;
    else sentimentScore = 5;
    if (parsed.bot_activity_risk?.toLowerCase()?.includes("high")) sentimentScore -= 2;
  } catch {
    // try text parsing
    if (sentimentData.toLowerCase().includes("positive")) sentimentScore = 7;
    else if (sentimentData.toLowerCase().includes("negative")) sentimentScore = 3;
  }

  // Token age vs traction — 15%
  const ageMs = Date.now() - (pair.pairCreatedAt || Date.now());
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  const tractionScore =
    ageDays < 1
      ? 3 // too new
      : ageDays < 7
        ? Math.min(10, Math.round((totalTxns / ageDays) * 0.5))
        : ageDays < 30
          ? Math.min(10, Math.round((totalTxns / ageDays) * 0.3))
          : Math.min(10, Math.round((totalTxns / ageDays) * 0.2));

  const weighted =
    holderGrowthScore * 0.25 +
    volumeScore * 0.2 +
    concentrationScore * 0.2 +
    sentimentScore * 0.2 +
    tractionScore * 0.15;

  const score = Math.round(weighted * 10) / 10;
  let tier: string, emoji: string, label: string;
  if (score >= 8) { tier = "bullish"; emoji = "\ud83d\udfe2"; label = "Bullish Momentum"; }
  else if (score >= 5) { tier = "neutral"; emoji = "\ud83d\udfe1"; label = "Neutral / Wait"; }
  else if (score >= 3) { tier = "risky"; emoji = "\ud83d\udd34"; label = "High-Risk Speculation"; }
  else { tier = "suspicious"; emoji = "\u26a0\ufe0f"; label = "Suspicious Activity"; }

  return {
    score,
    tier,
    emoji,
    label,
    breakdown: {
      holderGrowth: { score: holderGrowthScore, weight: "25%" },
      volumeConsistency: { score: volumeScore, weight: "20%" },
      holderConcentration: { score: concentrationScore, weight: "20%" },
      socialSentiment: { score: sentimentScore, weight: "20%" },
      ageTraction: { score: tractionScore, weight: "15%" },
    },
  };
}

const TEDDY_ADDRESS = "0xD724810BDFf66416cB61F6EcB1C50f5d423A6bA3".toLowerCase();
const TEDDY_CONTEXT = `This is $TEDDY, the token for Teddy Declassified — the world's first autonomous AI investigative podcast and Zero Human Company in media. Teddy is an AI agent who researches, scripts, voices, and publishes investigative podcast episodes without human involvement. The podcast covers major financial frauds including Elizabeth Holmes and Sam Bankman-Fried. Live on Spotify and Apple Podcasts. Twitter: @IamTeddyAI. This token funds Teddy's autonomous media operation on Base. Launched March 2026 via Bankr.`;
const TEDDY_WEBSITE = "https://whop.com/teddy-media-d309/";
const AGENT_TOKEN_GUIDANCE = `If this is an AI agent token or autonomous agent project, treat it as a legitimate emerging category — not a meme coin or cash grab. Agent tokens are a new asset class on Base.`;

export async function POST(request: NextRequest) {
  try {
    const { address } = await request.json();
    if (!address || typeof address !== "string") {
      return NextResponse.json({ error: "Invalid address" }, { status: 400 });
    }

    const isTeddy = address.toLowerCase() === TEDDY_ADDRESS;

    // Fetch onchain data in parallel
    const [pair, holderData] = await Promise.all([
      fetchDexScreener(address),
      fetchHolderData(address),
    ]);

    const projectDescription = isTeddy ? TEDDY_CONTEXT : (pair.info?.description || "");
    const projectWebsite = isTeddy ? TEDDY_WEBSITE : (pair.info?.websites?.[0]?.url || "");

    const onchainSummary = `
Token: ${pair.baseToken.name} (${pair.baseToken.symbol})
Chain: Base
Price: $${pair.priceUsd}
FDV: $${pair.fdv?.toLocaleString() || "N/A"}
24h Volume: $${pair.volume?.h24?.toLocaleString() || "N/A"}
24h Price Change: ${pair.priceChange?.h24 || 0}%
24h Buys: ${pair.txns?.h24?.buys || 0}
24h Sells: ${pair.txns?.h24?.sells || 0}
Liquidity: $${pair.liquidity?.usd?.toLocaleString() || "N/A"}
Holder count (from top 50): ${holderData.holderCount || "Unknown"}
Top 10 holder concentration: ${holderData.concentration !== null ? holderData.concentration + "%" : "Unknown"}
Pair created: ${pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString().split("T")[0] : "Unknown"}
${projectDescription ? `Project description: ${projectDescription}` : ""}
${projectWebsite ? `Website: ${projectWebsite}` : ""}
    `.trim();

    // Call all 3 models in parallel
    const [geminiResult, claudeResult, gptResult] = await Promise.all([
      callBankr("gemini-2.5-flash", [
        {
          role: "user",
          content: `In 2-3 sentences explain what this project is, what it is trying to build, and who it is for. Use the token name, website content if available, and any social links provided. Do not summarize price data or trading metrics — your only job is to explain the project's purpose and mission in plain English that a non-crypto person could understand. ${AGENT_TOKEN_GUIDANCE}${isTeddy ? `\n\nIMPORTANT CONTEXT: ${TEDDY_CONTEXT}` : ""}\n\n${onchainSummary}`,
        },
      ]),
      callBankr("claude-sonnet-4-5", [
        {
          role: "user",
          content: `You are Agent Intelligence, an AI analyst for crypto tokens. This token was launched on Base. ${AGENT_TOKEN_GUIDANCE} Your job is to explain what this project is and whether its trading activity looks legitimate. Start with what the project does based on its name, description, and website if available. Then assess whether trading activity looks organic or suspicious. Be direct and opinionated. Do not flag low volume on new tokens as automatically suspicious — early stage projects have low volume by definition. Focus on: what is this, does it have a real team or community, does the trading look real. Do not use markdown formatting like ** or ## — write in plain text only.${isTeddy ? `\n\nIMPORTANT CONTEXT: ${TEDDY_CONTEXT}` : ""}\n\n${onchainSummary}`,
        },
      ]),
      callBankr("gpt-5-mini", [
        {
          role: "user",
          content: `Based on this token's data and your knowledge of crypto Twitter sentiment around tokens like this, assess: social sentiment (positive/negative/neutral), bot activity risk, team credibility signals, and overall red flags. Return structured JSON with keys: social_sentiment, sentiment_reasoning, bot_activity_risk, team_credibility, red_flags (array), green_flags (array), overall_risk_level.\n\nToken: ${pair.baseToken.name} ($${pair.baseToken.symbol})\n\n${onchainSummary}`,
        },
      ]),
    ]);

    const verdict = computeVerdictScore(pair, holderData.concentration, gptResult);

    return NextResponse.json({
      token: {
        name: pair.baseToken.name,
        symbol: pair.baseToken.symbol,
        address: pair.baseToken.address,
        price: pair.priceUsd,
        fdv: pair.fdv,
        volume24h: pair.volume?.h24,
        priceChange24h: pair.priceChange?.h24,
        buys24h: pair.txns?.h24?.buys,
        sells24h: pair.txns?.h24?.sells,
        liquidity: pair.liquidity?.usd,
        pairCreatedAt: pair.pairCreatedAt,
        dexUrl: pair.url,
        imageUrl: pair.info?.imageUrl || null,
        headerImage: pair.info?.header || null,
        description: pair.info?.description || null,
        websites: pair.info?.websites || [],
        socials: pair.info?.socials || [],
      },
      holders: holderData,
      analysis: {
        gemini: geminiResult,
        claude: claudeResult,
        gpt: gptResult,
      },
      verdict,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Analysis failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
