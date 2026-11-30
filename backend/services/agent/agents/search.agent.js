import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { checkAgentLimit } from "../config/agentLimit.js";
import { getModel } from "../config/llmmodel.js";
import { searchTool } from "../config/tavily.js";
import { deductCredits } from "../utils/deductCredits.js";

const BLOCKED_IMAGE_PATTERNS = [
  /token=/i,
  /w=undefined/i,
  /lazyload/i,
  /fallback/i,
  /scorecardresearch/i,
  /lookaside\.instagram\.com/i,
  /\.svg(\?|$)/i,
  /1x1|pixel|spacer|blank/i,
];

const LIVE_NEWS_REGEX =
  /\b(today|now|live|latest|current|recent|breaking|news|headlines|update|updates|score|match|ipl|cricket|football|fifa|nba|f1|tennis|ufc|olympics|election|politics|war|market|stock|nifty|sensex|bitcoin|crypto|gold|weather|launch|release|ai|tech|apple|google|openai|nvidia|meta|microsoft|who won|result|results|happening)\b/i;

const extractText = (content) => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
  }
  return String(content || "");
};

const getISTDateInfo = () => {
  const now = new Date();
  const full = now.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  const shortDate = now.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const isoDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(now);

  return { full, shortDate, isoDate };
};

const buildSearchPlan = async (userPrompt = "") => {
  const cleanPrompt = userPrompt.trim();
  const { full, shortDate } = getISTDateInfo();
  const isLikelyLive = LIVE_NEWS_REGEX.test(cleanPrompt);

  const fallbackPlan = {
    query:
      isLikelyLive && !/\b20\d{2}\b/.test(cleanPrompt)
        ? `${cleanPrompt} ${shortDate}`
        : cleanPrompt,
    topic: isLikelyLive ? "news" : "general",
    timeRange: /\b(today|live|now|score|breaking|weather)\b/i.test(cleanPrompt)
      ? "day"
      : isLikelyLive
        ? "week"
        : null,
  };

  if (!cleanPrompt) return fallbackPlan;

  const searchPlannerPrompt = `You are Lumina's Live Web Search Query Optimizer.
Current Date and Time (IST): ${full}

Your job is to convert the user's message into the sharpest, freshest web search query so the search engine returns LIVE, up-to-date results.

## Rules
1. **Live Sports** (cricket, IPL, football, tennis, F1, NBA, match scores, points tables, transfers, schedules):
   - Always include exact team/tournament/player names, "live score" or "result" or "latest news", and the current date/month/year (${shortDate}) unless the user specified another date.
   - Set "topic": "news" and "timeRange": "day" (for live/today/yesterday matches) or "week" (for recent fixtures/transfers).
2. **Current Affairs & Breaking News** (India/world news, politics, economy, markets, weather, policy, headlines):
   - Anchor the query with "${shortDate}" and clear news keywords (e.g., "latest news", "today updates").
   - Set "topic": "news" and "timeRange": "day" for breaking/today queries, or "week" for ongoing stories.
3. **Tech, AI, Finance & Releases** (new AI models, product launches, software updates, stock/crypto prices, company news):
   - Include the current month/year or "${shortDate}" and keywords like "latest", "price today", or "announcement".
   - Set "topic": "news" and "timeRange": "week" (or "day" for live prices/today's launch).
4. **General / Evergreen Queries** (tutorials, history, definitions, documentation):
   - Keep the query clean and focused without forcing today's date.
   - Set "topic": "general" and "timeRange": null.
5. Resolve relative time words ("today", "yesterday", "this week", "last night", "current", "now") into exact dates using ${shortDate}.
6. Keep "query" concise (under 140 characters), keyword-rich, and free of quotes unless essential.

Return ONLY valid JSON with no markdown or explanation:
{
  "query": "optimized search query",
  "topic": "news" | "general",
  "timeRange": "day" | "week" | "month" | null
}`;

  try {
    const llm = await getModel("chat");
    const response = await llm.invoke([
      new SystemMessage(searchPlannerPrompt),
      new HumanMessage(cleanPrompt),
    ]);

    const rawText = extractText(response?.content)
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    const parsed = JSON.parse(rawText);
    const query =
      typeof parsed?.query === "string" && parsed.query.trim()
        ? parsed.query.trim().slice(0, 180)
        : fallbackPlan.query;
    const topic = parsed?.topic === "news" ? "news" : "general";
    const timeRange = ["day", "week", "month"].includes(parsed?.timeRange)
      ? parsed.timeRange
      : null;

    return { query, topic, timeRange };
  } catch (err) {
    console.warn("[searchAgent] Query planner fallback:", err?.message || err);
    return fallbackPlan;
  }
};

const parseTavilyOutput = (raw) => {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const results = Array.isArray(parsed?.results)
    ? parsed.results
    : Array.isArray(parsed)
      ? parsed
      : [];
  const images = Array.isArray(parsed?.images) ? parsed.images : [];
  const answer = typeof parsed?.answer === "string" ? parsed.answer.trim() : "";

  return { results, images, answer };
};

const invokeTavilySafely = async ({ query, topic, timeRange }) => {
  if (topic === "news") {
    try {
      const payload = { query, topic: "news" };
      if (timeRange) payload.timeRange = timeRange;
      const newsRaw = await searchTool.invoke(payload);
      const newsParsed = parseTavilyOutput(newsRaw);
      if (newsParsed.results.length > 0 || newsParsed.answer) {
        return newsParsed;
      }
    } catch {
      // Fallback cleanly if config/tavily.js only accepts { query }
    }
  }

  const generalRaw = await searchTool.invoke({ query });
  return parseTavilyOutput(generalRaw);
};

const filterReachableImages = async (urls) => {
  const checks = await Promise.allSettled(
    urls.map(async (url) => {
      const res = await fetch(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(1500),
      });
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || !contentType.startsWith("image/")) {
        throw new Error("Invalid or unreachable image");
      }
      return url;
    })
  );

  return checks
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
};

export const searchAgent = async (state) => {
  try {
    await checkAgentLimit(state.userId, "search");

    const plan = await buildSearchPlan(state.prompt);
    const { results: rawResults, images: rawImages, answer } = await invokeTavilySafely(plan);
    const { isoDate } = getISTDateInfo();

    const compactResults = rawResults.slice(0, 6).map((item) => ({
      title: item.title || "",
      url: item.url || "",
      publishedDate: item.published_date || item.publishedDate || item.date || "",
      content: (item.content || item.snippet || "").slice(0, 450),
    }));

    if (answer) {
      compactResults.unshift({
        title: "Live Web Summary",
        url: "",
        publishedDate: isoDate,
        content: answer.slice(0, 450),
      });
    }

    console.log(
      `[searchAgent] query="${plan.query}" topic=${plan.topic} timeRange=${plan.timeRange} results=${compactResults.length}`
    );

    const candidateUrls = [
      ...new Set(
        rawImages
          .map((img) => (typeof img === "string" ? img : img?.url))
          .filter(
            (url) =>
              typeof url === "string" &&
              url.startsWith("https://") &&
              url.length < 300 &&
              !BLOCKED_IMAGE_PATTERNS.some((pattern) => pattern.test(url))
          )
      ),
    ].slice(0, 10);

    const verifiedImages = (await filterReachableImages(candidateUrls)).slice(0, 6);
    await deductCredits(state.userId, "search");

    return {
      ...state,
      searchResults: compactResults,
      images: verifiedImages,
    };
  } catch (error) {
    console.error("Search agent error:", error?.response?.data || error?.message || error);
    return {
      ...state,
      searchResults: [],
      images: [],
    };
  }
};