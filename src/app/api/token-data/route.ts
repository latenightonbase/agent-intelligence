import { NextRequest, NextResponse } from "next/server";

const BASESCAN_API_KEY = process.env.BASESCAN_API_KEY || "";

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
  const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${address}`);
  if (!res.ok) throw new Error("DexScreener API failed");
  const data = await res.json();
  if (!data.pairs || data.pairs.length === 0) throw new Error("No pairs found for this token");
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
      (sum: number, h: { TokenHolderQuantity: string }) => sum + parseFloat(h.TokenHolderQuantity), 0
    );
    const top10Supply = holders.slice(0, 10).reduce(
      (sum: number, h: { TokenHolderQuantity: string }) => sum + parseFloat(h.TokenHolderQuantity), 0
    );
    const concentration = totalSupplyFromTop > 0 ? (top10Supply / totalSupplyFromTop) * 100 : 0;
    return {
      holderCount: holders.length >= 50 ? "50+" : holders.length,
      topHolders: holders.slice(0, 10).map((h: { TokenHolderAddress: string; TokenHolderQuantity: string }) => ({
        address: h.TokenHolderAddress, quantity: h.TokenHolderQuantity,
      })),
      concentration: Math.round(concentration * 10) / 10,
    };
  } catch {
    return { holderCount: null, topHolders: [], concentration: null };
  }
}

export async function POST(request: NextRequest) {
  try {
    const { address } = await request.json();
    if (!address || typeof address !== "string") {
      return NextResponse.json({ error: "Invalid address" }, { status: 400 });
    }

    const [pair, holderData] = await Promise.all([
      fetchDexScreener(address),
      fetchHolderData(address),
    ]);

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
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch token data";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
