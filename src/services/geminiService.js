const { GoogleGenerativeAI } = require("@google/generative-ai");

const OPENROUTER_FREE_MODELS = [
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
];

const extractJson = (rawText) => {
  if (!rawText) return null;
  const cleaned = rawText.replace(/```json/gi, "").replace(/```/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  return JSON.parse(match[0]);
};

const buildPrompt = (celebrityName, searchContext) => `
Using the web search results below, find the official social media profiles for the celebrity or public figure named "${celebrityName}".

${searchContext ? `WEB SEARCH RESULTS:\n${searchContext}\n` : ""}
Return ONLY a valid JSON object in this exact format:
{
  "found": true,
  "name": "Full Official Name",
  "category": "one of: Actor, Actress, Musician, Cricketer, Footballer, Athlete, Entrepreneur, Politician, Comedian, Model, Influencer, Other",
  "country": "Country name",
  "bio": "One sentence bio, max 200 characters",
  "totalReach": "e.g. 340M+",
  "platforms": {
    "instagram": { "handle": "@handle", "followers": "50M", "verified": true, "url": "full URL" },
    "twitter":   { "handle": "@handle", "followers": "10M", "verified": true, "url": "full URL" },
    "youtube":   { "handle": "channel name", "followers": "5M", "verified": true, "url": "full URL" },
    "facebook":  { "handle": "page name", "followers": "20M", "verified": true, "url": "full URL" },
    "threads":   { "handle": "@handle", "followers": "2M", "verified": true, "url": "full URL" },
    "linkedin":  { "handle": "profile name", "followers": "500K", "verified": true, "url": "full URL" },
    "naukri":    { "handle": "profile name", "followers": null, "verified": false, "url": "full URL" }
  }
}

Rules:
- Only include URLs supported by the search results or clearly official profiles. Do NOT invent fake URLs.
- If a platform does not exist or is unknown, set it to null.
- If the person does not exist, return: { "found": false }
- Return ONLY the JSON object, nothing else.
`;

const searchWithTavily = async (celebrityName) => {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return null;

  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query: `"${celebrityName}" official instagram twitter youtube facebook threads linkedin profile`,
        search_depth: "basic",
        max_results: 8,
        include_answer: true,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error(`Tavily error (${res.status}):`, errText.slice(0, 200));
      return null;
    }

    const data = await res.json();
    const parts = [];
    if (data.answer) parts.push(`Summary: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results) {
        parts.push(`- ${r.title}\n  URL: ${r.url}\n  Snippet: ${r.content || ""}`);
      }
    }
    return parts.join("\n") || null;
  } catch (err) {
    console.error("Tavily fetch error:", err.message);
    return null;
  }
};

const callOpenRouter = async (prompt) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return null;

  for (const model of OPENROUTER_FREE_MODELS) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
          "HTTP-Referer": process.env.FRONTEND_URL || "https://profile-finder-lake.vercel.app",
          "X-Title": "ProfileFinder",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.warn(`OpenRouter ${model} failed (${res.status}):`, errText.slice(0, 180));
        continue;
      }

      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      const parsed = extractJson(text);
      if (parsed) {
        console.log(`✅ Profile extracted via OpenRouter (${model})`);
        return parsed;
      }
    } catch (err) {
      console.warn(`OpenRouter ${model} error:`, err.message);
    }
  }
  return null;
};

const callGeminiFallback = async (prompt, hasSearchContext) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const genAI = new GoogleGenerativeAI(apiKey);
  const models = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];

  for (const modelName of models) {
    try {
      const cfg = { model: modelName };
      if (!hasSearchContext) {
        cfg.tools = [{ googleSearch: {} }];
      }
      const model = genAI.getGenerativeModel(cfg);
      const result = await model.generateContent(prompt);
      const parsed = extractJson(result.response.text());
      if (parsed) {
        console.log(`✅ Profile extracted via Gemini (${modelName})`);
        return parsed;
      }
    } catch (err) {
      console.warn(`Gemini ${modelName} error:`, err.message);
    }
  }
  return null;
};

const fetchCelebrityProfiles = async (celebrityName) => {
  try {
    // 1. Live web search via Tavily (free tier, no Gemini search quota hit)
    const searchContext = await searchWithTavily(celebrityName);
    const prompt = buildPrompt(celebrityName, searchContext);

    // 2. Primary LLM: OpenRouter free models
    let parsed = await callOpenRouter(prompt);

    // 3. Fallback LLM: Gemini (without googleSearch tool if Tavily already succeeded)
    if (!parsed) {
      parsed = await callGeminiFallback(prompt, Boolean(searchContext));
    }

    if (!parsed) return null;
    if (!parsed.found) { console.log("ℹ️ Model returned found:false for:", celebrityName); return null; }
    return parsed;
  } catch (err) {
    console.error("fetchCelebrityProfiles error:", err.message);
    return null;
  }
};

module.exports = { fetchCelebrityProfiles };
