import { NextRequest, NextResponse } from "next/server";

const BANKR_API_KEY = process.env.BANKR_API_KEY || "";
const BANKR_URL = "https://llm.bankr.bot/v1/chat/completions";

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

interface TokenInput {
  name: string;
  symbol: string;
  price: string;
  fdv: number;
  volume24h: number;
  priceChange24h: number;
  buys24h: number;
  sells24h: number;
  liquidity: number;
  pairCreatedAt: number;
  description: string | null;
  websites: { label: string; url: string }[];
  socials: { type: string; url: string }[];
}

interface HolderInput {
  holderCount: number | string | null;
  concentration: number | null;
}

function computeVerdictScore(
  token: TokenInput,
  concentration: number | null,
  sentimentData: string
) {
  const buys = token.buys24h || 0;
  const sells = token.sells24h || 0;
  const totalTxns = buys + sells;
  const buyRatio = totalTxns > 0 ? buys / totalTxns : 0.5;
  const holderGrowthScore = Math.min(10, Math.round(buyRatio * 12));

  const volFdvRatio = token.fdv > 0 ? (token.volume24h || 0) / token.fdv : 0;
  const volumeScore = Math.min(10, Math.round(volFdvRatio * 100));

  let concentrationScore = 5;
  if (concentration !== null) {
    if (concentration < 30) concentrationScore = 9;
    else if (concentration < 50) concentrationScore = 7;
    else if (concentration < 70) concentrationScore = 4;
    else concentrationScore = 2;
  }

  let sentimentScore = 5;
  try {
    const parsed = JSON.parse(sentimentData);
    const sentiment = parsed.social_sentiment?.toLowerCase() || parsed.sentiment?.toLowerCase() || "";
    if (sentiment.includes("positive")) sentimentScore = 8;
    else if (sentiment.includes("negative")) sentimentScore = 3;
    if (parsed.bot_activity_risk?.toLowerCase()?.includes("high")) sentimentScore -= 2;
  } catch {
    if (sentimentData.toLowerCase().includes("positive")) sentimentScore = 7;
    else if (sentimentData.toLowerCase().includes("negative")) sentimentScore = 3;
  }

  const ageMs = Date.now() - (token.pairCreatedAt || Date.now());
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  const tractionScore =
    ageDays < 1 ? 3
    : ageDays < 7 ? Math.min(10, Math.round((totalTxns / ageDays) * 0.5))
    : ageDays < 30 ? Math.min(10, Math.round((totalTxns / ageDays) * 0.3))
    : Math.min(10, Math.round((totalTxns / ageDays) * 0.2));

  const weighted =
    holderGrowthScore * 0.25 + volumeScore * 0.2 + concentrationScore * 0.2 +
    sentimentScore * 0.2 + tractionScore * 0.15;

  const score = Math.round(weighted * 10) / 10;
  let tier: string, emoji: string, label: string;
  if (score >= 8) { tier = "bullish"; emoji = "\ud83d\udfe2"; label = "Bullish Momentum"; }
  else if (score >= 5) { tier = "neutral"; emoji = "\ud83d\udfe1"; label = "Neutral / Wait"; }
  else if (score >= 3) { tier = "risky"; emoji = "\ud83d\udd34"; label = "High-Risk Speculation"; }
  else { tier = "suspicious"; emoji = "\u26a0\ufe0f"; label = "Suspicious Activity"; }

  return {
    score, tier, emoji, label,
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
    const { token, holders } = (await request.json()) as {
      token: TokenInput;
      holders: HolderInput;
    };

    const isTeddy = (token as TokenInput & { address?: string }).address?.toLowerCase() === TEDDY_ADDRESS;
    const projectDescription = isTeddy ? TEDDY_CONTEXT : (token.description || "");
    const projectWebsite = isTeddy ? TEDDY_WEBSITE : (token.websites?.[0]?.url || "");

    const onchainSummary = `
Token: ${token.name} (${token.symbol})
Chain: Base
Price: $${token.price}
FDV: $${token.fdv?.toLocaleString() || "N/A"}
24h Volume: $${token.volume24h?.toLocaleString() || "N/A"}
24h Price Change: ${token.priceChange24h || 0}%
24h Buys: ${token.buys24h || 0}
24h Sells: ${token.sells24h || 0}
Liquidity: $${token.liquidity?.toLocaleString() || "N/A"}
Holder count (from top 50): ${holders.holderCount || "Unknown"}
Top 10 holder concentration: ${holders.concentration !== null ? holders.concentration + "%" : "Unknown"}
Pair created: ${token.pairCreatedAt ? new Date(token.pairCreatedAt).toISOString().split("T")[0] : "Unknown"}
${projectDescription ? `Project description: ${projectDescription}` : ""}
${projectWebsite ? `Website: ${projectWebsite}` : ""}
    `.trim();

    // All 3 models in parallel
    const [geminiResult, claudeResult, gptResult] = await Promise.all([
      callBankr("gemini-2.5-flash", [{
        role: "user",
        content: `In 2-3 sentences explain what this project is, what it is trying to build, and who it is for. Use the token name, website content if available, and any social links provided. Do not summarize price data or trading metrics — your only job is to explain the project's purpose and mission in plain English that a non-crypto person could understand. ${AGENT_TOKEN_GUIDANCE}${isTeddy ? `\n\nIMPORTANT CONTEXT: ${TEDDY_CONTEXT}` : ""}\n\n${onchainSummary}`,
      }]),
      callBankr("claude-sonnet-4-5", [{
        role: "user",
        content: `You are Agent Intelligence, an AI analyst for crypto tokens. This token was launched on Base. ${AGENT_TOKEN_GUIDANCE} Your job is to explain what this project is and whether its trading activity looks legitimate. Start with what the project does based on its name, description, and website if available. Then assess whether trading activity looks organic or suspicious. Be direct and opinionated. Do not flag low volume on new tokens as automatically suspicious — early stage projects have low volume by definition. Focus on: what is this, does it have a real team or community, does the trading look real. Do not use markdown formatting like ** or ## — write in plain text only.${isTeddy ? `\n\nIMPORTANT CONTEXT: ${TEDDY_CONTEXT}` : ""}\n\n${onchainSummary}`,
      }]),
      callBankr("gpt-5-mini", [{
        role: "user",
        content: `Based on this token's data and your knowledge of crypto Twitter sentiment around tokens like this, assess: social sentiment (positive/negative/neutral), bot activity risk, team credibility signals, and overall red flags. Return structured JSON with keys: social_sentiment, sentiment_reasoning, bot_activity_risk, team_credibility, red_flags (array), green_flags (array), overall_risk_level.\n\nToken: ${token.name} ($${token.symbol})\n\n${onchainSummary}`,
      }]),
    ]);

    const verdict = computeVerdictScore(token, holders.concentration, gptResult);

    return NextResponse.json({
      analysis: { gemini: geminiResult, claude: claudeResult, gpt: gptResult },
      verdict,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "AI analysis failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
