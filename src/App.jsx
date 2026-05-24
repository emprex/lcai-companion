import { useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import { Wallet, Target, PoundSterling, TrendingUp, Plus, Trash2, AlertTriangle, RefreshCw, Wifi, WifiOff, Clock, Newspaper, ExternalLink, Activity, Search, Droplets, ArrowRightLeft, Bell, Brain, Gauge, ShieldCheck, Download, Upload, Database, RotateCcw, BarChart3, Calculator, BellRing, Siren, Save, Rocket, Coins, Scale } from "lucide-react";
import { motion } from "framer-motion";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";

const LCAI_CONTRACT = "0x9ca8530ca349c966fe9ef903df17a75b8a778927";
const TARGET_TOKENS = 1_000_000;
const WEEKLY_DCA_GBP = 50;
const COINGECKO_PRICE_URL = `https://api.coingecko.com/api/v3/simple/token_price/ethereum?contract_addresses=${LCAI_CONTRACT}&vs_currencies=usd,gbp&include_24hr_change=true&include_24hr_vol=true&include_last_updated_at=true`;
const FORUM_ANNOUNCEMENTS_URL = "/forum-api/c/announcements/5.json";
const DEFAULT_WHALE_WATCHLIST = [
  {
    label: "Uniswap V3 LCAI/WETH pool",
    address: "0x0d047a370611437a1b8e6c2a95ea36f69fdda3be",
    type: "Liquidity pool",
  },
];
const TRANSFER_EVENT_ABI = ["event Transfer(address indexed from, address indexed to, uint256 value)"];
const DEFAULT_TRANSFER_BLOCK_RANGE = 2000;
const DEFAULT_WHALE_TRANSFER_THRESHOLD = 1_000_000;

function shortenAddress(address = "") {
  if (!address) return "—";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function classifyNews(title = "") {
  const text = title.toLowerCase();
  if (/(kraken|mexc|bitmart|tapbit|exchange|listing|cex)/.test(text)) return "Listing watch";
  if (/(mainnet|bridge|rpc|explorer|worker|validator|toolkit)/.test(text)) return "Build update";
  if (/(dao|governance|proposal|vote|treasury|liquidity)/.test(text)) return "Governance";
  if (/(audit|security|bug|fix|risk)/.test(text)) return "Security";
  return "General";
}

function formatDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildHealthReport({ priceChange24h, volume24hUsd, newsItems, largeTransfers, whaleItems }) {
  let score = 50;
  const positives = [];
  const risks = [];

  if (typeof priceChange24h === "number") {
    if (priceChange24h >= 10) {
      score += 15;
      positives.push("Strong 24h price momentum.");
    } else if (priceChange24h >= 3) {
      score += 8;
      positives.push("Positive 24h price momentum.");
    } else if (priceChange24h <= -10) {
      score -= 15;
      risks.push("Heavy 24h price weakness.");
    } else if (priceChange24h <= -3) {
      score -= 8;
      risks.push("Short-term price weakness.");
    }
  } else {
    risks.push("24h price change not loaded yet.");
  }

  if (typeof volume24hUsd === "number") {
    if (volume24hUsd >= 500000) {
      score += 15;
      positives.push("Volume is strong enough for better confirmation.");
    } else if (volume24hUsd >= 250000) {
      score += 8;
      positives.push("Volume is improving.");
    } else if (volume24hUsd < 50000) {
      score -= 15;
      risks.push("Volume is very low; liquidity risk is high.");
    } else if (volume24hUsd < 100000) {
      score -= 8;
      risks.push("Volume is still low.");
    }
  } else {
    risks.push("24h volume not loaded yet.");
  }

  const hasListingNews = newsItems.some((item) => item.category === "Listing watch");
  const hasBuildNews = newsItems.some((item) => item.category === "Build update");
  const hasGovernanceNews = newsItems.some((item) => item.category === "Governance");

  if (hasListingNews) {
    score += 12;
    positives.push("Recent official posts include listing/exchange keywords.");
  }
  if (hasBuildNews) {
    score += 6;
    positives.push("Recent official posts include build/mainnet/tooling updates.");
  }
  if (hasGovernanceNews) {
    score += 4;
    positives.push("Governance or treasury activity is visible.");
  }
  if (!newsItems.length) {
    risks.push("Official news feed not loaded yet.");
  }

  const hugeTransfers = largeTransfers.filter((tx) => tx.amount >= 5000000);
  const mediumTransfers = largeTransfers.filter((tx) => tx.amount >= 1000000);

  if (hugeTransfers.length) {
    score -= 10;
    risks.push(`${hugeTransfers.length} very large transfer(s) above 5M LCAI detected. Investigate on Etherscan.`);
  } else if (mediumTransfers.length) {
    score -= 4;
    risks.push(`${mediumTransfers.length} large transfer(s) above 1M LCAI detected. Monitor direction.`);
  }

  const pool = whaleItems.find((item) => item.type === "Liquidity pool");

  if (typeof pool?.balance === "number") {
    if (pool.balance >= 100000000) {
      score += 8;
      positives.push("Main liquidity pool still holds a large LCAI balance.");
    } else if (pool.balance < 50000000) {
      score -= 10;
      risks.push("Main liquidity pool balance looks reduced; liquidity risk may be higher.");
    }
  } else {
    risks.push("Liquidity pool balance not refreshed yet.");
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let status = "AMBER";
  let verdict = "HOLD / normal £50 DCA only";

  if (score >= 75) {
    status = "GREEN";
    verdict = "Healthy enough for normal £50 DCA";
  } else if (score < 55) {
    status = "RED";
    verdict = "Pause extra buying; wait for better confirmation";
  }

  return { score, status, verdict, positives, risks };
}

function downloadTextFile(filename, content, mimeType = "text/plain") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function parseSimpleCsv(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length <= 1) return [];

  return lines
    .slice(1)
    .map((line) => {
      const columns = line.match(/("(?:""|[^"])*"|[^,]+)/g)?.map((value) =>
        value.replace(/^"|"$/g, "").replaceAll('""', '"')
      ) || [];

      return {
        id: crypto.randomUUID(),
        date: columns[0] || new Date().toISOString().slice(0, 10),
        tokens: Number(columns[1] || 0),
        gbp: Number(columns[2] || 0),
      };
    })
    .filter((row) => row.tokens > 0 && row.gbp > 0);
}

function cleanWhaleForStorage(item) {
  return {
    label: item.label || "Custom wallet",
    address: item.address,
    type: item.type || "Manual watch",
  };
}

const ERC20_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

function formatNumber(value, decimals = 2) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-GB", {
    maximumFractionDigits: decimals,
    minimumFractionDigits: decimals,
  }).format(value);
}

function buildDcaChartData(purchaseHistory) {
  let cumulativeTokens = 0;
  let cumulativeGbp = 0;

  return [...purchaseHistory]
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((item) => {
      cumulativeTokens += Number(item.tokens || 0);
      cumulativeGbp += Number(item.gbp || 0);

      return {
        date: item.date,
        tokens: Math.round(cumulativeTokens),
        invested: Number(cumulativeGbp.toFixed(2)),
        avgPrice: cumulativeTokens ? Number((cumulativeGbp / cumulativeTokens).toFixed(6)) : 0,
      };
    });
}

function estimateMilestoneDate(weeksFromNow) {
  if (!Number.isFinite(weeksFromNow) || weeksFromNow <= 0) return "Reached";

  const date = new Date();
  date.setDate(date.getDate() + Math.ceil(weeksFromNow * 7));

  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const DEFAULT_ALERT_SETTINGS = {
  priceAbove: 0.005,
  priceBelow: 0.0035,
  volumeAbove: 300000,
  transferAbove: 1000000,
  enableListingNews: true,
  enableRedHealth: true,
  browserNotifications: false,
  autoCheck: true,
};

function loadAlertSettings() {
  try {
    const saved = localStorage.getItem("lcai_alert_settings_v1");
    return saved ? { ...DEFAULT_ALERT_SETTINGS, ...JSON.parse(saved) } : DEFAULT_ALERT_SETTINGS;
  } catch {
    return DEFAULT_ALERT_SETTINGS;
  }
}

function buildAlertEvents({ lcaiPriceUsd, volume24hUsd, newsItems, largeTransfers, healthReport, alertSettings }) {
  const events = [];

  if (alertSettings.priceAbove && lcaiPriceUsd >= Number(alertSettings.priceAbove)) {
    events.push({
      type: "Price breakout",
      severity: "positive",
      message: `LCAI is above your breakout alert: $${Number(alertSettings.priceAbove).toFixed(6)}.`,
    });
  }

  if (alertSettings.priceBelow && lcaiPriceUsd <= Number(alertSettings.priceBelow)) {
    events.push({
      type: "Price danger",
      severity: "risk",
      message: `LCAI is below your danger alert: $${Number(alertSettings.priceBelow).toFixed(6)}.`,
    });
  }

  if (alertSettings.volumeAbove && typeof volume24hUsd === "number" && volume24hUsd >= Number(alertSettings.volumeAbove)) {
    events.push({
      type: "Volume spike",
      severity: "positive",
      message: `24h volume is above $${formatNumber(Number(alertSettings.volumeAbove), 0)}.`,
    });
  }

  if (alertSettings.enableListingNews) {
    const listingItems = newsItems.filter((item) => item.category === "Listing watch");
    if (listingItems.length) {
      events.push({
        type: "Listing news",
        severity: "positive",
        message: `${listingItems.length} official update(s) mention exchange/listing keywords.`,
      });
    }
  }

  const largeWhaleTransfers = largeTransfers.filter((tx) => tx.amount >= Number(alertSettings.transferAbove || 0));
  if (alertSettings.transferAbove && largeWhaleTransfers.length) {
    events.push({
      type: "Whale transfer",
      severity: "risk",
      message: `${largeWhaleTransfers.length} transfer(s) above ${formatNumber(Number(alertSettings.transferAbove), 0)} LCAI detected.`,
    });
  }

  if (alertSettings.enableRedHealth && healthReport?.status === "RED") {
    events.push({
      type: "Health score RED",
      severity: "risk",
      message: "LCAI health score is RED. Do not add extra until conditions improve.",
    });
  }

  return events;
}

function buildScenarioRows({ balance, totalInvested }) {
  const prices = [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 20];

  return prices.map((price) => {
    const valueUsd = balance * price;
    const valueGbp = valueUsd / 1.27;
    const profitGbp = valueGbp - totalInvested;
    const multiple = totalInvested > 0 ? valueGbp / totalInvested : 0;

    return {
      price,
      valueUsd,
      valueGbp,
      profitGbp,
      multiple,
    };
  });
}

function calculateRecoveryTokens(totalInvestedGbp, targetPriceUsd, gbpUsd = 1.27) {
  if (!totalInvestedGbp || !targetPriceUsd) return 0;
  const targetPriceGbp = targetPriceUsd / gbpUsd;
  return totalInvestedGbp / targetPriceGbp;
}

export default function LcaiCompanionPhase1() {
  const [walletAddress, setWalletAddress] = useState("");
  const [chainId, setChainId] = useState(null);
  const [balance, setBalance] = useState(0);
  const [status, setStatus] = useState("Connect MetaMask to read your LCAI balance.");
  const [loading, setLoading] = useState(false);

  const [lcaiPriceUsd, setLcaiPriceUsd] = useState(0.00405);
  const [gbpUsd, setGbpUsd] = useState(1.27);
  const [manualTokens, setManualTokens] = useState("");
  const [priceStatus, setPriceStatus] = useState("Live price not loaded yet.");
  const [priceLoading, setPriceLoading] = useState(false);
  const [priceIsLive, setPriceIsLive] = useState(false);
  const [lastPriceUpdate, setLastPriceUpdate] = useState(null);
  const [priceChange24h, setPriceChange24h] = useState(null);
  const [volume24hUsd, setVolume24hUsd] = useState(null);
  const [newsItems, setNewsItems] = useState([]);
  const [newsStatus, setNewsStatus] = useState("Official news not loaded yet.");
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsLastUpdate, setNewsLastUpdate] = useState(null);
  const [whaleItems, setWhaleItems] = useState(DEFAULT_WHALE_WATCHLIST.map((item) => ({ ...item, balance: null, valueUsd: null })));
  const [whaleStatus, setWhaleStatus] = useState("Whale tracker not loaded yet.");
  const [whaleLoading, setWhaleLoading] = useState(false);
  const [customWhaleAddress, setCustomWhaleAddress] = useState("");
  const [largeTransfers, setLargeTransfers] = useState([]);
  const [transferStatus, setTransferStatus] = useState("Large transfer scanner not loaded yet.");
  const [transferLoading, setTransferLoading] = useState(false);
  const [transferThreshold, setTransferThreshold] = useState(DEFAULT_WHALE_TRANSFER_THRESHOLD);
  const [transferBlockRange, setTransferBlockRange] = useState(DEFAULT_TRANSFER_BLOCK_RANGE);
  const [manualGbp, setManualGbp] = useState("50");
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  const [alertSettings, setAlertSettings] = useState(loadAlertSettings);
  const [alertEvents, setAlertEvents] = useState([]);
  const [alertStatus, setAlertStatus] = useState("Alerts not checked yet.");
  const [alertsLastChecked, setAlertsLastChecked] = useState(null);
  const [notificationPermission, setNotificationPermission] = useState(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  useEffect(() => {
    const saved = localStorage.getItem("lcai_purchase_history_v1");
    if (saved) {
      try {
        setPurchaseHistory(JSON.parse(saved));
      } catch {
        setPurchaseHistory([]);
      }
    }

    const savedWhales = localStorage.getItem("lcai_whale_watchlist_v1");
    if (savedWhales) {
      try {
        const parsed = JSON.parse(savedWhales);
        const pool = DEFAULT_WHALE_WATCHLIST[0];
        const custom = parsed.filter((item) => item.address?.toLowerCase() !== pool.address.toLowerCase());
        setWhaleItems([pool, ...custom].map((item) => ({ ...item, balance: null, valueUsd: null })));
      } catch {
        setWhaleItems(DEFAULT_WHALE_WATCHLIST.map((item) => ({ ...item, balance: null, valueUsd: null })));
      }
    }
  }, []);

  useEffect(() => {
    localStorage.setItem("lcai_purchase_history_v1", JSON.stringify(purchaseHistory));
  }, [purchaseHistory]);

  useEffect(() => {
    localStorage.setItem("lcai_whale_watchlist_v1", JSON.stringify(whaleItems.map(cleanWhaleForStorage)));
  }, [whaleItems]);

  useEffect(() => {
    localStorage.setItem("lcai_alert_settings_v1", JSON.stringify(alertSettings));
  }, [alertSettings]);

  useEffect(() => {
    fetchLivePrice();
    const timer = setInterval(fetchLivePrice, 120000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    fetchOfficialNews();
    const timer = setInterval(fetchOfficialNews, 600000);
    return () => clearInterval(timer);
  }, []);

  async function fetchLivePrice() {
    try {
      setPriceLoading(true);
      setPriceStatus("Loading live LCAI price from CoinGecko...");

      const response = await fetch(COINGECKO_PRICE_URL, {
        headers: { accept: "application/json" },
      });

      if (!response.ok) {
        throw new Error(`CoinGecko returned ${response.status}`);
      }

      const data = await response.json();
      const tokenData = data[LCAI_CONTRACT.toLowerCase()];

      if (!tokenData?.usd || !tokenData?.gbp) {
        throw new Error("LCAI price not found in CoinGecko response.");
      }

      setLcaiPriceUsd(Number(tokenData.usd));
      setGbpUsd(Number(tokenData.usd) / Number(tokenData.gbp));
      setPriceChange24h(typeof tokenData.usd_24h_change === "number" ? tokenData.usd_24h_change : null);
      setVolume24hUsd(typeof tokenData.usd_24h_vol === "number" ? tokenData.usd_24h_vol : null);
      setLastPriceUpdate(tokenData.last_updated_at ? new Date(tokenData.last_updated_at * 1000) : new Date());
      setPriceIsLive(true);
      setPriceStatus("Live price loaded. Auto-refresh every 2 minutes.");
    } catch (error) {
      setPriceIsLive(false);
      setPriceStatus(`${error?.message || "Live price failed"}. Manual price remains available.`);
    } finally {
      setPriceLoading(false);
    }
  }

  async function fetchOfficialNews() {
    try {
      setNewsLoading(true);
      setNewsStatus("Loading official Lightchain AI forum updates...");

      const response = await fetch(FORUM_ANNOUNCEMENTS_URL, {
        headers: { accept: "application/json" },
      });

      if (!response.ok) {
        throw new Error(`Forum returned ${response.status}`);
      }

      const data = await response.json();
      const topics = data?.topic_list?.topics || [];

      if (!topics.length) {
        throw new Error("No announcement topics found.");
      }

      const parsed = topics.slice(0, 8).map((topic) => ({
        id: topic.id,
        title: topic.title,
        slug: topic.slug,
        createdAt: topic.created_at,
        bumpedAt: topic.bumped_at,
        posts: topic.posts_count,
        views: topic.views,
        likes: topic.like_count,
        category: classifyNews(topic.title),
        url: `https://forum.lightchain.ai/t/${topic.slug}/${topic.id}`,
      }));

      setNewsItems(parsed);
      setNewsLastUpdate(new Date());
      setNewsStatus("Official forum announcements loaded. Auto-refresh every 10 minutes.");
    } catch (error) {
      setNewsStatus(`${error?.message || "News load failed"}. Check the forum manually if needed.`);
    } finally {
      setNewsLoading(false);
    }
  }

  async function fetchWhaleBalances() {
    if (!window.ethereum) {
      setWhaleStatus("MetaMask is needed to read live on-chain whale balances.");
      return;
    }

    try {
      setWhaleLoading(true);
      setWhaleStatus("Reading LCAI whale balances from Ethereum...");

      const provider = new ethers.BrowserProvider(window.ethereum);
      const network = await provider.getNetwork();

      if (Number(network.chainId) !== 1) {
        setWhaleStatus("Switch MetaMask to Ethereum Mainnet to read real LCAI whale balances.");
        setWhaleLoading(false);
        return;
      }

      const contract = new ethers.Contract(LCAI_CONTRACT, ERC20_ABI, provider);
      const decimals = await contract.decimals();

      const updated = await Promise.all(
        whaleItems.map(async (item) => {
          if (!ethers.isAddress(item.address)) {
            return { ...item, balance: null, valueUsd: null, error: "Invalid address" };
          }

          const raw = await contract.balanceOf(item.address);
          const balanceValue = Number(ethers.formatUnits(raw, decimals));

          return {
            ...item,
            balance: balanceValue,
            valueUsd: balanceValue * lcaiPriceUsd,
            error: null,
          };
        })
      );

      setWhaleItems(updated);
      setWhaleStatus("Whale balances loaded from Ethereum. Refresh after large moves or news.");
    } catch (error) {
      setWhaleStatus(error?.message || "Could not load whale balances.");
    } finally {
      setWhaleLoading(false);
    }
  }

  function addCustomWhaleAddress() {
    const address = customWhaleAddress.trim();

    if (!ethers.isAddress(address)) {
      setWhaleStatus("Enter a valid Ethereum wallet or contract address.");
      return;
    }

    const exists = whaleItems.some((item) => item.address.toLowerCase() === address.toLowerCase());
    if (exists) {
      setWhaleStatus("This address is already in your whale watchlist.");
      return;
    }

    setWhaleItems((prev) => [
      ...prev,
      {
        label: "Custom wallet",
        address,
        type: "Manual watch",
        balance: null,
        valueUsd: null,
      },
    ]);
    setCustomWhaleAddress("");
    setWhaleStatus("Address added. Click refresh whale balances.");
  }

  function removeWhaleAddress(address) {
    setWhaleItems((prev) => prev.filter((item) => item.address.toLowerCase() !== address.toLowerCase()));
    setWhaleStatus("Address removed from local whale watchlist.");
  }

  async function scanLargeTransfers() {
    if (!window.ethereum) {
      setTransferStatus("MetaMask is needed to scan recent on-chain transfers.");
      return;
    }

    try {
      setTransferLoading(true);
      setTransferStatus("Scanning recent LCAI transfers from Ethereum logs...");

      const provider = new ethers.BrowserProvider(window.ethereum);
      const network = await provider.getNetwork();

      if (Number(network.chainId) !== 1) {
        setTransferStatus("Switch MetaMask to Ethereum Mainnet to scan real LCAI transfers.");
        setTransferLoading(false);
        return;
      }

      const latestBlock = await provider.getBlockNumber();
      const safeRange = Math.max(100, Math.min(Number(transferBlockRange) || DEFAULT_TRANSFER_BLOCK_RANGE, 5000));
      const fromBlock = Math.max(0, latestBlock - safeRange);

      const contract = new ethers.Contract(LCAI_CONTRACT, TRANSFER_EVENT_ABI, provider);
      const decimalsContract = new ethers.Contract(LCAI_CONTRACT, ERC20_ABI, provider);
      const decimals = await decimalsContract.decimals();
      const filter = contract.filters.Transfer();
      const events = await contract.queryFilter(filter, fromBlock, latestBlock);

      const threshold = Math.max(0, Number(transferThreshold) || DEFAULT_WHALE_TRANSFER_THRESHOLD);
      const parsed = events
        .map((event) => {
          const amount = Number(ethers.formatUnits(event.args.value, decimals));
          return {
            hash: event.transactionHash,
            blockNumber: event.blockNumber,
            from: event.args.from,
            to: event.args.to,
            amount,
            valueUsd: amount * lcaiPriceUsd,
          };
        })
        .filter((event) => event.amount >= threshold)
        .sort((a, b) => b.blockNumber - a.blockNumber)
        .slice(0, 20);

      setLargeTransfers(parsed);
      setTransferStatus(`Scanned ${safeRange} blocks. Found ${parsed.length} transfers above ${formatNumber(threshold, 0)} LCAI.`);
    } catch (error) {
      setTransferStatus(`${error?.message || "Transfer scan failed"}. Try a smaller block range like 500.`);
    } finally {
      setTransferLoading(false);
    }
  }

  function exportDcaCsv() {
    const header = ["date", "tokens", "gbp", "price_per_token_gbp"];
    const rows = purchaseHistory.map((item) => [
      item.date,
      item.tokens,
      item.gbp,
      Number(item.gbp) / Number(item.tokens),
    ]);

    const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    downloadTextFile(`lcai-dca-journal-${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv");
    setStatus("DCA journal exported as CSV.");
  }

  function exportFullBackup() {
    const backup = {
      app: "LCAI Companion",
      version: 1,
      exportedAt: new Date().toISOString(),
      purchaseHistory,
      whaleWatchlist: whaleItems.map(cleanWhaleForStorage),
      settings: {
        lcaiPriceUsd,
        gbpUsd,
        transferThreshold: Number(transferThreshold),
        transferBlockRange: Number(transferBlockRange),
      },
    };

    downloadTextFile(
      `lcai-companion-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(backup, null, 2),
      "application/json"
    );
    setStatus("Full app backup exported as JSON.");
  }

  function importDcaCsv(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();

    reader.onload = () => {
      try {
        const imported = parseSimpleCsv(String(reader.result || ""));
        if (!imported.length) throw new Error("No valid DCA rows found.");

        setPurchaseHistory((prev) => [...imported, ...prev]);
        setStatus(`Imported ${imported.length} DCA row(s) from CSV.`);
      } catch (error) {
        setStatus(error?.message || "Could not import CSV.");
      } finally {
        event.target.value = "";
      }
    };

    reader.readAsText(file);
  }

  function importFullBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();

    reader.onload = () => {
      try {
        const backup = JSON.parse(String(reader.result || "{}"));

        if (Array.isArray(backup.purchaseHistory)) {
          setPurchaseHistory(backup.purchaseHistory);
        }

        if (Array.isArray(backup.whaleWatchlist)) {
          const pool = DEFAULT_WHALE_WATCHLIST[0];
          const custom = backup.whaleWatchlist.filter((item) => item.address?.toLowerCase() !== pool.address.toLowerCase());
          setWhaleItems([pool, ...custom].map((item) => ({ ...item, balance: null, valueUsd: null })));
        }

        if (backup.settings) {
          if (backup.settings.lcaiPriceUsd) setLcaiPriceUsd(Number(backup.settings.lcaiPriceUsd));
          if (backup.settings.gbpUsd) setGbpUsd(Number(backup.settings.gbpUsd));
          if (backup.settings.transferThreshold) setTransferThreshold(Number(backup.settings.transferThreshold));
          if (backup.settings.transferBlockRange) setTransferBlockRange(Number(backup.settings.transferBlockRange));
        }

        setStatus("Full app backup imported successfully.");
      } catch (error) {
        setStatus(error?.message || "Could not import backup.");
      } finally {
        event.target.value = "";
      }
    };

    reader.readAsText(file);
  }

  function resetLocalAppData() {
    const confirmed = window.confirm("Reset DCA journal and custom whale watchlist on this browser? This cannot be undone unless you exported a backup.");
    if (!confirmed) return;

    setPurchaseHistory([]);
    setWhaleItems(DEFAULT_WHALE_WATCHLIST.map((item) => ({ ...item, balance: null, valueUsd: null })));
    localStorage.removeItem("lcai_purchase_history_v1");
    localStorage.removeItem("lcai_whale_watchlist_v1");
    setStatus("Local app data reset. Your wallet and tokens were not touched.");
  }

  function updateAlertSetting(field, value) {
    setAlertSettings((prev) => ({
      ...prev,
      [field]: value,
    }));
  }

  async function requestBrowserNotifications() {
    if (typeof Notification === "undefined") {
      setAlertStatus("Browser notifications are not supported here.");
      setNotificationPermission("unsupported");
      return;
    }

    const permission = await Notification.requestPermission();
    setNotificationPermission(permission);

    if (permission === "granted") {
      updateAlertSetting("browserNotifications", true);
      setAlertStatus("Browser notifications enabled.");
    } else {
      updateAlertSetting("browserNotifications", false);
      setAlertStatus("Browser notifications not allowed.");
    }
  }

  function checkAlertsNow() {
    setAlertEvents(activeAlertEvents);
    setAlertsLastChecked(new Date());
    setAlertStatus(activeAlertEvents.length ? `${activeAlertEvents.length} active alert(s).` : "No active alerts.");

    if (
      alertSettings.browserNotifications &&
      notificationPermission === "granted" &&
      typeof Notification !== "undefined" &&
      activeAlertEvents.length
    ) {
      activeAlertEvents.slice(0, 3).forEach((event) => {
        new Notification(`LCAI alert: ${event.type}`, {
          body: event.message,
        });
      });
    }
  }

  async function connectWallet() {
    if (!window.ethereum) {
      setStatus("MetaMask not detected. Install MetaMask or open this app inside the MetaMask browser.");
      return;
    }

    try {
      setLoading(true);
      const provider = new ethers.BrowserProvider(window.ethereum);
      await provider.send("eth_requestAccounts", []);
      const signer = await provider.getSigner();
      const address = await signer.getAddress();
      const network = await provider.getNetwork();

      setWalletAddress(address);
      setChainId(Number(network.chainId));
      await refreshBalance(address, provider);
      setStatus("Wallet connected. Balance loaded from Ethereum.");
    } catch (error) {
      setStatus(error?.message || "Wallet connection failed.");
    } finally {
      setLoading(false);
    }
  }

  async function refreshBalance(address = walletAddress, existingProvider = null) {
    if (!address) return;

    try {
      setLoading(true);
      const provider = existingProvider || new ethers.BrowserProvider(window.ethereum);
      const contract = new ethers.Contract(LCAI_CONTRACT, ERC20_ABI, provider);
      const decimals = await contract.decimals();
      const raw = await contract.balanceOf(address);
      const parsed = Number(ethers.formatUnits(raw, decimals));
      setBalance(parsed);
      setStatus("LCAI balance refreshed.");
    } catch (error) {
      setStatus(error?.message || "Could not read token balance.");
    } finally {
      setLoading(false);
    }
  }

  function addPurchase() {
    const tokens = Number(manualTokens);
    const gbp = Number(manualGbp);

    if (!tokens || !gbp || tokens <= 0 || gbp <= 0) {
      setStatus("Enter a valid token amount and GBP amount first.");
      return;
    }

    setPurchaseHistory((prev) => [
      {
        id: crypto.randomUUID(),
        date: new Date().toISOString().slice(0, 10),
        tokens,
        gbp,
      },
      ...prev,
    ]);

    setManualTokens("");
    setManualGbp("50");
    setStatus("Purchase added to your local DCA journal.");
  }

  function clearHistory() {
    setPurchaseHistory([]);
    setStatus("DCA journal cleared from this browser.");
  }

  const stats = useMemo(() => {
    const valueUsd = balance * lcaiPriceUsd;
    const valueGbp = gbpUsd ? valueUsd / gbpUsd : 0;
    const progress = Math.min((balance / TARGET_TOKENS) * 100, 100);
    const remaining = Math.max(TARGET_TOKENS - balance, 0);
    const weeklyTokens = lcaiPriceUsd > 0 ? (WEEKLY_DCA_GBP * gbpUsd) / lcaiPriceUsd : 0;
    const weeksToTarget = weeklyTokens > 0 ? remaining / weeklyTokens : 0;

    const totalInvested = purchaseHistory.reduce((sum, p) => sum + Number(p.gbp || 0), 0);
    const totalLoggedTokens = purchaseHistory.reduce((sum, p) => sum + Number(p.tokens || 0), 0);
    const avgBuyPriceGbp = totalLoggedTokens > 0 ? totalInvested / totalLoggedTokens : 0;
    const avgBuyPriceUsd = avgBuyPriceGbp * gbpUsd;
    const loggedTokenValueGbp = gbpUsd ? (totalLoggedTokens * lcaiPriceUsd) / gbpUsd : 0;
    const loggedPnLGbp = loggedTokenValueGbp - totalInvested;
    const loggedPnLPercent = totalInvested > 0 ? (loggedPnLGbp / totalInvested) * 100 : 0;

    return {
      valueUsd,
      valueGbp,
      progress,
      remaining,
      weeklyTokens,
      weeksToTarget,
      totalInvested,
      totalLoggedTokens,
      avgBuyPriceGbp,
      avgBuyPriceUsd,
      loggedTokenValueGbp,
      loggedPnLGbp,
      loggedPnLPercent,
    };
  }, [balance, lcaiPriceUsd, gbpUsd, purchaseHistory]);

  const healthReport = useMemo(() => {
    return buildHealthReport({ priceChange24h, volume24hUsd, newsItems, largeTransfers, whaleItems });
  }, [priceChange24h, volume24hUsd, newsItems, largeTransfers, whaleItems]);

  const dcaChartData = useMemo(() => buildDcaChartData(purchaseHistory), [purchaseHistory]);

  const milestoneRows = useMemo(() => {
    return [50000, 100000, 250000, 500000, 1000000].map((target) => {
      const remainingTokens = Math.max(target - balance, 0);
      const weeks = stats.weeklyTokens > 0 ? remainingTokens / stats.weeklyTokens : 0;

      return {
        target,
        remainingTokens,
        weeks,
        date: estimateMilestoneDate(weeks),
      };
    });
  }, [balance, stats.weeklyTokens]);

  const activeAlertEvents = useMemo(() => {
    return buildAlertEvents({
      lcaiPriceUsd,
      volume24hUsd,
      newsItems,
      largeTransfers,
      healthReport,
      alertSettings,
    });
  }, [lcaiPriceUsd, volume24hUsd, newsItems, largeTransfers, healthReport, alertSettings]);

  useEffect(() => {
    if (!alertSettings.autoCheck) return;

    setAlertEvents(activeAlertEvents);
    setAlertsLastChecked(new Date());
    setAlertStatus(activeAlertEvents.length ? `${activeAlertEvents.length} active alert(s).` : "No active alerts.");
  }, [activeAlertEvents, alertSettings.autoCheck]);

  const scenarioRows = useMemo(() => {
    return buildScenarioRows({
      balance,
      totalInvested: stats.totalInvested,
    });
  }, [balance, stats.totalInvested]);

  const recoveryTokensAt10c = calculateRecoveryTokens(stats.totalInvested, 0.10, gbpUsd);
  const recoveryTokensAt1 = calculateRecoveryTokens(stats.totalInvested, 1, gbpUsd);

  const isEthereum = chainId === 1;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-2xl"
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-sm uppercase tracking-[0.25em] text-slate-400">Phase 1</p>
              <h1 className="text-3xl md:text-5xl font-bold mt-2">LCAI Companion</h1>
              <p className="text-slate-300 mt-3 max-w-2xl">
                Track your LCAI wallet, your £50 weekly DCA plan, and progress toward the 1,000,000 token target.
              </p>
            </div>

            <button
              onClick={connectWallet}
              disabled={loading}
              className="rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 disabled:opacity-60 flex items-center gap-2 justify-center"
            >
              <Wallet size={18} /> {walletAddress ? "Wallet connected" : "Connect MetaMask"}
            </button>
          </div>

          <div className="mt-5 rounded-2xl bg-slate-950/80 border border-slate-800 p-4 text-sm text-slate-300">
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <span>{status}</span>

              {walletAddress && (
                <button
                  onClick={() => refreshBalance()}
                  disabled={loading}
                  className="rounded-xl border border-slate-700 px-3 py-2 hover:bg-slate-800 flex items-center gap-2 w-fit"
                >
                  <RefreshCw size={15} /> Refresh balance
                </button>
              )}
            </div>

            {walletAddress && (
              <div className="mt-3 text-xs text-slate-500 break-all">
                Wallet: {walletAddress} · Chain ID: {chainId || "—"}
              </div>
            )}

            {walletAddress && !isEthereum && (
              <div className="mt-3 flex gap-2 rounded-xl bg-amber-500/10 border border-amber-400/30 p-3 text-amber-200">
                <AlertTriangle size={18} />
                <span>You are not on Ethereum Mainnet. Switch to Ethereum to read the real ERC-20 LCAI balance.</span>
              </div>
            )}
          </div>
        </motion.div>

        <div className="grid gap-4 md:grid-cols-4">
          <MetricCard icon={<Wallet />} label="LCAI balance" value={formatNumber(balance, 2)} sub="Read from MetaMask" />
          <MetricCard icon={<PoundSterling />} label="Value GBP" value={`£${formatNumber(stats.valueGbp, 2)}`} sub={`$${formatNumber(stats.valueUsd, 2)} USD`} />
          <MetricCard icon={<Target />} label="Target progress" value={`${formatNumber(stats.progress, 2)}%`} sub={`${formatNumber(stats.remaining, 0)} left`} />
          <MetricCard icon={<TrendingUp />} label="Weeks to 1M" value={formatNumber(stats.weeksToTarget, 1)} sub={`~${formatNumber(stats.weeklyTokens, 0)} LCAI/week`} />
          <MetricCard icon={priceIsLive ? <Wifi /> : <WifiOff />} label="Live price" value={`$${Number(lcaiPriceUsd).toFixed(6)}`} sub={priceIsLive ? "CoinGecko live" : "Manual fallback"} />
          <MetricCard icon={<TrendingUp />} label="24h change" value={priceChange24h === null ? "—" : `${priceChange24h.toFixed(2)}%`} sub="USD price change" />
          <MetricCard icon={<Clock />} label="24h volume" value={volume24hUsd === null ? "—" : `$${formatNumber(volume24hUsd, 0)}`} sub={lastPriceUpdate ? `Updated ${lastPriceUpdate.toLocaleTimeString()}` : "Waiting for data"} />
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-2xl font-bold">Live market price</h2>
              <p className="text-slate-300 mt-2">{priceStatus}</p>
              {lastPriceUpdate && (
                <p className="text-sm text-slate-500 mt-1">Last update: {lastPriceUpdate.toLocaleString()}</p>
              )}
            </div>
            <button
              onClick={fetchLivePrice}
              disabled={priceLoading}
              className="rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 disabled:opacity-60 flex items-center gap-2 justify-center"
            >
              <RefreshCw size={18} /> {priceLoading ? "Refreshing..." : "Refresh live price"}
            </button>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
            <h2 className="text-2xl font-bold">1,000,000 LCAI progress</h2>

            <div className="mt-5 h-5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-white rounded-full transition-all duration-500"
                style={{ width: `${Math.min(stats.progress, 100)}%` }}
              />
            </div>

            <div className="mt-5 grid gap-4 md:grid-cols-3">
              <MiniStat label="Current tokens" value={formatNumber(balance, 2)} />
              <MiniStat label="Target" value="1,000,000" />
              <MiniStat label="Remaining" value={formatNumber(stats.remaining, 2)} />
            </div>

            <div className="mt-6 rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <h3 className="font-semibold">Discipline rule</h3>
              <p className="text-slate-300 mt-2">
                Weekly DCA stays capped at <strong>£50/week</strong>. No panic buying, no doubling, no chasing green candles.
              </p>
            </div>
          </div>

          <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
            <h2 className="text-2xl font-bold">Assumptions</h2>

            <label className="block mt-5 text-sm text-slate-300">LCAI price in USD</label>
            <input
              type="number"
              step="0.000001"
              value={lcaiPriceUsd}
              onChange={(e) => setLcaiPriceUsd(Number(e.target.value))}
              className="mt-2 w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 outline-none focus:border-white"
            />

            <label className="block mt-4 text-sm text-slate-300">GBP/USD rate</label>
            <input
              type="number"
              step="0.01"
              value={gbpUsd}
              onChange={(e) => setGbpUsd(Number(e.target.value))}
              className="mt-2 w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 outline-none focus:border-white"
            />

            <p className="mt-4 text-sm text-slate-400">
              Phase 2 loads live price from CoinGecko. If the API fails or rate-limits, these inputs stay available as manual fallback.
            </p>
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-400">
                <Newspaper size={20} />
                <span className="text-sm uppercase tracking-[0.2em]">Phase 3</span>
              </div>
              <h2 className="text-2xl font-bold mt-2">Official LCAI news scanner</h2>
              <p className="text-slate-300 mt-2">{newsStatus}</p>
              {newsLastUpdate && (
                <p className="text-sm text-slate-500 mt-1">Last news refresh: {newsLastUpdate.toLocaleString()}</p>
              )}
            </div>
            <button
              onClick={fetchOfficialNews}
              disabled={newsLoading}
              className="rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 disabled:opacity-60 flex items-center gap-2 justify-center"
            >
              <RefreshCw size={18} /> {newsLoading ? "Checking..." : "Refresh news"}
            </button>
          </div>

          <div className="mt-5 grid gap-4 md:grid-cols-2">
            {newsItems.length === 0 ? (
              <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4 text-slate-400">
                No official news loaded yet.
              </div>
            ) : (
              newsItems.map((item) => <NewsCard key={item.id} item={item} />)
            )}
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-400">
                <Activity size={20} />
                <span className="text-sm uppercase tracking-[0.2em]">Phase 4</span>
              </div>
              <h2 className="text-2xl font-bold mt-2">Whale and liquidity tracker</h2>
              <p className="text-slate-300 mt-2">{whaleStatus}</p>
            </div>
            <button
              onClick={fetchWhaleBalances}
              disabled={whaleLoading}
              className="rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 disabled:opacity-60 flex items-center gap-2 justify-center"
            >
              <RefreshCw size={18} /> {whaleLoading ? "Reading..." : "Refresh whale balances"}
            </button>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4 lg:col-span-1">
              <div className="flex items-center gap-2 text-slate-400">
                <Search size={17} />
                <span className="font-semibold text-slate-200">Add address</span>
              </div>
              <input
                type="text"
                value={customWhaleAddress}
                onChange={(e) => setCustomWhaleAddress(e.target.value)}
                placeholder="0x... wallet or contract"
                className="mt-3 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />
              <button
                onClick={addCustomWhaleAddress}
                className="mt-3 w-full rounded-2xl bg-white text-slate-950 px-4 py-3 font-semibold hover:bg-slate-200"
              >
                Add to watchlist
              </button>
              <p className="mt-3 text-xs text-slate-500">
                Phase 4 reads balances only. It never signs transactions or asks for token approval.
              </p>
            </div>

            <div className="lg:col-span-2 overflow-hidden rounded-2xl border border-slate-800">
              <table className="w-full text-sm">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="text-left p-3">Wallet</th>
                    <th className="text-left p-3">Type</th>
                    <th className="text-right p-3">LCAI</th>
                    <th className="text-right p-3">Value</th>
                    <th className="text-right p-3">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {whaleItems.map((item) => (
                    <tr key={item.address} className="border-t border-slate-800">
                      <td className="p-3">
                        <div className="font-semibold flex items-center gap-2">
                          {item.type === "Liquidity pool" && <Droplets size={15} className="text-slate-500" />}
                          {item.label}
                        </div>
                        <a
                          href={`https://etherscan.io/address/${item.address}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-slate-500 hover:text-slate-300"
                        >
                          {shortenAddress(item.address)}
                        </a>
                      </td>
                      <td className="p-3 text-slate-400">{item.type}</td>
                      <td className="p-3 text-right">{item.balance === null ? "—" : formatNumber(item.balance, 2)}</td>
                      <td className="p-3 text-right">{item.valueUsd === null ? "—" : `$${formatNumber(item.valueUsd, 2)}`}</td>
                      <td className="p-3 text-right">
                        {item.type !== "Liquidity pool" && (
                          <button
                            onClick={() => removeWhaleAddress(item.address)}
                            className="rounded-xl border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800"
                          >
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-400">
                <ArrowRightLeft size={20} />
                <span className="text-sm uppercase tracking-[0.2em]">Phase 4B</span>
              </div>
              <h2 className="text-2xl font-bold mt-2">Large transfer scanner</h2>
              <p className="text-slate-300 mt-2">{transferStatus}</p>
            </div>
            <button
              onClick={scanLargeTransfers}
              disabled={transferLoading}
              className="rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 disabled:opacity-60 flex items-center gap-2 justify-center"
            >
              <Bell size={18} /> {transferLoading ? "Scanning..." : "Scan large transfers"}
            </button>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <label className="block text-sm text-slate-300">Minimum transfer size</label>
              <input
                type="number"
                value={transferThreshold}
                onChange={(e) => setTransferThreshold(e.target.value)}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />

              <label className="block text-sm text-slate-300 mt-4">Block range</label>
              <input
                type="number"
                value={transferBlockRange}
                onChange={(e) => setTransferBlockRange(e.target.value)}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />

              <p className="mt-3 text-xs text-slate-500">
                Use 500–2,000 blocks for normal checks. Max is capped at 5,000 to protect performance.
              </p>
            </div>

            <div className="lg:col-span-2 overflow-hidden rounded-2xl border border-slate-800">
              <table className="w-full text-sm">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="text-left p-3">Transfer</th>
                    <th className="text-right p-3">LCAI</th>
                    <th className="text-right p-3">Value</th>
                    <th className="text-right p-3">Block</th>
                  </tr>
                </thead>
                <tbody>
                  {largeTransfers.length === 0 ? (
                    <tr>
                      <td className="p-4 text-slate-400" colSpan="4">No large transfers loaded yet.</td>
                    </tr>
                  ) : (
                    largeTransfers.map((tx) => (
                      <tr key={`${tx.hash}-${tx.from}-${tx.to}-${tx.amount}`} className="border-t border-slate-800">
                        <td className="p-3">
                          <div className="text-slate-300">{shortenAddress(tx.from)} → {shortenAddress(tx.to)}</div>
                          <a
                            href={`https://etherscan.io/tx/${tx.hash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-slate-500 hover:text-slate-300"
                          >
                            View transaction
                          </a>
                        </td>
                        <td className="p-3 text-right">{formatNumber(tx.amount, 2)}</td>
                        <td className="p-3 text-right">${formatNumber(tx.valueUsd, 2)}</td>
                        <td className="p-3 text-right text-slate-400">{tx.blockNumber}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-2 text-slate-400">
            <Brain size={20} />
            <span className="text-sm uppercase tracking-[0.2em]">Phase 5</span>
          </div>
          <h2 className="text-2xl font-bold mt-2">LCAI daily health score</h2>
          <p className="text-slate-300 mt-2">
            Rule-based risk score using live price, volume, official news, whale transfers, and liquidity pool balance.
          </p>

          <div className="mt-5 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-5">
              <div className="flex items-center gap-2 text-slate-400">
                <Gauge size={18} />
                <span>Health score</span>
              </div>
              <div className="mt-3 text-5xl font-bold">{healthReport.score}</div>
              <div className="mt-2 text-sm text-slate-400">Status: {healthReport.status}</div>
              <div className="mt-4 rounded-xl bg-white/10 px-3 py-2 text-sm font-semibold">{healthReport.verdict}</div>
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-5">
              <div className="flex items-center gap-2 text-slate-400">
                <ShieldCheck size={18} />
                <span>Positive signals</span>
              </div>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                {healthReport.positives.length ? healthReport.positives.slice(0, 5).map((item) => <li key={item}>✓ {item}</li>) : <li>No strong positive signal loaded yet.</li>}
              </ul>
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-5">
              <div className="flex items-center gap-2 text-slate-400">
                <AlertTriangle size={18} />
                <span>Risk signals</span>
              </div>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                {healthReport.risks.length ? healthReport.risks.slice(0, 5).map((item) => <li key={item}>⚠ {item}</li>) : <li>No major risk signal detected from loaded data.</li>}
              </ul>
            </div>
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-2 text-slate-400">
            <Database size={20} />
            <span className="text-sm uppercase tracking-[0.2em]">Phase 6</span>
          </div>

          <h2 className="text-2xl font-bold mt-2">Backup and export center</h2>

          <p className="text-slate-300 mt-2">
            Protect your DCA history and whale watchlist. Backups download to your computer only — no cloud account needed.
          </p>

          <div className="mt-5 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <button
              onClick={exportDcaCsv}
              className="rounded-2xl bg-white text-slate-950 px-4 py-3 font-semibold hover:bg-slate-200 flex items-center justify-center gap-2"
            >
              <Download size={18} /> Export DCA CSV
            </button>

            <button
              onClick={exportFullBackup}
              className="rounded-2xl bg-white text-slate-950 px-4 py-3 font-semibold hover:bg-slate-200 flex items-center justify-center gap-2"
            >
              <Download size={18} /> Full JSON backup
            </button>

            <label className="rounded-2xl border border-slate-700 px-4 py-3 font-semibold hover:bg-slate-800 flex items-center justify-center gap-2 cursor-pointer">
              <Upload size={18} /> Import DCA CSV
              <input type="file" accept=".csv,text/csv" onChange={importDcaCsv} className="hidden" />
            </label>

            <label className="rounded-2xl border border-slate-700 px-4 py-3 font-semibold hover:bg-slate-800 flex items-center justify-center gap-2 cursor-pointer">
              <Upload size={18} /> Import JSON backup
              <input type="file" accept=".json,application/json" onChange={importFullBackup} className="hidden" />
            </label>
          </div>

          <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
            <div className="text-sm text-slate-400">
              Export before clearing browser data. This only affects app data, never your MetaMask wallet.
            </div>

            <button
              onClick={resetLocalAppData}
              className="rounded-xl border border-red-500/40 px-4 py-2 text-sm text-red-200 hover:bg-red-500/10 flex items-center justify-center gap-2"
            >
              <RotateCcw size={16} /> Reset local app data
            </button>
          </div>
        </div>


        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-2 text-slate-400">
            <BarChart3 size={20} />
            <span className="text-sm uppercase tracking-[0.2em]">Phase 7</span>
          </div>

          <h2 className="text-2xl font-bold mt-2">Advanced DCA analytics</h2>

          <p className="text-slate-300 mt-2">
            Track your real accumulation, average buy price, estimated profit/loss on logged buys, and milestone path to 1,000,000 LCAI.
          </p>

          <div className="mt-5 grid gap-4 md:grid-cols-4">
            <MiniStat label="Logged tokens" value={formatNumber(stats.totalLoggedTokens, 2)} />
            <MiniStat label="Total invested" value={`£${formatNumber(stats.totalInvested, 2)}`} />
            <MiniStat label="Avg buy price" value={stats.avgBuyPriceGbp ? `£${stats.avgBuyPriceGbp.toFixed(6)}` : "—"} />
            <MiniStat
              label="Logged P/L"
              value={stats.totalInvested ? `£${formatNumber(stats.loggedPnLGbp, 2)} (${formatNumber(stats.loggedPnLPercent, 2)}%)` : "—"}
            />
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4 min-h-[320px]">
              <h3 className="font-semibold flex items-center gap-2">
                <Calculator size={18} /> Accumulation chart
              </h3>

              {dcaChartData.length ? (
                <div className="mt-4 h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={dcaChartData} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                      <YAxis tick={{ fontSize: 12 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="tokens" name="Cumulative LCAI" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="mt-4 rounded-xl border border-slate-800 p-4 text-slate-400">
                  Add DCA buys to generate your accumulation chart.
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <h3 className="font-semibold">Milestone path</h3>

              <div className="mt-4 overflow-hidden rounded-xl border border-slate-800">
                <table className="w-full text-sm">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="text-left p-3">Target</th>
                      <th className="text-right p-3">Needed</th>
                      <th className="text-right p-3">Weeks</th>
                      <th className="text-right p-3">Est. date</th>
                    </tr>
                  </thead>

                  <tbody>
                    {milestoneRows.map((row) => (
                      <tr key={row.target} className="border-t border-slate-800">
                        <td className="p-3">{formatNumber(row.target, 0)} LCAI</td>
                        <td className="p-3 text-right">{formatNumber(row.remainingTokens, 0)}</td>
                        <td className="p-3 text-right">{row.remainingTokens === 0 ? "—" : formatNumber(row.weeks, 1)}</td>
                        <td className="p-3 text-right text-slate-400">{row.date}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="mt-3 text-xs text-slate-500">
                Milestone dates use current live price and £50/week DCA. If price rises, you receive fewer tokens; if price falls, you receive more.
              </p>
            </div>
          </div>
        </div>


        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-2 text-slate-400">
            <BellRing size={20} />
            <span className="text-sm uppercase tracking-[0.2em]">Phase 8</span>
          </div>

          <h2 className="text-2xl font-bold mt-2">LCAI alert center</h2>

          <p className="text-slate-300 mt-2">
            Local alert system for price levels, volume spikes, listing news, whale transfers, and RED health score.
          </p>

          <div className="mt-5 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <h3 className="font-semibold flex items-center gap-2">
                <Siren size={18} /> Alert rules
              </h3>

              <label className="block mt-4 text-sm text-slate-300">Price above USD</label>
              <input
                type="number"
                step="0.000001"
                value={alertSettings.priceAbove}
                onChange={(e) => updateAlertSetting("priceAbove", Number(e.target.value))}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />

              <label className="block mt-4 text-sm text-slate-300">Price below USD</label>
              <input
                type="number"
                step="0.000001"
                value={alertSettings.priceBelow}
                onChange={(e) => updateAlertSetting("priceBelow", Number(e.target.value))}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />

              <label className="block mt-4 text-sm text-slate-300">24h volume above USD</label>
              <input
                type="number"
                value={alertSettings.volumeAbove}
                onChange={(e) => updateAlertSetting("volumeAbove", Number(e.target.value))}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />

              <label className="block mt-4 text-sm text-slate-300">Whale transfer above LCAI</label>
              <input
                type="number"
                value={alertSettings.transferAbove}
                onChange={(e) => updateAlertSetting("transferAbove", Number(e.target.value))}
                className="mt-2 w-full rounded-2xl bg-slate-900 border border-slate-700 px-4 py-3 outline-none focus:border-white text-sm"
              />
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <h3 className="font-semibold flex items-center gap-2">
                <Save size={18} /> Alert options
              </h3>

              <label className="mt-4 flex items-center gap-3 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={alertSettings.enableListingNews}
                  onChange={(e) => updateAlertSetting("enableListingNews", e.target.checked)}
                />
                Alert on exchange/listing news
              </label>

              <label className="mt-4 flex items-center gap-3 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={alertSettings.enableRedHealth}
                  onChange={(e) => updateAlertSetting("enableRedHealth", e.target.checked)}
                />
                Alert when health score is RED
              </label>

              <label className="mt-4 flex items-center gap-3 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={alertSettings.autoCheck}
                  onChange={(e) => updateAlertSetting("autoCheck", e.target.checked)}
                />
                Auto-check alerts while app is open
              </label>

              <button
                onClick={requestBrowserNotifications}
                className="mt-5 w-full rounded-2xl border border-slate-700 px-4 py-3 font-semibold hover:bg-slate-800"
              >
                Enable browser notifications
              </button>

              <p className="mt-3 text-xs text-slate-500">
                Notification status: {notificationPermission}. Alerts are local to this browser.
              </p>

              <button
                onClick={checkAlertsNow}
                className="mt-5 w-full rounded-2xl bg-white text-slate-950 px-4 py-3 font-semibold hover:bg-slate-200"
              >
                Check alerts now
              </button>
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <h3 className="font-semibold">Active alerts</h3>
              <p className="text-sm text-slate-400 mt-2">{alertStatus}</p>

              {alertsLastChecked && (
                <p className="text-xs text-slate-500 mt-1">
                  Last checked: {alertsLastChecked.toLocaleString()}
                </p>
              )}

              <div className="mt-4 space-y-3">
                {alertEvents.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 p-3 text-sm text-slate-400">
                    No active alerts from current data.
                  </div>
                ) : (
                  alertEvents.map((event) => (
                    <div
                      key={`${event.type}-${event.message}`}
                      className="rounded-xl border border-slate-800 p-3 text-sm"
                    >
                      <div className="font-semibold">{event.type}</div>
                      <div className="text-slate-400 mt-1">{event.message}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <p className="mt-4 text-xs text-slate-500">
            Best workflow: refresh live price, refresh news, refresh whale balances, scan large transfers, then check alerts.
          </p>
        </div>


        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-2 text-slate-400">
            <Rocket size={20} />
            <span className="text-sm uppercase tracking-[0.2em]">Phase 9</span>
          </div>

          <h2 className="text-2xl font-bold mt-2">Portfolio scenario simulator</h2>

          <p className="text-slate-300 mt-2">
            Model your LCAI bag at different future prices. This is not a prediction — it is a planning tool for discipline and profit-taking.
          </p>

          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <MiniStat label="Current LCAI bag" value={formatNumber(balance, 2)} />
            <MiniStat label="Logged invested" value={`£${formatNumber(stats.totalInvested, 2)}`} />
            <MiniStat label="Moon target" value="1,000,000 LCAI" />
          </div>

          <div className="mt-6 overflow-hidden rounded-2xl border border-slate-800">
            <table className="w-full text-sm">
              <thead className="bg-slate-950 text-slate-400">
                <tr>
                  <th className="text-left p-3">LCAI price</th>
                  <th className="text-right p-3">Value USD</th>
                  <th className="text-right p-3">Value GBP</th>
                  <th className="text-right p-3">Profit/Loss GBP</th>
                  <th className="text-right p-3">Multiple</th>
                </tr>
              </thead>

              <tbody>
                {scenarioRows.map((row) => (
                  <tr key={row.price} className="border-t border-slate-800">
                    <td className="p-3">${row.price.toFixed(row.price < 1 ? 2 : 0)}</td>
                    <td className="p-3 text-right">${formatNumber(row.valueUsd, 2)}</td>
                    <td className="p-3 text-right">£{formatNumber(row.valueGbp, 2)}</td>
                    <td className="p-3 text-right">£{formatNumber(row.profitGbp, 2)}</td>
                    <td className="p-3 text-right">{stats.totalInvested ? `${formatNumber(row.multiple, 2)}x` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <div className="flex items-center gap-2 text-slate-400">
                <Coins size={18} />
                <span className="font-semibold text-slate-200">Original investment recovery</span>
              </div>
              <p className="text-sm text-slate-300 mt-3">
                If LCAI reaches $0.10, selling about <strong>{formatNumber(recoveryTokensAt10c, 0)} LCAI</strong> could recover your logged invested amount.
              </p>
              <p className="text-sm text-slate-300 mt-2">
                If LCAI reaches $1, selling about <strong>{formatNumber(recoveryTokensAt1, 0)} LCAI</strong> could recover your logged invested amount.
              </p>
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <div className="flex items-center gap-2 text-slate-400">
                <Scale size={18} />
                <span className="font-semibold text-slate-200">Profit-taking ladder</span>
              </div>
              <ul className="text-sm text-slate-300 mt-3 space-y-2">
                <li>At 2x: consider taking 10–20% only if liquidity is good.</li>
                <li>At 5x: consider recovering original investment.</li>
                <li>At 10x+: protect profit, keep a moon bag.</li>
              </ul>
            </div>

            <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
              <div className="flex items-center gap-2 text-slate-400">
                <AlertTriangle size={18} />
                <span className="font-semibold text-slate-200">Discipline rule</span>
              </div>
              <p className="text-sm text-slate-300 mt-3">
                Big numbers are motivation, not permission to overbuy. Keep the £50/week cap unless the project becomes clearly de-risked.
              </p>
            </div>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
            <h2 className="text-2xl font-bold">Add DCA buy</h2>

            <label className="block mt-5 text-sm text-slate-300">Tokens bought</label>
            <input
              type="number"
              value={manualTokens}
              onChange={(e) => setManualTokens(e.target.value)}
              placeholder="Example: 14500"
              className="mt-2 w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 outline-none focus:border-white"
            />

            <label className="block mt-4 text-sm text-slate-300">GBP spent</label>
            <input
              type="number"
              value={manualGbp}
              onChange={(e) => setManualGbp(e.target.value)}
              className="mt-2 w-full rounded-2xl bg-slate-950 border border-slate-700 px-4 py-3 outline-none focus:border-white"
            />

            <button
              onClick={addPurchase}
              className="mt-5 w-full rounded-2xl bg-white text-slate-950 px-5 py-3 font-semibold hover:bg-slate-200 flex items-center justify-center gap-2"
            >
              <Plus size={18} /> Add purchase
            </button>
          </div>

          <div className="lg:col-span-2 rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-2xl font-bold">DCA journal</h2>

              {purchaseHistory.length > 0 && (
                <button
                  onClick={clearHistory}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-sm hover:bg-slate-800 flex items-center gap-2"
                >
                  <Trash2 size={15} /> Clear
                </button>
              )}
            </div>

            <div className="mt-5 grid gap-4 md:grid-cols-3">
              <MiniStat label="Logged buys" value={purchaseHistory.length} />
              <MiniStat label="Total invested" value={`£${formatNumber(stats.totalInvested, 2)}`} />
              <MiniStat label="Avg buy price" value={stats.avgBuyPriceGbp ? `£${stats.avgBuyPriceGbp.toFixed(6)}` : "—"} />
            </div>

            <div className="mt-5 overflow-hidden rounded-2xl border border-slate-800">
              <table className="w-full text-sm">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="text-left p-3">Date</th>
                    <th className="text-right p-3">Tokens</th>
                    <th className="text-right p-3">GBP</th>
                    <th className="text-right p-3">Price/token</th>
                  </tr>
                </thead>

                <tbody>
                  {purchaseHistory.length === 0 ? (
                    <tr>
                      <td className="p-4 text-slate-400" colSpan="4">
                        No purchases logged yet.
                      </td>
                    </tr>
                  ) : (
                    purchaseHistory.map((p) => (
                      <tr key={p.id} className="border-t border-slate-800">
                        <td className="p-3">{p.date}</td>
                        <td className="p-3 text-right">{formatNumber(Number(p.tokens), 2)}</td>
                        <td className="p-3 text-right">£{formatNumber(Number(p.gbp), 2)}</td>
                        <td className="p-3 text-right">£{(Number(p.gbp) / Number(p.tokens)).toFixed(6)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="rounded-3xl bg-slate-900/80 border border-slate-800 p-6 shadow-xl">
          <h2 className="text-2xl font-bold">Phase 9 checklist</h2>

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <Check text="Connect MetaMask and read real LCAI balance" />
            <Check text="Show estimated USD/GBP wallet value" />
            <Check text="Track progress toward 1,000,000 LCAI" />
            <Check text="Log weekly £50 DCA buys in local storage" />
            <Check text="Calculate average buy price from logged purchases" />
            <Check text="Keep discipline rule visible inside the app" />
            <Check text="Load live LCAI price from CoinGecko by contract address" />
            <Check text="Show 24h change, 24h volume, and last update time" />
            <Check text="Auto-refresh price every 2 minutes" />
            <Check text="Keep manual price fallback if live API fails" />
            <Check text="Load official Lightchain forum announcements" />
            <Check text="Classify updates: listing, build, governance, security, general" />
            <Check text="Link each update back to the official forum" />
            <Check text="Auto-refresh official news every 10 minutes" />
            <Check text="Monitor the main Uniswap V3 LCAI/WETH liquidity pool balance" />
            <Check text="Add custom whale wallets to a local watchlist" />
            <Check text="Read whale balances directly from Ethereum through MetaMask" />
            <Check text="Link watched wallets to Etherscan for manual investigation" />
            <Check text="Scan recent LCAI Transfer events directly from Ethereum logs" />
            <Check text="Filter only large transfers above your chosen whale threshold" />
            <Check text="Open large transactions directly on Etherscan" />
            <Check text="Avoid paid API keys by using MetaMask read-only provider" />
            <Check text="Calculate a daily LCAI health score from loaded market/news/on-chain data" />
            <Check text="Show GREEN, AMBER, or RED verdict for disciplined DCA decisions" />
            <Check text="Separate positive signals from risk signals" />
            <Check text="Default to caution when data is missing" />
            <Check text="Export DCA journal as CSV" />
            <Check text="Export full app backup as JSON" />
            <Check text="Import DCA journal from CSV" />
            <Check text="Import full backup including settings and whale watchlist" />
            <Check text="Persist custom whale watchlist in local storage" />
            <Check text="Reset local app data safely without touching MetaMask" />
            <Check text="Simulate portfolio value at future LCAI prices" />
            <Check text="Show USD and GBP values for each scenario" />
            <Check text="Estimate profit/loss against logged investment" />
            <Check text="Calculate original investment recovery amount" />
            <Check text="Add profit-taking ladder for discipline" />
            <Check text="Create configurable price alerts" />
            <Check text="Create volume spike alerts" />
            <Check text="Create listing news alerts" />
            <Check text="Create whale transfer alerts" />
            <Check text="Create RED health score alerts" />
            <Check text="Save alert settings locally in the browser" />
            <Check text="Support optional browser notifications" />
            <Check text="Show total logged tokens and total invested" />
            <Check text="Calculate average buy price and logged P/L" />
            <Check text="Display LCAI accumulation chart from DCA journal" />
            <Check text="Estimate milestones to 50k, 100k, 250k, 500k, and 1M LCAI" />
            <Check text="Use current live price and £50/week plan for projections" />
          </div>
        </div>
      </div>
    </div>
  );
}

function NewsCard({ item }) {
  return (
    <a
      href={item.url}
      target="_blank"
      rel="noreferrer"
      className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4 hover:bg-slate-900 transition block"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="rounded-full bg-white/10 px-3 py-1 text-xs text-slate-200">{item.category}</span>
        <ExternalLink size={16} className="text-slate-500 shrink-0" />
      </div>
      <h3 className="font-semibold mt-3 leading-snug">{item.title}</h3>
      <div className="mt-3 text-sm text-slate-500 grid grid-cols-2 gap-2">
        <span>Created: {formatDate(item.createdAt)}</span>
        <span>Updated: {formatDate(item.bumpedAt)}</span>
        <span>Posts: {item.posts || 0}</span>
        <span>Views: {item.views || 0}</span>
      </div>
    </a>
  );
}

function MetricCard({ icon, label, value, sub }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="rounded-3xl bg-slate-900/80 border border-slate-800 p-5 shadow-xl"
    >
      <div className="text-slate-400">{icon}</div>
      <div className="mt-4 text-sm text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-bold">{value}</div>
      <div className="mt-2 text-sm text-slate-500">{sub}</div>
    </motion.div>
  );
}

function MiniStat({ label, value }) {
  return (
    <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4">
      <div className="text-sm text-slate-400">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
    </div>
  );
}

function Check({ text }) {
  return (
    <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-4 text-slate-300">
      ✓ {text}
    </div>
  );
}
